import { describe, expect, it } from 'vitest'
import { resolveConfig } from '../../src/config.js'
import {
  effectiveBatchModel,
  effectiveReviewMode,
  primaryReviewModel,
  reviewModelCandidates,
} from '../../src/review-model.js'

describe('review model environment precedence', () => {
  const base = resolveConfig({
    code_model: 'base/model',
    review: { mode: 'realtime', batchModel: 'config/batch' },
  })

  it('uses ARGUS_REVIEW_MODE=batch and ARGUS_BATCH_MODEL over config', () => {
    const env = { ARGUS_REVIEW_MODE: 'batch', ARGUS_BATCH_MODEL: 'env/batch' }
    expect(effectiveReviewMode(base, env)).toBe('batch')
    expect(effectiveBatchModel(base, env)).toBe('env/batch')
    expect(primaryReviewModel(base, env)).toBe('env/batch')
    expect(reviewModelCandidates(base, env)).toEqual(['base/model', 'env/batch'])
  })

  it('uses configured batch review when env overrides are absent', () => {
    const batchConfig = resolveConfig({
      code_model: 'base/model',
      review: { mode: 'batch', batchModel: 'config/batch' },
    })
    expect(effectiveReviewMode(batchConfig, {})).toBe('batch')
    expect(effectiveBatchModel(batchConfig, {})).toBe('config/batch')
    expect(primaryReviewModel(batchConfig, {})).toBe('config/batch')
    expect(reviewModelCandidates(batchConfig, {})).toEqual(['base/model', 'config/batch'])
  })

  it('ignores invalid mode, empty model, and realtime overrides', () => {
    const batchConfig = resolveConfig({
      code_model: 'base/model',
      review: { mode: 'batch', batchModel: 'config/batch' },
    })
    const env = { ARGUS_REVIEW_MODE: 'fast', ARGUS_BATCH_MODEL: '   ' }
    expect(effectiveReviewMode(batchConfig, env)).toBe('batch')
    expect(effectiveBatchModel(batchConfig, env)).toBe('config/batch')
    expect(primaryReviewModel(batchConfig, env)).toBe('config/batch')
    expect(reviewModelCandidates(batchConfig, env)).toEqual(['base/model', 'config/batch'])
    const realtimeEnv = { ARGUS_REVIEW_MODE: 'realtime', ARGUS_BATCH_MODEL: 'env/batch' }
    expect(effectiveReviewMode(batchConfig, realtimeEnv)).toBe('realtime')
    expect(primaryReviewModel(batchConfig, realtimeEnv)).toBe('base/model')
    expect(reviewModelCandidates(batchConfig, realtimeEnv)).toEqual(['base/model'])
  })
})
