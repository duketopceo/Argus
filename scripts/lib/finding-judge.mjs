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

const headerLine = (section) => {
  const nl = section.indexOf('\n')
  return nl === -1 ? section : section.slice(0, nl)
}

export const NO_FILE_DIFF = '(file diff not found)'

export function fileDiff(diff, file) {
  // Extract the `diff --git` section for one file from a unified diff.
  const sections = diff.split(/(?=^diff --git )/m)
  const hit = sections.find(
    (s) => headerLine(s) === `diff --git a/${file} b/${file}`,
  )
  if (hit) return hit.slice(0, 12000)
  // Fallback for renames: match the exact destination path on the header
  // line only, never hunk content that happens to contain ` b/<file>`.
  const loose = sections.find((s) => {
    const header = headerLine(s)
    return header.endsWith(` b/${file}`) || header.endsWith(` "b/${file}"`)
  })
  return loose ? loose.slice(0, 12000) : NO_FILE_DIFF
}

// Covers the request and the response body; the checked judge retries once, so
// one batch waits at most twice this.
export const JUDGE_TIMEOUT_MS = 180_000

const costOrNull = (cost) => {
  if (cost === undefined || cost === null || cost === '') return null
  const n = Number(cost)
  return Number.isFinite(n) ? n : null
}

export async function judgeBatch(
  batch,
  { rubric, model, apiKey, fetchImpl, timeoutMs = JUDGE_TIMEOUT_MS },
) {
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
    signal: AbortSignal.timeout(timeoutMs),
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
  let data
  try {
    data = await res.json()
  } catch {
    const err = new Error('judge returned an unreadable response body')
    err.usage = { promptTokens: 0, completionTokens: 0, costUsd: null }
    throw err
  }
  const usage = data.usage ?? {}
  const usageSummary = {
    promptTokens: usage.prompt_tokens ?? 0,
    completionTokens: usage.completion_tokens ?? 0,
    costUsd: costOrNull(usage.cost),
  }
  // Usage is billed even when the content fails to parse or has the wrong
  // shape, so every failure from here on carries it.
  const fail = (message) => Object.assign(new Error(message), { usage: usageSummary })
  let parsed
  try {
    parsed = JSON.parse(data.choices[0].message.content)
  } catch {
    throw fail('judge returned non-JSON content')
  }
  const list = parsed?.findings ?? []
  const isObject = (v) => v !== null && typeof v === 'object'
  if (!isObject(parsed) || !Array.isArray(list) || !list.every(isObject)) {
    throw fail('judge returned JSON of the wrong shape')
  }
  const verdicts = list.map((jf) => ({
    id: jf.id,
    score: jf.score,
    tags: jf.tags ?? [],
    reason: jf.reason ?? '',
  }))
  return {
    findings: verdicts,
    usage: usageSummary,
  }
}

/**
 * A batch must return exactly one score per requested id - an omitted id
 * silently shrinks the aggregate denominators, an invented id injects a
 * score with no source finding. Retry once on missing ids; fail the run
 * if still incomplete. Extra ids are dropped and counted, never scored.
 */
const validScore = (score) =>
  typeof score === 'number' && Number.isFinite(score) && score >= 1 && score <= 5

const validTags = (tags) => Array.isArray(tags) && tags.every((t) => typeof t === 'string')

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
  const addUsage = (u) => {
    // No usage (timeout, connection failure, HTTP error) means the attempt's
    // cost is unknown, not zero.
    if (!u) {
      costUnknown = true
      return
    }
    promptTokens += u.promptTokens ?? 0
    completionTokens += u.completionTokens ?? 0
    const cost = u.costUsd
    if (typeof cost === 'number' && Number.isFinite(cost)) costUsd += cost
    else costUnknown = true
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    let r
    try {
      r = await judgeBatch(batch, opts)
    } catch (e) {
      lastErr = e
      // An error carries usage when its response arrived with some.
      addUsage(e?.usage)
      continue
    }
    addUsage(r.usage)
    const counts = new Map()
    let duplicateId = null
    for (const jf of r.findings) {
      if (want.has(jf.id)) {
        counts.set(jf.id, (counts.get(jf.id) ?? 0) + 1)
        if (counts.get(jf.id) > 1) duplicateId = jf.id
      } else if (!unknownIds.includes(jf.id)) unknownIds.push(jf.id)
    }
    if (duplicateId) {
      lastErr = new Error(`judge batch duplicate id: ${duplicateId}`)
      continue
    }
    const missing = [...want].filter((id) => !counts.has(id))
    if (missing.length > 0) {
      lastErr = new Error(`judge batch incomplete: missing ${missing.join(',')}`)
      continue
    }
    const badScore = r.findings.find((jf) => want.has(jf.id) && !validScore(jf.score))
    if (badScore) {
      lastErr = new Error(`judge batch invalid score for ${badScore.id}: ${JSON.stringify(badScore.score)}`)
      continue
    }
    const badTags = r.findings.find((jf) => want.has(jf.id) && !validTags(jf.tags))
    if (badTags) {
      lastErr = new Error(`judge batch invalid tags for ${badTags.id}: ${JSON.stringify(badTags.tags)}`)
      continue
    }
    return {
      findings: r.findings.filter((jf) => want.has(jf.id)),
      usage: { promptTokens, completionTokens, costUsd: costUnknown ? null : costUsd },
      unknownIds,
    }
  }
  throw lastErr
}
