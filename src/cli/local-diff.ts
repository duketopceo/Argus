import { relative } from 'node:path'
import { type ExecFn, defaultExec } from '../detect.js'
import type { PrMeta } from '../evidence/ci.js'
import { GIT_DIFF_PATH_FLAGS } from '../review/difftext.js'

export interface PrFile {
  filename: string
  previous_filename?: string
  patch?: string
}

export type LocalDiffScope =
  | { kind: 'commit'; parentSha: string; commitSha?: string }
  | { kind: 'unborn' }

export type LocalDiffResult =
  | { files: PrFile[]; meta: PrMeta & { headSha: string; baseSha: string }; diff: string }
  | { error: string }

export type LoadedLocalDiff = Extract<LocalDiffResult, { files: PrFile[] }>

export interface PreloadedLocalReview {
  result: LoadedLocalDiff
  baseLabel: string
  detail?: string
}

/**
 * Split `git diff` text into per-file PrFile entries - the local-diff
 * equivalent of the PR-files API response (which also reports `patch`
 * per file). `+++ b/` names new/copied files; `--- a/` covers deletions.
 */
export function filesFromUnifiedDiff(diff: string): PrFile[] {
  const files: PrFile[] = []
  for (const sec of diff.split(/^(?=diff --git )/m)) {
    if (!sec.startsWith('diff --git ')) continue
    const name =
      /^\+\+\+ b\/(.+)$/m.exec(sec)?.[1] ??
      /^--- a\/(.+)$/m.exec(sec)?.[1] ??
      /^diff --git a\/(.+?) b\//.exec(sec)?.[1]
    if (name === undefined) continue
    files.push({ filename: name, patch: sec })
  }
  return files
}

// diff.* user config (mnemonicPrefix, srcPrefix, noprefix, quotePath)
// rewrites the a/ and b/ headers parsers walk - pin them so a user's
// gitconfig cannot silently empty or reshape the scan surface.
export const DIFF_PREFIX_FLAGS = GIT_DIFF_PATH_FLAGS

export function isSensitiveNewFilePath(name: string): boolean {
  const base = (name.split('/').pop() ?? name).toLowerCase()
  return (
    base === '.env' ||
    base.startsWith('.env.') ||
    base === '.envrc' ||
    base.startsWith('.env-') ||
    base.endsWith('.pem') ||
    base.endsWith('.key') ||
    base.endsWith('.p12') ||
    base.endsWith('.pfx') ||
    base.endsWith('.token') ||
    base.startsWith('id_rsa') ||
    base.startsWith('id_ed25519') ||
    base.startsWith('id_ecdsa') ||
    base.startsWith('id_dsa') ||
    base.startsWith('credentials') ||
    base === '.npmrc' ||
    base === '.netrc' ||
    base === '.git-credentials' ||
    base === '.htpasswd'
  )
}

function normalizedExcluded(cwd: string, excludeDirs: string[]): string[] {
  return excludeDirs
    .map((d) => relative(cwd, d).replace(/\\/g, '/').replace(/\/?$/, '/'))
    .filter((p) => p !== '/' && !p.startsWith('../'))
}

function pathBlocked(name: string, excluded: string[], omitSensitive: boolean): boolean {
  const normalized = name.replace(/\\/g, '/')
  if (excluded.some((p) => normalized.startsWith(p))) return true
  return omitSensitive && isSensitiveNewFilePath(normalized)
}

function sectionPaths(section: string): string[] {
  const paths: string[] = []
  for (const line of section.split('\n')) {
    if (line.startsWith('--- a/')) paths.push(line.slice(6))
    else if (line.startsWith('+++ b/')) paths.push(line.slice(6))
  }
  if (paths.length === 0) {
    const header = /^diff --git a\/(.+?) b\/(.+)$/m.exec(section)
    if (header !== null) paths.push(header[1] ?? '', header[2] ?? '')
  }
  return paths
}

export function filterUnifiedDiff(
  diff: string,
  excluded: string[],
  omitSensitive: boolean,
): string {
  if (excluded.length === 0 && !omitSensitive) return diff
  const kept: string[] = []
  for (const section of diff.split(/^(?=diff --git )/m)) {
    if (!section.startsWith('diff --git ')) continue
    if (sectionPaths(section).some((name) => pathBlocked(name, excluded, omitSensitive))) continue
    kept.push(section)
  }
  return kept.join('')
}

async function diffAsNewFiles(
  cwd: string,
  names: string,
  excluded: string[],
  exec: ExecFn,
  omitSensitive: boolean,
): Promise<string> {
  let combined = ''
  for (const name of names.split('\0').filter((n) => n !== '')) {
    if (pathBlocked(name, excluded, omitSensitive)) continue
    // --no-index exits 1 on differences - that is the success case here.
    const part = await exec(
      'git',
      [
        ...DIFF_PREFIX_FLAGS,
        '-C',
        cwd,
        'diff',
        '--no-ext-diff',
        '--no-index',
        '--',
        '/dev/null',
        name,
      ],
      30_000,
    )
    if (part.code !== 0 && part.code !== 1) continue
    combined += part.stdout
  }
  return combined
}

function metaOf(headSha: string, baseSha: string): PrMeta & { headSha: string; baseSha: string } {
  return {
    headSha,
    baseSha,
    baseRef: undefined,
    headRef: undefined,
    isFork: false,
    authorAssociation: 'OWNER',
    labels: [],
    pushedAt: undefined,
    labelApprovedAt: undefined,
    title: undefined,
    body: undefined,
  }
}

