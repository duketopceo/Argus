import { type ReviewProfile } from './packs.js';
export declare const REVIEW_POLICY_FILE = "REVIEW.md";
export declare const REVIEW_PROTOCOL_SCHEMA_VERSION: 1;
export declare const MAX_POLICY_BYTES: number;
export interface ReviewInstruction {
    glob: string;
    rule: string;
}
/** Declarative policy fields declared by a committed REVIEW.md. */
export interface ReviewPolicy {
    profiles?: ReviewProfile[];
    langPacks?: boolean;
    instructions?: ReviewInstruction[];
    rubric?: string;
}
/** Effective prompt policy after config, base policy, and operator overrides. */
export interface ReviewProtocol {
    schemaVersion: typeof REVIEW_PROTOCOL_SCHEMA_VERSION;
    profiles: ReviewProfile[];
    langPacks: boolean;
    instructions: ReviewInstruction[];
    rubric: string | null;
}
export type BasePolicyStatus = 'loaded' | 'absent' | 'unavailable';
/** Audit stamp recorded with a review and surfaced in manifest diagnostics. */
export interface ReviewProtocolStamp {
    schemaVersion: typeof REVIEW_PROTOCOL_SCHEMA_VERSION;
    sha256: string;
    baseStatus: BasePolicyStatus;
    baseFile?: typeof REVIEW_POLICY_FILE;
    baseSha?: string;
}
export interface ReviewPolicySource {
    status: BasePolicyStatus;
    policy: ReviewPolicy;
    baseSha?: string;
    detail?: string;
}
interface ReviewConfigFields {
    profiles: readonly ReviewProfile[];
    langPacks: boolean;
    instructions: readonly ReviewInstruction[];
}
/**
 * Parse the constrained, declarative REVIEW.md format. Unknown sections,
 * malformed metadata, bad profile names, and malformed bullets throw: a
 * silent typo must not deaden the owner's review policy.
 */
export declare function parseReviewPolicy(text: string): ReviewPolicy;
/** Resolve the policy actually sent to the review model. */
export declare function resolveEffectiveProtocol(config: ReviewConfigFields, base: ReviewPolicy, env: Record<string, string | undefined>, warn?: (line: string) => void): ReviewProtocol;
/** Stable SHA-256 over the normalized effective prompt policy. */
export declare function hashProtocol(protocol: ReviewProtocol): string;
export declare function stampReviewProtocol(protocol: ReviewProtocol, source: Pick<ReviewPolicySource, 'status' | 'baseSha'>): ReviewProtocolStamp;
export declare function canonicalProtocolJson(protocol: ReviewProtocol): string;
export {};
