import { describe, expect, it } from 'vitest'

import { classifyReviewChangeClass } from '../../src/review/change-class.js'

const files = (...names: string[]) => names.map((filename) => ({ filename }))

describe('classifyReviewChangeClass', () => {
  it('routes documentation-only changes to the docs class', () => {
    expect(classifyReviewChangeClass(files('README.md'))).toBe('docs')
    expect(classifyReviewChangeClass(files('docs/guide.md', 'docs/image.png'))).toBe('docs')
    expect(classifyReviewChangeClass(files('docs/nested/changelog.mdx'))).toBe('docs')
  })

  it('routes dependency and lockfile-only changes to the deps class', () => {
    expect(classifyReviewChangeClass(files('package.json'))).toBe('deps')
    expect(classifyReviewChangeClass(files('package.json', 'package-lock.json'))).toBe('deps')
    expect(classifyReviewChangeClass(files('requirements-dev.txt'))).toBe('deps')
    expect(classifyReviewChangeClass(files('go.mod', 'go.sum'))).toBe('deps')
  })

  it('keeps sensitive policy, agent, and workflow paths on full review', () => {
    expect(classifyReviewChangeClass(files('REVIEW.md'))).toBe('full')
    expect(classifyReviewChangeClass(files('AGENTS.md'))).toBe('full')
    expect(classifyReviewChangeClass(files('.github/instructions/security.md'))).toBe('full')
    expect(classifyReviewChangeClass(files('.claude/settings.md'))).toBe('full')
    expect(classifyReviewChangeClass(files('docs/script.ts'))).toBe('full')
  })

  it('treats mixed docs and dependencies, source, empty, and unknown changes as full', () => {
    expect(classifyReviewChangeClass(files('docs/guide.md', 'package.json'))).toBe('full')
    expect(classifyReviewChangeClass(files('docs/guide.md', 'src/index.ts'))).toBe('full')
    expect(classifyReviewChangeClass(files('src/index.ts'))).toBe('full')
    expect(classifyReviewChangeClass([])).toBe('full')
  })
})
