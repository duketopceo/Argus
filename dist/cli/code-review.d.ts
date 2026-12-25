import { type PreloadedLocalReview } from './review-shared.js';
import { type Ctx, type CliDeps } from './shared.js';
export interface CodeReviewInternalOptions {
    apiKey?: string;
    preloadedLocalReview?: PreloadedLocalReview;
}
export declare function cmdCodeReview(args: string[], ctx: Ctx, deps: CliDeps, internal?: CodeReviewInternalOptions): Promise<number>;
