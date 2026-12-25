import { type Config, resolveBatchModel } from './config.js'

/**
 * Effective primary code model: ARGUS_CODE_MODEL overrides checkout config,
 * matching code-review's operator-env precedence.
 */
export function effectiveCodeModel(
  config: Pick<Config, 'code_model' | 'model'>,
  env: Record<string, string | undefined>,
): string {
  const envModel = env.ARGUS_CODE_MODEL?.trim()
  if (envModel !== undefined && envModel !== '') return envModel
  return config.code_model ?? config.model
}

/**
 * Effective review mode: valid ARGUS_REVIEW_MODE overrides checkout config,
 * matching code-review's operator-env precedence.
 */
export function effectiveReviewMode(
  config: Pick<Config, 'review'>,
  env: Record<string, string | undefined>,
): Config['review']['mode'] {
  const envMode = env.ARGUS_REVIEW_MODE?.trim()
  if (envMode === 'realtime' || envMode === 'batch') return envMode
  return config.review.mode
}

/**
 * Effective batch model override: non-empty ARGUS_BATCH_MODEL wins over
 * checkout config, matching code-review's operator-env precedence.
 */
export function effectiveBatchModel(
  config: Pick<Config, 'review'>,
  env: Record<string, string | undefined>,
): string | undefined {
  const envModel = env.ARGUS_BATCH_MODEL?.trim()
  if (envModel !== undefined && envModel !== '') return envModel
  return config.review.batchModel
}

/**
 * Every model a code review can send chunks to: the effective code model,
 * the triage-routed low-risk model when configured, and the resolved batch
 * model when batch mode is enabled. Order is stable and deduplicated.
 */
export function reviewModelCandidates(
  config: Pick<Config, 'code_model' | 'model' | 'review'>,
  env: Record<string, string | undefined>,
): string[] {
  const codeModel = effectiveCodeModel(config, env)
  const models = new Set<string>([codeModel])
  if (config.review.triage === 'route' && config.review.lowRiskModel !== undefined) {
    models.add(config.review.lowRiskModel)
  }
  if (effectiveReviewMode(config, env) === 'batch') {
    models.add(resolveBatchModel(codeModel, effectiveBatchModel(config, env)))
  }
  return [...models]
}

/** The model most likely to run the first review, used in progress copy. */
export function primaryReviewModel(
  config: Pick<Config, 'code_model' | 'model' | 'review'>,
  env: Record<string, string | undefined>,
): string {
  const codeModel = effectiveCodeModel(config, env)
  if (effectiveReviewMode(config, env) === 'batch') {
    return resolveBatchModel(codeModel, effectiveBatchModel(config, env))
  }
  return codeModel
}
