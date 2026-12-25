import { describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'

import { rewriteReadOnlySpecifiers } from '../../src/config-ts.js'

import { DEFAULT_SANDBOX, resolveConfig } from '../../src/config.js'

describe('resolveConfig sandbox', () => {
  it('populates disabled defaults when sandbox is absent (KTD5)', () => {
    const config = resolveConfig()
    expect(config.sandbox).toEqual({
      enabled: false,
      // image is resolved at probe time to node:<host major>-slim.
      image: undefined,
      maxProbes: 3,
      timeoutMs: 120_000,
      memory: '2g',
      cpus: '2',
      pidsLimit: 256,
      allowForks: false,
    })
    expect(config.sandbox).toEqual(DEFAULT_SANDBOX)
  })

  it('fills unspecified fields of a partial sandbox block with defaults', () => {
    const config = resolveConfig({ sandbox: { enabled: true } })
    expect(config.sandbox.enabled).toBe(true)
    expect(config.sandbox.image).toBeUndefined()
    expect(config.sandbox.maxProbes).toBe(3)
    expect(config.sandbox.timeoutMs).toBe(120_000)
    expect(config.sandbox.memory).toBe('2g')
    expect(config.sandbox.cpus).toBe('2')
    expect(config.sandbox.pidsLimit).toBe(256)
    expect(config.sandbox.allowForks).toBe(false)
  })

  it('keeps explicit overrides', () => {
    const config = resolveConfig({
      sandbox: {
        enabled: true,
        image: 'node:20-slim',
        maxProbes: 5,
        timeoutMs: 60_000,
        memory: '4g',
        cpus: '4',
        pidsLimit: 128,
        allowForks: true,
      },
    })
    expect(config.sandbox).toEqual({
      enabled: true,
      image: 'node:20-slim',
      maxProbes: 5,
      timeoutMs: 60_000,
      memory: '4g',
      cpus: '4',
      pidsLimit: 128,
      allowForks: true,
    })
  })

  it('normalizes non-finite maxProbes/timeoutMs/pidsLimit to defaults', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const config = resolveConfig({ sandbox: { maxProbes: bad, timeoutMs: bad, pidsLimit: bad } })
      expect(config.sandbox.maxProbes).toBe(DEFAULT_SANDBOX.maxProbes)
      expect(config.sandbox.timeoutMs).toBe(DEFAULT_SANDBOX.timeoutMs)
      expect(config.sandbox.pidsLimit).toBe(DEFAULT_SANDBOX.pidsLimit)
    }
  })

  it('normalizes non-positive and fractional numeric fields like recordStepCap', () => {
    const bad = resolveConfig({ sandbox: { maxProbes: 0, timeoutMs: -5, pidsLimit: 0 } })
    expect(bad.sandbox.maxProbes).toBe(DEFAULT_SANDBOX.maxProbes)
    expect(bad.sandbox.timeoutMs).toBe(DEFAULT_SANDBOX.timeoutMs)
    expect(bad.sandbox.pidsLimit).toBe(DEFAULT_SANDBOX.pidsLimit)
    expect(resolveConfig({ sandbox: { maxProbes: 2.9 } }).sandbox.maxProbes).toBe(2)
  })

  it('returns a fresh sandbox per resolve — no shared state with defaults', () => {
    const a = resolveConfig()
    a.sandbox.maxProbes = 99
    expect(resolveConfig().sandbox.maxProbes).toBe(DEFAULT_SANDBOX.maxProbes)
    expect(DEFAULT_SANDBOX.maxProbes).toBe(3)
  })
})

describe('resolveConfig flow.healWriteback', () => {
  it('defaults to off and honors the pr opt-in', () => {
    expect(resolveConfig().flow.healWriteback).toBe('off')
    expect(resolveConfig({ flow: { healWriteback: 'pr' } }).flow.healWriteback).toBe('pr')
  })

  it('wrong-typed values degrade to off — never self-enable a write path', () => {
    for (const bad of [
      { flow: 'pr' },
      { flow: { healWriteback: true } },
      { flow: { healWriteback: 'yes' } },
      { flow: { healWriteback: 1 } },
      { flow: null },
    ]) {
      const config = resolveConfig(bad as never)
      expect(config.flow.healWriteback, JSON.stringify(bad)).toBe('off')
    }
  })
})

