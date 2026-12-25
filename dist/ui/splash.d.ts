/**
 * The `init` splash: a full-screen eye that plays while the environment is
 * checked (DESIGN.md 6.5, the one TUI motion exception). The WebAssembly
 * module only turns numbers into a frame of text. This file owns the
 * terminal: when to play, what ends it, and putting everything back.
 */
/** The parts of a terminal the splash uses. `process` satisfies it. */
export interface SplashTerminal {
    stdin: Pick<NodeJS.ReadStream, 'isTTY' | 'isRaw' | 'setRawMode' | 'on' | 'off' | 'resume' | 'pause'>;
    stdout: Pick<NodeJS.WriteStream, 'isTTY' | 'columns' | 'rows' | 'getColorDepth' | 'write' | 'writableNeedDrain'>;
}
/** Draws the splash. All of the picture, its motion and its colours are in Blood. */
export interface SplashEye {
    /** What to write to a terminal of this size to bring it up to date. */
    frame(cols: number, rows: number, view: EyeView): string;
}
/** A cell the mouse was over or clicked, and how many seconds ago. */
export interface MouseSpot {
    col: number;
    row: number;
    age: number;
}
export interface EyeView {
    /** Seconds since the splash began. */
    t: number;
    colours: number;
    /** The share of checks that passed, 0 to 1. The small eyes wake towards it. */
    share: number;
    mouse: MouseSpot;
    click: MouseSpot;
}
/** An age that means it never happened. */
export declare const NEVER = 100;
/**
 * How many colours to draw the splash in, or 0 if this terminal cannot show it
 * or the user has declined it. The caller has already ruled out CI, `--json`
 * and disabled colour.
 */
export declare function splashColours(env: NodeJS.ProcessEnv, terminal: SplashTerminal): number;
/**
 * Whether this process may change the terminal's settings. A background job
 * (`argus-reviewer init &`, `timeout 60 ...`) would be stopped for trying.
 */
export declare function inForeground(): Promise<boolean>;
/** Instantiate the embedded module. Loaded on demand: no other command needs it. */
export declare function loadEye(): Promise<SplashEye>;
export type SplashInput = {
    kind: 'key';
} | {
    kind: 'signal';
    signal: NodeJS.Signals;
} | {
    kind: 'mouse';
    col: number;
    row: number;
    press: boolean;
};
/**
 * Split raw terminal input into events. `rest` is an unfinished escape
 * sequence: a mouse report cut between two reads, or the Esc key itself.
 */
export declare function parseInput(data: string): {
    events: SplashInput[];
    rest: string;
};
export interface SplashOptions {
    terminal: SplashTerminal;
    /** From `splashColours`. */
    colours: number;
    /** Resolves with the share of checks that passed, 0 to 1. */
    checks: Promise<number>;
    load?: () => Promise<SplashEye>;
    /** Milliseconds from any fixed point. */
    now?: () => number;
}
/**
 * Play until a key, the end of the timeline or a signal. Never throws: a
 * splash that fails ends early, and the command carries on without it.
 */
export declare function playSplash(opts: SplashOptions): Promise<'done' | 'interrupted'>;
