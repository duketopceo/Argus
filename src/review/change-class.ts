export type ReviewChangeClass = 'full' | 'docs' | 'deps'

const DOC_EXTENSIONS = new Set(['.md', '.mdx', '.rst', '.txt', '.adoc'])
const DOC_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'])
const SENSITIVE_DOC_BASENAMES = new Set([
  'REVIEW.md',
  'AGENTS.md',
  'CLAUDE.md',
  'GEMINI.md',
  'SKILL.md',
])

const DEPENDENCY_FILES = new Set([
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
  'Cargo.toml',
  'Cargo.lock',
  'go.mod',
  'go.sum',
  'pyproject.toml',
  'poetry.lock',
  'Pipfile',
  'Pipfile.lock',
  'requirements.txt',
  'Gemfile',
  'Gemfile.lock',
  'composer.json',
  'composer.lock',
])

function basename(path: string): string {
  const index = path.lastIndexOf('/')
  return index === -1 ? path : path.slice(index + 1)
}

function extension(name: string): string {
  const index = name.lastIndexOf('.')
  return index <= 0 ? '' : name.slice(index).toLowerCase()
}

function isSensitivePath(path: string): boolean {
  if (path.startsWith('.github/') || path.startsWith('.gitlab/') || path.startsWith('.circleci/')) {
    return true
  }
  if (path.startsWith('.cursor/') || path.startsWith('.claude/') || path.startsWith('.codex/')) {
    return true
  }
  return SENSITIVE_DOC_BASENAMES.has(basename(path))
}

function isDocsPath(path: string): boolean {
  if (isSensitivePath(path)) return false
  const name = basename(path)
  const ext = extension(name)
  const inDocsDir =
    path.startsWith('docs/') || path.startsWith('doc/') || path.startsWith('documentation/')
  if (DOC_EXTENSIONS.has(ext)) return true
  if (inDocsDir && DOC_IMAGE_EXTENSIONS.has(ext)) return true
  return false
}

function isDependencyPath(path: string): boolean {
  const name = basename(path)
  if (DEPENDENCY_FILES.has(name)) return true
  return /^requirements(?:[-_.][^/]+)?\.txt$/.test(name)
}

/**
 * Classify a PR's changed paths for light routing. Security-sensitive policy,
 * agent instruction, workflow, and config paths always stay full review, as
 * do mixed docs+dependency changes.
 */
export function classifyReviewChangeClass(
  files: readonly { filename: string }[],
): ReviewChangeClass {
  if (files.length === 0) return 'full'
  if (files.every((file) => isDependencyPath(file.filename))) return 'deps'
  if (files.every((file) => isDocsPath(file.filename))) return 'docs'
  return 'full'
}
