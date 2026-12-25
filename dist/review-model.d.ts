import { type Config } from './config.js';
/**
 * Effective primary code model: ARGUS_CODE_MODEL overrides checkout config,
 * matching code-review's operator-env precedence.
 */
export declare function effectiveCodeModel(config: Pick<Config, 'code_model' | 'model'>, env: Record<string, string | undefined>): string;
/**
 * Effective review mode: valid ARGUS_REVIEW_MODE overrides checkout config,
 * matching code-review's operator-env precedence.
 */
export declare function effectiveReviewMode(config: Pick<Config, 'review'>, env: Record<string, string | undefined>): Config['review']['mode'];
/**
 * Effective batch model override: non-empty ARGUS_BATCH_MODEL wins over
 * checkout config, matching code-review's operator-env precedence.
 */
export declare function effectiveBatchModel(config: Pick<Config, 'review'>, env: Record<string, string | undefined>): string | undefined;
/**
 * Every model a code review can send chunks to: the effective code model,
 * the triage-routed low-risk model when configured, and the resolved batch
 * model when batch mode is enabled. Order is stable and deduplicated.
 */
export declare function reviewModelCandidates(config: Pick<Config, 'code_model' | 'model' | 'review'>, env: Record<string, string | undefined>): string[];
/** The model most likely to run the first review, used in progress copy. */
export declare function primaryReviewModel(config: Pick<Config, 'code_model' | 'model' | 'review'>, env: Record<string, string | undefined>): string;
