import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { CliReviewConfig } from '../config.js'
import type { VisionClient } from '../engine/loop.js'
import { CliError } from '../ui/errors.js'
import type { CallCost } from './cost.js'
import type { Message } from './openrouter.js'

const SAFE_ENV_KEYS = [
  'PATH',
  'HOME',
  'TMPDIR',
  'TMP',
  'TEMP',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'USER',
  'LOGNAME',
  'APPDATA',
  'LOCALAPPDATA',
  'USERPROFILE',
  'SystemRoot',
  'ComSpec',
  'PATHEXT',
]

const PRESET_COMMANDS: Record<Exclude<CliReviewConfig['preset'], 'custom'>, string[]> = {
  'claude-code': ['claude', '-p', '--output-format', 'text'],
  codex: ['codex', 'exec', '--skip-git-repo-check', '--sandbox', 'read-only', '-'],
}

/** Parse a command string without a shell; shell operators are rejected. */
export function parseCliReviewCommand(raw: string): string[] {
  const value = raw.trim()
  if (value === '') {
    throw new CliError('CONFIG_INVALID', 'CLI review command is empty')
  }
  if (/[;|&<>`]/.test(value) || /\$\(/.test(value) || /[\n\r]/.test(value)) {
    throw new CliError(
      'CONFIG_INVALID',
      'CLI review command must not contain shell operators',
      { fix: 'pass the executable and arguments directly without shell syntax' },
    )
  }
  const tokens: string[] = []
  let current = ''
  let quote: "'" | '"' | undefined
  let hasToken = false
  for (let i = 0; i < value.length; i++) {
    const ch = value[i] as string
    if (quote !== undefined) {
      if (ch === quote) quote = undefined
      else if (ch === '\\' && quote === '"' && i + 1 < value.length) current += value[++i]
      else current += ch
      hasToken = true
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      hasToken = true
    } else if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current)
        current = ''
        hasToken = false
      }
    } else if (ch === '\\' && i + 1 < value.length) {
      current += value[++i]
      hasToken = true
    } else {
      current += ch
      hasToken = true
    }
  }
  if (quote !== undefined) {
    throw new CliError('CONFIG_INVALID', 'CLI review command has an unterminated quote')
  }
  if (hasToken) tokens.push(current)
  if (tokens.length === 0 || tokens[0] === '') {
    throw new CliError('CONFIG_INVALID', 'CLI review command has no executable')
  }
  return tokens
}

export function cliReviewCommand(
  config: Pick<CliReviewConfig, 'preset' | 'command'>,
): string[] {
  if (config.command !== undefined && config.command.trim() !== '') {
    return parseCliReviewCommand(config.command)
  }
  if (config.preset === 'custom') {
    throw new CliError('CONFIG_INVALID', 'CLI review preset "custom" requires a command')
  }
  return [...PRESET_COMMANDS[config.preset]]
}

/** Minimal child environment: no GitHub, OpenRouter, or unrelated host secrets. */
export function sanitizeCliReviewEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const key of SAFE_ENV_KEYS) {
    const value = env[key]
    if (value !== undefined) out[key] = value
  }
  return out
}

function serializePrompt(messages: Message[]): string {
  const parts = messages.map((message) => {
    const text = message.content
      .map((part) => (part.type === 'text' ? part.text : '[image omitted]'))
      .join('\n')
    return `${message.role.toUpperCase()}:\n${text}`
  })
  return parts.join('\n\n')
}

function cleanCliJson(stdout: string): string {
  const trimmed = stdout.trim()
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(trimmed)
  const candidate = (fenced?.[1] ?? trimmed).trim()
  try {
    const parsed: unknown = JSON.parse(candidate)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not an object')
    }
  } catch {
    throw new CliError(
      'COMMAND_FAILED',
      'CLI review returned invalid JSON',
      { fix: 'check the CLI prompt mode and try again' },
    )
  }
  return candidate
}

export interface CliReviewClientOptions {
  preset: CliReviewConfig['preset']
  command?: string | undefined
  timeoutMs: number
  maxOutputBytes: number
  env?: NodeJS.ProcessEnv
}

export class CliReviewClient implements VisionClient {
  private readonly argv: string[]
  private readonly timeoutMs: number
  private readonly maxOutputBytes: number
  private readonly env: NodeJS.ProcessEnv

  constructor(options: CliReviewClientOptions) {
    this.argv = cliReviewCommand({ preset: options.preset, command: options.command })
    this.timeoutMs = options.timeoutMs
    this.maxOutputBytes = options.maxOutputBytes
    this.env = sanitizeCliReviewEnv(options.env ?? process.env)
  }

  async complete(opts: {
    model: string
    messages: Message[]
    schema?: { name: string; schema: Record<string, unknown> }
    kind?: CallCost['kind']
  }): Promise<{ id: string; content: string; cost: CallCost; model: string }> {
    const executable = this.argv[0] as string
    const args = this.argv.slice(1)
    const schemaBlock =
      opts.schema !== undefined
        ? `\n\nReturn only one JSON object matching this schema (${opts.schema.name}):\n${JSON.stringify(opts.schema.schema)}`
        : ''
    const prompt = `${serializePrompt(opts.messages)}${schemaBlock}`
    const cwd = await mkdtemp(join(tmpdir(), 'argus-cli-review-'))
    try {
      const stdout = await this.run(executable, args, prompt, cwd)
      const content = opts.schema === undefined ? stdout.trim() : cleanCliJson(stdout)
      return {
        id: `cli-${Date.now()}`,
        content,
        cost: {
          model: opts.model,
          provider: 'cli',
          tokens: 0,
          costUsd: 0,
          kind: opts.kind ?? 'code',
        },
        model: opts.model,
      }
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  }

  private run(executable: string, args: string[], prompt: string, cwd: string): Promise<string> {
    return new Promise((resolve, reject) => {
      let settled = false
      let stdout = ''
      let stderr = ''
      let bytes = 0
      const fail = (error: Error): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(error)
      }
      const child = spawn(executable, args, {
        cwd,
        env: this.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        fail(
          new CliError(
            'COMMAND_FAILED',
            `CLI review timed out after ${this.timeoutMs}ms`,
            { fix: 'raise cliReview.timeoutMs or use a faster CLI' },
          ),
        )
      }, this.timeoutMs)
      child.on('error', (error) => {
        const missing = (error as NodeJS.ErrnoException).code === 'ENOENT'
        fail(
          new CliError(
            'COMMAND_FAILED',
            missing
              ? `CLI review executable not found: ${executable}`
              : `CLI review failed to start: ${error.message}`,
            { fix: 'install the CLI on the self-hosted runner or set cliReview.command' },
          ),
        )
      })
      child.stdout.on('data', (chunk: Buffer) => {
        bytes += chunk.length
        if (bytes > this.maxOutputBytes) {
          child.kill('SIGKILL')
          fail(
            new CliError(
              'COMMAND_FAILED',
              `CLI review output exceeded ${this.maxOutputBytes} bytes`,
              { fix: 'use a quieter CLI output mode or raise cliReview.maxOutputBytes' },
            ),
          )
          return
        }
        stdout += chunk.toString('utf8')
      })
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderr.length < 4000) stderr += chunk.toString('utf8')
      })
      child.stdin.on('error', () => undefined)
      child.on('close', (code, signal) => {
        if (settled) return
        clearTimeout(timer)
        settled = true
        if (code !== 0) {
          const detail = stderr.trim().slice(0, 1000)
          reject(
            new CliError(
              'COMMAND_FAILED',
              `CLI review failed (${signal ?? `exit ${String(code)}`})${detail !== '' ? `: ${detail}` : ''}`,
              { fix: 'check the CLI login and invocation on the self-hosted runner' },
            ),
          )
          return
        }
        resolve(stdout)
      })
      child.stdin.end(prompt)
    })
  }
}
