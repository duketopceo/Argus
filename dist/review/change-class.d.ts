export type ReviewChangeClass = 'full' | 'docs' | 'deps';
/**
 * Classify a PR's changed paths for light routing. Security-sensitive policy,
 * agent instruction, workflow, and config paths always stay full review, as
 * do mixed docs+dependency changes.
 */
export declare function classifyReviewChangeClass(files: readonly {
    filename: string;
}[]): ReviewChangeClass;