async function loadCommitDiff(
  cwd: string,
  scope: Extract<LocalDiffScope, { kind: 'commit' }>,
  excluded: string[],
  omitSensitive: boolean,
  exec: ExecFn,
): Promise<LocalDiffResult> {
  const targetRef = scope.commitSha ?? 'HEAD'
  const head = await exec('git', ['-C', cwd, 'rev-parse', '--verify', `${targetRef}^{commit}`], 30_000)
  if (head.code !== 0) return { error: `commit "${targetRef}" does not resolve` }
  const parent = await exec(
    'git',
    ['-C', cwd, 'rev-parse', '--verify', `${scope.parentSha}^{commit}`],
    30_000,
  )
  if (parent.code !== 0) {
    return { error: `parent commit "${scope.parentSha}" does not resolve` }
  }
  const headSha = head.stdout.trim()
  const parentSha = parent.stdout.trim()
  const raw = await exec(
    'git',
    [...DIFF_PREFIX_FLAGS, '-C', cwd, 'diff', '--no-ext-diff', `${parentSha}..${headSha}`],
    60_000,
  )
  if (raw.code !== 0) {
    return { error: `git diff failed: ${raw.stderr.trim().slice(0, 200)}` }
  }
  const diff = filterUnifiedDiff(raw.stdout, excluded, omitSensitive)
  return { files: filesFromUnifiedDiff(diff), meta: metaOf(headSha, parentSha), diff }
}

async function loadUnbornDiff(
  cwd: string,
  excluded: string[],
  omitSensitive: boolean,
  exec: ExecFn,
): Promise<LocalDiffResult> {
  const listed = await exec(
    'git',
    ['-C', cwd, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    30_000,
  )
  if (listed.code !== 0) {
    return { error: `git ls-files failed: ${listed.stderr.trim().slice(0, 200)}` }
  }
  const diff = await diffAsNewFiles(cwd, listed.stdout, excluded, exec, omitSensitive)
  return { files: filesFromUnifiedDiff(diff), meta: metaOf('unborn', 'empty'), diff }
}

async function loadWorktreeDiff(
  cwd: string,
  baseRef: string,
  excluded: string[],
  omitSensitive: boolean,
  exec: ExecFn,
): Promise<LocalDiffResult> {
  const base = await exec(
    'git',
    ['-C', cwd, 'rev-parse', '--verify', `${baseRef}^{commit}`],
    30_000,
  )
  if (base.code !== 0) {
    return { error: `base ref "${baseRef}" does not resolve to a commit` }
  }
  const head = await exec('git', ['-C', cwd, 'rev-parse', 'HEAD'], 30_000)
  if (head.code !== 0) return { error: 'checkout has no HEAD commit' }
  // Merge-base picks PR-style semantics ("what my branch changed"), not
  // whatever happened to land on the base ref since. Unrelated histories
  // fall back to the ref itself.
  const mb = await exec('git', ['-C', cwd, 'merge-base', base.stdout.trim(), 'HEAD'], 30_000)
  const baseSha = mb.code === 0 && mb.stdout.trim() !== '' ? mb.stdout.trim() : base.stdout.trim()
  const headSha = head.stdout.trim()
  // --no-ext-diff: a scanned repo's own .git/config can set diff.external
  // to an arbitrary command; never execute it while producing the diff.
  const raw = await exec(
    'git',
    [...DIFF_PREFIX_FLAGS, '-C', cwd, 'diff', '--no-ext-diff', baseSha],
    60_000,
  )
  if (raw.code !== 0) {
    return { error: `git diff failed: ${raw.stderr.trim().slice(0, 200)}` }
  }
  const tracked = filterUnifiedDiff(raw.stdout, excluded, omitSensitive)
  const untracked = await exec(
    'git',
    ['-C', cwd, 'ls-files', '-z', '--others', '--exclude-standard'],
    30_000,
  )
  if (untracked.code !== 0) {
    return { error: `git ls-files failed: ${untracked.stderr.trim().slice(0, 200)}` }
  }
  // Argus's own output dirs (report dir, live-log cache dir) exist before
  // the diff is materialized - reviewing live.ndjson mid-write is
  // self-referential noise, so untracked paths under them never land.
  const diff = tracked + (await diffAsNewFiles(cwd, untracked.stdout, excluded, exec, omitSensitive))
  return { files: filesFromUnifiedDiff(diff), meta: metaOf(headSha, baseSha), diff }
}

export async function loadLocalDiff(
  cwd: string,
  baseRef: string | undefined,
  exec: ExecFn = defaultExec,
  opts: { excludeDirs?: string[]; scope?: LocalDiffScope; omitSensitiveNewFiles?: boolean } = {},
): Promise<LocalDiffResult> {
  const excluded = normalizedExcluded(cwd, opts.excludeDirs ?? [])
  const omitSensitive = opts.omitSensitiveNewFiles === true
  if (opts.scope?.kind === 'commit') {
    return loadCommitDiff(cwd, opts.scope, excluded, omitSensitive, exec)
  }
  if (opts.scope?.kind === 'unborn') {
    return loadUnbornDiff(cwd, excluded, omitSensitive, exec)
  }
  if (baseRef === undefined) return { error: 'no base ref provided' }
  return loadWorktreeDiff(cwd, baseRef, excluded, omitSensitive, exec)
}
