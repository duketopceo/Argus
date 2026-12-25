import { describe, expect, it } from 'vitest'
import { ESLint } from 'eslint'
import { join } from 'node:path'

async function lintSource(file: string, source: string) {
  const eslint = new ESLint({ cwd: process.cwd() })
  const [result] = await eslint.lintText(source, { filePath: join(process.cwd(), file) })
  return result
}

describe('lint guards for review outcomes', () => {
  it('rejects a one-argument skip call in the producer', async () => {
    const result = await lintSource('src/cli/code-review.ts', "skip('missing token')")
    expect(result.messages.some((m) => m.ruleId === 'no-restricted-syntax')).toBe(true)
  })

  it('allows a skip call with a typed outcome', async () => {
    const result = await lintSource(
      'src/cli/code-review.ts',
      "skip('missing token', { outcome: 'did-not-run', cause: 'runtime error' })",
    )
    expect(result.messages.some((m) => m.ruleId === 'no-restricted-syntax')).toBe(false)
  })

  it('rejects a literal review context name in the sticky comment renderer', async () => {
    const result = await lintSource('action/sticky-comment.cjs', "const name = 'argus-reviewer/health'")
    expect(result.messages.some((m) => m.ruleId === 'no-restricted-syntax')).toBe(true)
  })

  it('allows shared context constants in the sticky comment renderer', async () => {
    const result = await lintSource(
      'action/sticky-comment.cjs',
      'const name = REVIEW_HEALTH_CONTEXT',
    )
    expect(result.messages.some((m) => m.ruleId === 'no-restricted-syntax')).toBe(false)
  })
})
