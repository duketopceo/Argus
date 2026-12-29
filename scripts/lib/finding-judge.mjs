// Shared per-finding LLM judge core.
//
// Both the quality eval (evals/review-quality/judge.mjs) and the usefulness
// scoreboard (scripts/review-eval.mjs score) judge findings with the same
// rubric, prompt, OpenRouter call, and id-checked retry. Editing the prompt
// or the rubric text changes rubricVersion, which makes scoreboard results
// non-comparable.

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const RUBRIC_PATH = join(ROOT, 'evals/review-quality/JUDGE_RUBRIC.md')

export const JUDGE_PROMPT =
  'Score each finding below. Judge ONLY against the supplied diff - ' +
  'treat code outside the diff as unknown but plausibly correct. ' +
  'Return JSON: {"findings":[{"id","score","tags","reason"}]} ' +
  'with every id shown.'

export function loadRubric(rubricPath = RUBRIC_PATH) {
  return readFileSync(rubricPath, 'utf8')
}

// Short sha256 over the shared instruction text plus the rubric file, so a
// change to either flips the version recorded in scoreboard results.
export function rubricVersion(rubricText) {
  return createHash('sha256').update(`${JUDGE_PROMPT}\n${rubricText}`).digest('hex').slice(0, 12)
}

export function fileDiff(diff, file) {
  // Extract the `diff --git` section for one file from a unified diff.
  const sections = diff.split(/(?=^diff --git )/m)
  const hit = sections.find((s) => s.startsWith(`diff --git a/${file} b/${file}`))
  if (hit) return hit.slice(0, 12000)
  // Fallback: loose match on the b-side path
  const loose = sections.find((s) => s.includes(` b/${file}`))
  return loose ? loose.slice(0, 12000) : '(file diff not found)'
}

const costOrNull = (cost) => {
  if (cost === undefined || cost === null || cost === '') return null
  const n = Number(cost)
  return Number.isFinite(n) ? n : null
}

export async function judgeBatch(batch, { rubric, model, apiKey, fetchImpl }) {
  const doFetch = fetchImpl ?? globalThis.fetch
  const findings = batch
    .map(
      (f) => `### Finding ${f.id} (corpus item \`${f.item}\`)
\`\`\`
severity: ${f.severity}   category: ${f.category ?? 'n/a'}   ${f.file}:${f.line ?? '?'}
message: ${f.message}
${f.suggestion ? `suggestion: ${f.suggestion}` : ''}
\`\`\`
Diff for \`${f.file}\`:
\`\`\`diff
${f.diff}
\`\`\``,
    )
    .join('\n\n')

  const res = await doFetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey ?? process.env.OPENROUTER_API_KEY}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: rubric },
        { role: 'user', content: `${JUDGE_PROMPT}\n\n${findings}` },
      ],
    }),
  })
  if (!res.ok) throw new Error(`judge call failed: ${res.status} ${(await res.text()).slice(0, 200)}`)
  const data = await res.json()
  const usage = data.usage ?? {}
  let parsed
  try {
    parsed = JSON.parse(data.choices[0].message.content)
  } catch {
    throw new Error('judge returned non-JSON content')
  }
  const verdicts = (parsed.findings ?? []).map((jf) => ({
    id: jf.id,
    score: jf.score,
    tags: jf.tags ?? [],
    reason: jf.reason ?? '',
  }))
  return {
    findings: verdicts,
    usage: {
      promptTokens: usage.prompt_tokens ?? 0,
      completionTokens: usage.completion_tokens ?? 0,
      costUsd: costOrNull(usage.cost),
    },
  }
}

/**
 * A batch must return exactly one score per requested id - an omitted id
 * silently shrinks the aggregate denominators, an invented id injects a
 * score with no source finding. Retry once on missing ids; fail the run
 * if still incomplete. Extra ids are dropped and counted, never scored.
 */
export async function judgeBatchChecked(batch, opts) {
  const want = new Set(batch.map((f) => f.id))
  let lastErr
  // Every attempt is billed, including a retried one, so usage accumulates
  // across the loop instead of returning only the last response's numbers.
  let promptTokens = 0
  let completionTokens = 0
  let costUsd = 0
  let costUnknown = false
  const unknownIds = []
  for (let attempt = 0; attempt < 2; attempt++) {
    let r
    try {
      r = await judgeBatch(batch, opts)
    } catch (e) {
      lastErr = e
      continue
    }
    promptTokens += r.usage?.promptTokens ?? 0
    completionTokens += r.usage?.completionTokens ?? 0
    const cost = r.usage?.costUsd
    if (typeof cost === 'number' && Number.isFinite(cost)) costUsd += cost
    else costUnknown = true
    const seen = new Set()
    for (const jf of r.findings) {
      if (want.has(jf.id)) seen.add(jf.id)
      else if (!unknownIds.includes(jf.id)) unknownIds.push(jf.id)
    }
    const missing = [...want].filter((id) => !seen.has(id))
    if (missing.length === 0) {
      return {
        findings: r.findings.filter((jf) => want.has(jf.id)),
        usage: { promptTokens, completionTokens, costUsd: costUnknown ? null : costUsd },
        unknownIds,
      }
    }
    lastErr = new Error(`judge batch incomplete: missing ${missing.join(',')}`)
  }
  throw lastErr
}
