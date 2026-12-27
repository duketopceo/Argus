// Entry point for `npm run build:parity` — esbuild bundles these shared
// report/inline helpers from src/ into action/parity.cjs. The action's
// sticky-comment.cjs destructures this file at require() time, so the
// GitHub-posted review text can never drift from the CLI's renderers.
// Edit the sources, run `npm run build:parity`, commit both artifacts.

export {
  formatUsd,
  manifestToRunView,
  maskSecrets,
  PROOF_LEVELS,
  proofMeter,
  SEVERITIES,
  SEVERITY_GLYPH,
  SEVERITY_LABEL,
  STATUS_GLYPH,
  VERDICT_LABEL,
  VERDICT_STATUS,
  verdictGlyph,
} from '../src/report/viewmodel.js'

export { LANE_IDS } from '../src/report/manifest.js'

export {
  REVIEW_OUTCOMES,
  REVIEW_DID_NOT_RUN_CAUSES,
  SKIPPED_BY_DESIGN_REASONS,
  REVIEW_HEALTH_CONTEXT,
  REVIEW_FINDINGS_CONTEXT,
  REVIEW_HEALTH_DESCRIPTION_MAX,
  REVIEW_CAUSE_COPY,
  causeFromErrorCode,
  classifyReviewHealth,
  completedOutcomeOf,
  normalizeReviewOutcomeRecord,
} from '../src/report/health.js'

export {
  alertTypeForStatus,
  bestFindingProof,
  cell,
  code,
  conclusionFromReport,
  laneList,
  findingsOf,
  laneProof,
  manifestDuration,
  manifestRow,
  plural,
  reproducedCount,
  sanitizeCommentText,
  SENTINEL,
  verdictAlert,
  verdictLead,
} from '../src/report/comment.js'

export {
  extractSuggestion,
  INLINE_SENTINEL,
  inlineDedupKey,
  isArgusInlineBody,
  normalizeFindingMessage,
  parseInlineBody,
  shortHash,
} from '../src/review/inline.js'
