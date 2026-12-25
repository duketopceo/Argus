import type { ExecFn } from '../detect.js';
/** Copy an environment without the OpenRouter key, for onboarding subprocesses. */
export declare function stripOpenRouterKey(input: Record<string, string | undefined>): Record<string, string>;
/** Wrap an ExecFn so every child gets a base environment without OPENROUTER_API_KEY. */
export declare function scrubbedExec(baseExec: ExecFn): ExecFn;
