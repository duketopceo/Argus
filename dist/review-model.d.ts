import { type Config } from './config.js';
/**
 * Effective primary code model: ARGUS_CODE_MODEL overrides checkout config,
 * matching code-review's operator-env precedence.
 */
export declare function effectiveCodeModel(config: Pick<Config, 'code_model' | 'model'>, env: Record<string, string | undefined>): string;
/**
 * Every model a code review can send chunks to: the effective code model,
 * the triage-routed low-risk model when configured, and the resolved batch
 * model when batch mode is enabled. Order is stable and deduplicated.
 */
export declare function reviewModelCandidates(config: Pick<Config, 'code_model' | 'model' | 'review'>, env: Record<string, string | undefined>): string[];
/** The model most likely to run the first review, used in progress copy. */
export declare function primaryReviewModel(config: Pick<Config, 'code_model' | 'model' | 'review'>, env: Record<string, string | undefined>): string;
