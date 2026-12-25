import type { CliReviewConfig } from '../config.js';
import type { VisionClient } from '../engine/loop.js';
import type { CallCost } from './cost.js';
import type { Message } from './openrouter.js';
/** Parse a command string without a shell; shell operators are rejected. */
export declare function parseCliReviewCommand(raw: string): string[];
export declare function cliReviewCommand(config: Pick<CliReviewConfig, 'preset' | 'command'>): string[];
/** Minimal child environment: no GitHub, OpenRouter, or unrelated host secrets. */
export declare function sanitizeCliReviewEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
export interface CliReviewClientOptions {
    preset: CliReviewConfig['preset'];
    command?: string | undefined;
    timeoutMs: number;
    maxOutputBytes: number;
    env?: NodeJS.ProcessEnv;
}
export declare class CliReviewClient implements VisionClient {
    private readonly argv;
    private readonly timeoutMs;
    private readonly maxOutputBytes;
    private readonly env;
    constructor(options: CliReviewClientOptions);
    complete(opts: {
        model: string;
        messages: Message[];
        schema?: {
            name: string;
            schema: Record<string, unknown>;
        };
        kind?: CallCost['kind'];
    }): Promise<{
        id: string;
        content: string;
        cost: CallCost;
        model: string;
    }>;
    private run;
}
