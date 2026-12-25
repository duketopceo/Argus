export type PromptFn = (question: string, opts?: {
    signal?: AbortSignal;
}) => Promise<string>;
export type BrowserOpenFn = (url: string) => Promise<boolean>;
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export declare function promptOnStreams(input: NodeJS.ReadableStream, output: NodeJS.WritableStream, question: string, opts?: {
    signal?: AbortSignal;
}): Promise<string>;
export declare function defaultPrompt(question: string, opts?: {
    signal?: AbortSignal;
}): Promise<string>;
export declare function confirmPrompt(prompt: PromptFn, question: string, opts?: {
    signal?: AbortSignal;
}): Promise<boolean>;
export declare function browserOpenCommand(url: string, platform?: NodeJS.Platform): {
    command: string;
    args: string[];
};
export declare function defaultOpenBrowser(url: string): Promise<boolean>;
export declare const defaultFetch: FetchLike;
