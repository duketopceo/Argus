import type { ExecFn } from '../detect.js'

/** Copy an environment without the OpenRouter key, for onboarding subprocesses. */
export function stripOpenRouterKey(
  input: Record<string, string | undefined>,
): Record<string, string> {
  const clean: Record<string, string> = {}
  for (const [key, value] of Object.entries(input)) {
    if (key.toUpperCase() === 'OPENROUTER_API_KEY' || value === undefined) continue
    clean[key] = value
  }
  return clean
}

/** Wrap an ExecFn so every child gets a base environment without OPENROUTER_API_KEY. */
export function scrubbedExec(baseExec: ExecFn): ExecFn {
  return (cmd, args, timeoutMs, env, opts) => {
    const base = stripOpenRouterKey(opts?.baseEnv ?? process.env)
    const child = env === undefined ? undefined : stripOpenRouterKey(env)
    return baseExec(cmd, args, timeoutMs, child, { ...opts, baseEnv: base })
  }
}
