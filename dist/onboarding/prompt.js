import { createInterface } from 'node:readline/promises';
import { spawn } from 'node:child_process';
import { stdin, stdout } from 'node:process';
export async function defaultPrompt(question, opts) {
    if (opts?.signal?.aborted)
        throw new DOMException('Aborted', 'AbortError');
    const rl = createInterface({ input: stdin, output: stdout });
    const onAbort = () => {
        rl.close();
        rejectAbort(new DOMException('Aborted', 'AbortError'));
    };
    let rejectAbort = () => undefined;
    const aborted = new Promise((_, reject) => {
        rejectAbort = reject;
    });
    opts?.signal?.addEventListener('abort', onAbort, { once: true });
    try {
        return await Promise.race([rl.question(question), aborted]);
    }
    finally {
        opts?.signal?.removeEventListener('abort', onAbort);
        rl.close();
    }
}
export async function confirmPrompt(prompt, question, opts) {
    const answer = await prompt(`${question} [y/N] `, opts);
    const normalized = answer.trim().toLowerCase();
    return normalized === 'y' || normalized === 'yes';
}
export function browserOpenCommand(url, platform = process.platform) {
    if (platform === 'darwin')
        return { command: 'open', args: [url] };
    if (platform === 'win32') {
        return { command: 'rundll32', args: ['url.dll,FileProtocolHandler', url] };
    }
    return { command: 'xdg-open', args: [url] };
}
export async function defaultOpenBrowser(url) {
    const { command, args } = browserOpenCommand(url);
    return await new Promise((resolve) => {
        let settled = false;
        const finish = (ok) => {
            if (settled)
                return;
            settled = true;
            resolve(ok);
        };
        let child;
        try {
            child = spawn(command, args, { stdio: 'ignore', detached: true });
        }
        catch {
            finish(false);
            return;
        }
        child.once('error', () => finish(false));
        child.once('spawn', () => {
            child.unref();
            finish(true);
        });
    });
}
export const defaultFetch = (input, init) => fetch(input, init);
