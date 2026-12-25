import { describe, expect, it } from 'vitest'
import { defaultExec } from '../../src/detect.js'
import { buildGhSecretEnv } from '../../src/onboarding/secrets.js'

const NODE = process.execPath

describe('defaultExec', () => {
  it('sends opts.stdin to the child and returns its stdout', async () => {
    const res = await defaultExec(
      NODE,
      [
        '-e',
        "let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>process.stdout.write('got:'+s))",
      ],
      5_000,
      undefined,
      { stdin: 'sentinel-stdin-value' },
    )
    expect(res.code).toBe(0)
    expect(res.stdout).toBe('got:sentinel-stdin-value')
  })

  it('keeps the sentinel key out of a real child environment', async () => {
    const sentinel = 'sk-or-sentinel-exec-env-never-leak'
    const baseEnv = buildGhSecretEnv(
      { ...process.env, OPENROUTER_API_KEY: sentinel, GH_TOKEN: 'ghp_test_token' },
      { GH_HOST: 'ghe.example.com' },
    )
    const res = await defaultExec(
      NODE,
      ['-e', 'process.stdout.write(JSON.stringify(process.env))'],
      5_000,
      undefined,
      { baseEnv },
    )
    expect(res.code).toBe(0)
    expect(res.stdout).not.toContain(sentinel)
    const childEnv: unknown = JSON.parse(res.stdout)
    expect(childEnv).not.toHaveProperty('OPENROUTER_API_KEY')
    expect(childEnv).toMatchObject({ GH_TOKEN: 'ghp_test_token', GH_HOST: 'ghe.example.com' })
  })
})
