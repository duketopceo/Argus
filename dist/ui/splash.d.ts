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
/** Draws one frame; the pieces of the WebAssembly module the player needs. */
export interface SplashEye {
    frame(cols: number, rows: number, view: EyeView): string;
    /** A cell in eye units: half-widths from the middle of the eye. */
    aim(cols: number, rows: number, col: number, row: number): Point;
}
export interface Point {
    x: number;
    y: number;
}
export interface EyeView {
    /** Seconds since the splash began. */
    t: number;
    light: Point;
    /** The share of the small eyes that are awake, 0 to 1. */
    awake: number;
    click: Point;
    /** Seconds since the latest click; NO_CLICK or more means none. */
    clickAge: number;
}
export declare const NO_CLICK = 100;
/**
 * Whether this terminal can show the splash and the user has not declined it.
 * The caller has already ruled out CI, `--json` and disabled colour.
 */
export declare function splashAllowed(env: NodeJS.ProcessEnv, terminal: SplashTerminal): boolean;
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
/**
 * Turns whole frames into the cells that differ from what the screen shows.
 * Most of the picture is still, so this is a fraction of the bytes, which is
 * what keeps the eye smooth over SSH. It compares with the screen and not the
 * last frame, so skipped colour steps cannot add up.
 */
export declare function createPainter(): {
    reset(): void;
    paint(frame: string): string;
};
export interface SplashOptions {
    terminal: SplashTerminal;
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
