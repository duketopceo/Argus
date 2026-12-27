import { describe, expect, it } from 'vitest'

import {
  conclusionFromReport,
  manifestRow,
  renderCommentHead,
  renderManifestComment,
  renderMissingKeyComment,
  SENTINEL,
} from '../../src/report/comment.js'
import { RunReport } from '../../src/report/run.js'
import { manifestToRunView } from '../../src/report/viewmodel.js'
import { fixtureManifest } from '../fixtures/manifest.js'

const meta = { version: '0.4.0', runUrl: 'https://github.com/run/1' }

function statusOf(body: string): string {
  return /^> ### .*?Argus: (.+)$/m.exec(body)?.[1] ?? ''
}

// U4/R6: the TS reference renders the sticky grammar straight from the shared
// manifest view-model. Whole bodies are pinned against the action renderer
// by tests/unit/comment-golden.test.ts; these cover the reference on its own.
describe('renderManifestComment', () => {
  it('renders header, verdict line, every lane in canonical order, folds and footer', () => {
    const body = renderManifestComment(fixtureManifest(), meta)

    expect(body.startsWith(`${SENTINEL}\n> [!CAUTION]\n> ### `)).toBe(true)
    expect(statusOf(body)).toBe('⊘ failed')
    expect(body.split(SENTINEL)).toHaveLength(2)
    expect(body).toContain('> **flow failed, a0 inconclusive** · head `abc1234` · $0.006200 · 120.0s')
    expect(body).toContain('- **review** · ● passed · 2 findings · ▰▱▱▱ suspected · $0.004200')
    expect(body).toContain(
      '- **flow** · ⊘ failed · landing.test.ts: assertion failed · ▰▰▰▱ exercised · $0.001500',
    )
    expect(body).toContain('- **app** · ● passed · expected state verified · ▰▰▰▱ exercised · $0.000500')
    expect(body).toContain(
      '- **a0** · ◐ inconclusive · delegation returned — self-reported · ▰▱▱▱ suspected · unmetered',
    )
    expect(body).toContain('No code review report is attached to this run.')
    expect(body).toContain('<summary>Spend ledger</summary>')
    expect(body).toContain('| Total |  | 8 | 8000 | $0.006200 |')
    expect(body).toContain('**Fingerprint cache:** 2 hit(s) · 1 miss(es) · 1 heal(s)')
    expect(body).toContain('- Head binding: match, checkout matches the intended PR head')
    expect(body.trimEnd().endsWith(
      '<sub>Argus 0.4.0 · [workflow run and evidence](https://github.com/run/1) · self-hosted, BYOK</sub>',
    )).toBe(true)
  })

  it('renders a validated protocol diagnostic with base provenance', () => {
    const manifest = fixtureManifest()
    manifest.lanes.review.protocol = {
      schemaVersion: 1,
      sha256: 'a'.repeat(64),
      baseStatus: 'loaded',
      baseFile: 'REVIEW.md',
      baseSha: 'b'.repeat(40),
    }
    const body = renderManifestComment(manifest, meta)
    expect(body).toContain('- Protocol: aaaaaaaaaaaa (REVIEW.md @ bbbbbbbbbbbb)')
  })

  it('omits the protocol diagnostic when the hash is not canonical lowercase hex', () => {
    const manifest = fixtureManifest()
    manifest.lanes.review.protocol = {
      schemaVersion: 1,
      sha256: 'A'.repeat(64),
      baseStatus: 'loaded',
      baseFile: 'REVIEW.md',
      baseSha: 'b'.repeat(40),
    }
    const body = renderManifestComment(manifest, meta)
    expect(body).not.toContain('Protocol:')
  })

  it('renders unselected lanes as skipped rows in canonical position', () => {
    const manifest = fixtureManifest()
    manifest.lanes.app.selected = false
    manifest.lanes.app.status = 'skipped'
    const body = renderManifestComment(manifest, meta)
    expect(body).toContain('- **app** · – skipped · not selected')
    expect(body.indexOf('**app**')).toBeGreaterThan(body.indexOf('**review**'))
    expect(body.indexOf('**app**')).toBeLessThan(body.indexOf('**a0**'))
  })

  it('masks secret-shaped tokens in lane detail before they reach a PR', () => {
    const manifest = fixtureManifest()
    manifest.lanes.flow.reason = 'auth failed: sk-or-v1-abcdef12345'
    const body = renderManifestComment(manifest, meta)
    expect(body).not.toContain('sk-or-v1-abcdef12345')
    expect(body).toContain('auth failed: •••')
  })

  it('omits the run link when there is none', () => {
    const body = renderManifestComment(fixtureManifest(), { version: '0.4.0' })
    expect(body).toContain('<sub>Argus 0.4.0 · self-hosted, BYOK</sub>')
  })
})