describe('resolveConfig explore', () => {
  it('populates disabled defaults when explore is absent', () => {
    const config = resolveConfig({})
    expect(config.explore).toEqual({ enabled: false, maxSteps: 20, budgetUsd: undefined })
  })

  it('fills unspecified fields of a partial explore block with defaults', () => {
    const config = resolveConfig({ explore: { enabled: true } })
    expect(config.explore.enabled).toBe(true)
    expect(config.explore.maxSteps).toBe(20)
    expect(config.explore.budgetUsd).toBeUndefined()
  })

  it('normalizes non-positive maxSteps and budgetUsd', () => {
    const config = resolveConfig({ explore: { enabled: true, maxSteps: 0, budgetUsd: -1 } })
    expect(config.explore.maxSteps).toBe(20)
    expect(config.explore.budgetUsd).toBeUndefined()
  })

  it('never self-enables on a mis-typed block', () => {
    const config = resolveConfig({ explore: 'yes' as never })
    expect(config.explore.enabled).toBe(false)
  })
})

describe('rewriteReadOnlySpecifiers', () => {
  it('resolves TS, directory index, JSON, bare packages, exports, and dynamic imports', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'argus-config-ts-'))
    await writeFile(join(dir, 'helper.ts'), 'export const budget = 2\n')
    await writeFile(join(dir, 'esm.mts'), 'export const m = 1\n')
    await writeFile(join(dir, 'cjs.cts'), 'export const c = 1\n')
    await mkdir(join(dir, 'sub'))
    await writeFile(join(dir, 'sub/index.ts'), 'export const sub = 1\n')
    await writeFile(join(dir, 'schema.json'), '{}')
    await mkdir(join(dir, 'node_modules/fixture-pkg'), { recursive: true })
    await writeFile(join(dir, 'node_modules/fixture-pkg/package.json'), '{"main":"index.js"}')
    await writeFile(join(dir, 'node_modules/fixture-pkg/index.js'), 'module.exports = {}\n')
    const configFile = join(dir, 'argus-reviewer.config.ts')
    const code = [
      "import { budget } from './helper.js'",
      "import { m } from './esm.mts'",
      "import { c } from './cjs.cts'",
      "import { sub } from './sub'",
      "import { sub as nested } from './sub/index'",
      "import pkg from 'fixture-pkg'",
      "import { readFile } from 'node:fs'",
      "import 'file:///tmp/absolute.js'",
      "export { budget } from './helper.js'",
      "export * from './sub'",
      "const dyn = await import('./sub/index')",
      "const data = await import('./schema.json')",
      "export default { budget, m, c, sub, nested, pkg, dyn, data, readFile }",
      '',
    ].join('\n')
    const rewritten = await rewriteReadOnlySpecifiers(code, configFile, ts)
    const helperUrl = pathToFileURL(join(dir, 'helper.ts')).href
    const mtsUrl = pathToFileURL(join(dir, 'esm.mts')).href
    const ctsUrl = pathToFileURL(join(dir, 'cjs.cts')).href
    const indexUrl = pathToFileURL(join(dir, 'sub/index.ts')).href
    const subUrl = pathToFileURL(join(dir, 'sub/index.ts')).href
    const pkgUrl = pathToFileURL(join(dir, 'node_modules/fixture-pkg/index.js')).href
    const jsonUrl = pathToFileURL(join(dir, 'schema.json')).href
    expect(rewritten).toContain(JSON.stringify(helperUrl))
    expect(rewritten).toContain(JSON.stringify(mtsUrl))
    expect(rewritten).toContain(JSON.stringify(ctsUrl))
    expect(rewritten).toContain(JSON.stringify(indexUrl))
    expect(rewritten).toContain(JSON.stringify(subUrl))
    expect(rewritten).toContain(JSON.stringify(pkgUrl))
    expect(rewritten).toContain(JSON.stringify(jsonUrl))
    expect(rewritten).toContain("'node:fs'")
    expect(rewritten).toContain("'file:///tmp/absolute.js'")
    expect(rewritten).not.toContain("'./helper.js'")
    expect(rewritten).not.toContain("'./esm.mts'")
    expect(rewritten).not.toContain("'./cjs.cts'")
    expect(rewritten).not.toContain("'./sub'")
    expect(rewritten).not.toContain("'./sub/index'")
    expect(rewritten).not.toContain("'./schema.json'")
    expect(code).toContain("'./helper.js'")
  })

  it('fails clearly when a relative config import is missing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'argus-config-ts-'))
    await expect(
      rewriteReadOnlySpecifiers("import './missing.js'\n", join(dir, 'argus-reviewer.config.ts'), ts),
    ).rejects.toThrow('config import not found: ./missing.js')
  })
})
