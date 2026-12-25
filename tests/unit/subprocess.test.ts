import { describe, expect, it } from 'vitest'
import type { ExecFn } from '../../src/detect.js'
import { scrubbedExec, stripOpenRouterKey } from '../../src/onboarding/subprocess.js'

describe('onboarding subprocess environment', () => {
  it('removes OPENROUTER_API_KEY from base and overlay environments', async () => {
    const seen: Array<{
      env: Record<string, string> | undefined
      baseEnv: Record<string, string> | undefined
    }> = []
    const fake: ExecFn = async (_cmd, _args, _timeoutMs, env, opts) => {
      seen.push({ env, baseEnv: opts?.baseEnv })
      return { code: 0, stdout: '', stderr: '' }
    }
    const exec = scrubbedExec(fake)
    await exec('git', ['status'], 1000, { EXTRA: '1', OPENROUTER_API_KEY: 'sentinel' }, {
      baseEnv: { PATH: '/usr/bin', OPENROUTER_API_KEY: 'sentinel' },
    })
    expect(seen[0]?.baseEnv).toEqual({ PATH: '/usr/bin' })
    expect(seen[0]?.env).toEqual({ EXTRA: '1' })
  })

  it('drops undefined values while copying the environment', () => {
    expect(stripOpenRouterKey({ PATH: '/usr/bin', EMPTY: undefined, OPENROUTER_API_KEY: 'x' })).toEqual({
      PATH: '/usr/bin',
    })
  })

  it('strips case variants such as openrouter_api_key', () => {
    expect(
      stripOpenRouterKey({
        PATH: '/usr/bin',
        openrouter_api_key: 'lower-sentinel',
        OpenRouter_Api_Key: 'mixed-sentinel',
        SAFE: '1',
      }),
    ).toEqual({ PATH: '/usr/bin', SAFE: '1' })
  })
})