describe('manifestRow review skip typing', () => {
  it('shows a manifest-backed review lane as did-not-run when its outcome did not run', () => {
    const lane = manifestToRunView(fixtureManifest()).lanes.find((l) => l.lane === 'review')!
    const row = manifestRow(lane, {
      ok: false,
      skipped: true,
      outcome: { outcome: 'did-not-run', cause: 'no reviewable lanes' },
    })
    expect(row.status).toBe('unavailable')
    expect(row.statusLabel).toBe('◌ did not run')
    expect(row.result).toBe('did not run · no reviewable lanes')
    expect(row.proof).toBe('none')
    expect(row.spend).toBe('')
  })

  it('shows a manifest-backed review lane as skipped by design only for skipped-by-design', () => {
    const lane = manifestToRunView(fixtureManifest()).lanes.find((l) => l.lane === 'review')!
    const row = manifestRow(lane, {
      ok: false,
      skipped: true,
      outcome: { outcome: 'skipped-by-design', reason: 'empty diff' },
    })
    expect(row.status).toBe('skipped')
    expect(row.statusLabel).toBe('– skipped by design')
    expect(row.result).toBe('skipped by design · empty diff')
    expect(row.proof).toBeNull()
  })

  it('does not rewrite a non-review lane from a skipped review report', () => {
    const lane = manifestToRunView(fixtureManifest()).lanes.find((l) => l.lane === 'flow')!
    const row = manifestRow(lane, {
      ok: false,
      skipped: true,
      outcome: { outcome: 'did-not-run', cause: 'runtime error' },
    })
    expect(row.status).toBe(lane.status)
    expect(row.result).toBe(lane.reason ?? lane.summary ?? '')
  })
})

describe('renderCommentHead', () => {
  it('ends at the findings summary, before any fold', () => {
    const head = renderCommentHead({ body: 'manifest', manifest: fixtureManifest() })
    expect(head).not.toContain('<details>')
    expect(head.trimEnd().split('\n').at(-1)).toBe('No code review report is attached to this run.')
  })

  it('never shows a positive verdict on a failed run', () => {
    const head = renderCommentHead({
      body: 'review-only',
      ok: false,
      codeReview: { ok: true, skipped: false, verdict: 'approve', findings: [] },
    })
    expect(statusOf(head)).toBe('⊘ failed')
  })

  it('renders the walkthrough as a head line above the findings summary', () => {
    const head = renderCommentHead({
      body: 'review-only',
      ok: true,
      codeReview: {
        ok: true,
        skipped: false,
        verdict: 'approve',
        findings: [{ file: 'a.ts', line: 1, severity: 'nit', message: 'm' }],
        walkthrough: 'Adds the a.ts helper module',
      },
    })
    const wi = head.indexOf('Adds the a.ts helper module')
    const fi = head.indexOf('nit')
    expect(wi).toBeGreaterThan(-1)
    expect(wi).toBeLessThan(fi)
  })

  it('sanitizes and flattens walkthrough prose', () => {
    const head = renderCommentHead({
      body: 'review-only',
      ok: true,
      codeReview: {
        ok: true,
        skipped: false,
        verdict: 'approve',
        findings: [],
        walkthrough: 'line one\nline two @mention </details>',
      },
    })
    expect(head).not.toContain('</details>')
    expect(head).not.toContain('line one\nline two')
  })
})

describe('renderMissingKeyComment', () => {
  it('shows did-not-run with cause and a copyable fix line', () => {
    const body = renderMissingKeyComment(meta)
    expect(statusOf(body)).toBe('◌ did not run')
    expect(body).toContain('**missing key:**')
    expect(body).toContain('`gh secret set OPENROUTER_API_KEY`')
  })
})

describe('conclusionFromReport', () => {
  it('maps pass, fail and missing-key to the correct check-run conclusion', () => {
    const report = { ok: true } as RunReport
    expect(conclusionFromReport(report)).toBe('success')
    expect(conclusionFromReport({ ...report, ok: false })).toBe('failure')
    expect(conclusionFromReport(undefined, true)).toBe('neutral')
  })
})
