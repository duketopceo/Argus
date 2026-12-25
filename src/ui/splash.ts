/**
 * The `init` splash: a full-screen eye that plays while the environment is
 * checked (DESIGN.md 6.5, the one TUI motion exception). The WebAssembly
 * module only turns numbers into a frame of text. This file owns the
 * terminal: when to play, what ends it, and putting everything back.
 */

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

/** The parts of a terminal the splash uses. `process` satisfies it. */
export interface SplashTerminal {
  stdin: Pick<NodeJS.ReadStream, 'isTTY' | 'isRaw' | 'setRawMode' | 'on' | 'off' | 'resume' | 'pause'>
  stdout: Pick<
    NodeJS.WriteStream,
    'isTTY' | 'columns' | 'rows' | 'getColorDepth' | 'write' | 'writableNeedDrain'
  >
}

/** Draws the splash. All of the picture, its motion and its colours are in Blood. */
export interface SplashEye {
  /** What to write to a terminal of this size to bring it up to date. */
  frame(cols: number, rows: number, view: EyeView): string
}

/** A cell the mouse was over or clicked, and how many seconds ago. */
export interface MouseSpot {
  col: number
  row: number
  age: number
}

export interface EyeView {
  /** Seconds since the splash began. */
  t: number
  colours: number
  /** The share of checks that passed, 0 to 1. The small eyes wake towards it. */
  share: number
  mouse: MouseSpot
  click: MouseSpot
}

/** An age that means it never happened. */
export const NEVER = 100

const MIN_COLS = 60
const MIN_ROWS = 20
const FRAME_MS = 1000 / 30
/** Timeline, in seconds. */
const SHORTEST = 4.5
const AFTER_CHECKS = 3
const AFTER_MOUSE = 2
const LONGEST_MOUSE = 20
/** How long an unfinished escape sequence waits before it counts as the Esc key. */
const ESC_MS = 50
/** How long to wait for the terminal to say it has seen the end of the mouse reports. */
const DRAIN_MS = 500

const ENTER = '\x1b[?1049h\x1b[?25l\x1b[?1003h\x1b[?1006h\x1b[2J'
const MOUSE_OFF = '\x1b[?1006l\x1b[?1003l'
/** Asks for the cursor position. The reply follows any mouse report already on its way. */
const ASK = '\x1b[6n'
// eslint-disable-next-line no-control-regex
const REPLY = /\x1b\[\d+;\d+R/
const LEAVE = `\x1b[?2026l\x1b[0m${MOUSE_OFF}\x1b[?25h\x1b[?1049l`
/** Keys the terminal turns into signals, until raw mode hands them over as bytes. */
const SIGNAL_KEYS: Record<string, NodeJS.Signals> = {
  '\x03': 'SIGINT',
  '\x1a': 'SIGTSTP',
  '\x1c': 'SIGQUIT',
}
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT', 'SIGTSTP'] as const

/** Terminals that always have 24-bit colour, by their own TERM. */
const TRUE_COLOUR_TERM = /^(foot|xterm-ghostty|xterm-kitty|alacritty|wezterm)(-direct)?$/

const isSet = (v: string | undefined): boolean => v !== undefined && v !== '' && v !== '0' && v !== 'false'

const FULL_COLOUR = 2 ** 24

/**
 * How many colours to draw the splash in, or 0 if this terminal cannot show it
 * or the user has declined it. The caller has already ruled out CI, `--json`
 * and disabled colour.
 */
export function splashColours(env: NodeJS.ProcessEnv, terminal: SplashTerminal): number {
  if (isSet(env.ARGUS_NO_SPLASH) || isSet(env.ARGUS_NO_SPINNER)) return 0
  const { stdout } = terminal
  if (stdout.isTTY !== true || terminal.stdin.isTTY !== true) return 0
  if (!((stdout.columns ?? 0) >= MIN_COLS && (stdout.rows ?? 0) >= MIN_ROWS)) return 0
  const depth = stdout.getColorDepth(env)
  if (depth >= 24) return FULL_COLOUR
  // SSH passes TERM on but usually drops COLORTERM. An explicit colour choice still wins.
  const chosen = isSet(env.NODE_DISABLE_COLORS) || env.FORCE_COLOR !== undefined
  if (!chosen && TRUE_COLOUR_TERM.test(env.TERM ?? '')) return FULL_COLOUR
  // The eye has no 16-colour form, so weaker terminals keep the plain checklist.
  return depth >= 8 ? 256 : 0
}

/**
 * Whether this process may change the terminal's settings. A background job
 * (`argus-reviewer init &`, `timeout 60 ...`) would be stopped for trying.
 */
export async function inForeground(): Promise<boolean> {
  if (process.platform === 'win32') return true
  try {
    const { stdout } = await promisify(execFile)(
      'ps', ['-o', 'pgid=,tpgid=', '-p', String(process.pid)], { timeout: 1000 },
    )
    const [group, foreground] = stdout.trim().split(/\s+/)
    return group !== undefined && group === foreground
  } catch {
    return false
  }
}

// The build has no DOM library, which is where TypeScript keeps these types.
declare const WebAssembly: {
  instantiate(bytes: Uint8Array, imports: object): Promise<{ instance: { exports: unknown } }>
}

/** Sizes of `Cell` and `Stage` in assets/splash. */
const CELL_BYTES = 7
const STAGE_BYTES = 56

/** Instantiate the embedded module. Loaded on demand: no other command needs it. */
export async function loadEye(): Promise<SplashEye> {
  const { SPLASH_WASM_BASE64 } = await import('./splash-wasm.generated.js')
  const { instance } = await WebAssembly.instantiate(Buffer.from(SPLASH_WASM_BASE64, 'base64'), {})
  const wasm = instance.exports as {
    memory: { buffer: ArrayBuffer }
    __wasm_call_ctors?: () => void
    blood_alloc: (bytes: number, align: number) => number
    eyeball_frame: (
      out: number, outBytes: number, screen: number, screenCells: number, stage: number,
      cols: number, rows: number, colours: number, t: number, share: number,
      mouseCol: number, mouseRow: number, mouseAge: number,
      clickCol: number, clickRow: number, clickAge: number,
    ) => number
  }
  wasm.__wasm_call_ctors?.()
  // Blood's memory of the splash (`Stage` in frame.blood). Zeros mean a new one.
  const stage = wasm.blood_alloc(STAGE_BYTES, 16) >>> 0
  new Uint8Array(wasm.memory.buffer, stage, STAGE_BYTES).fill(0)
  let cells = 0
  let capacity = 0
  let screen = 0
  let out = 0
  return {
    frame(cols, rows, { t, colours, share, mouse, click }) {
      if (cols * rows > cells) {
        cells = cols * rows
        // A cell is at most a move, two colour codes and one character.
        capacity = cells * 52 + 256
        screen = wasm.blood_alloc(cells * CELL_BYTES, 16) >>> 0
        out = wasm.blood_alloc(capacity, 16) >>> 0
      }
      const length =
        wasm.eyeball_frame(
          out, capacity, screen, cells, stage, cols, rows, colours, t, share,
          mouse.col, mouse.row, mouse.age, click.col, click.row, click.age,
        ) >>> 0
      if (length === 0) throw new Error(`splash: no frame for ${cols}x${rows}`)
      // Take the view after the call: growing the memory detaches older ones.
      return Buffer.from(wasm.memory.buffer, out, length).toString('latin1')
    },
  }
}

export type SplashInput =
  | { kind: 'key' }
  | { kind: 'signal'; signal: NodeJS.Signals }
  | { kind: 'mouse'; col: number; row: number; press: boolean }

/**
 * Split raw terminal input into events. `rest` is an unfinished escape
 * sequence: a mouse report cut between two reads, or the Esc key itself.
 */
export function parseInput(data: string): { events: SplashInput[]; rest: string } {
  const events: SplashInput[] = []
  let at = 0
  while (at < data.length) {
    const tail = data.slice(at)
    // eslint-disable-next-line no-control-regex
    const mouse = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/.exec(tail)
    if (mouse !== null) {
      const button = Number(mouse[1])
      events.push({
        kind: 'mouse',
        col: Number(mouse[2]) - 1,
        row: Number(mouse[3]) - 1,
        // 32 marks movement and 64 the wheel; neither is a click.
        press: mouse[4] === 'M' && button < 32,
      })
      at += mouse[0].length
      continue
    }
    // eslint-disable-next-line no-control-regex
    if (/^\x1b(\[(<[\d;]*)?)?$/.test(tail)) return { events, rest: tail }
    const signal = SIGNAL_KEYS[tail.charAt(0)]
    events.push(signal === undefined ? { kind: 'key' } : { kind: 'signal', signal })
    at += 1
  }
  return { events, rest: '' }
}

export interface SplashOptions {
  terminal: SplashTerminal
  /** From `splashColours`. */
  colours: number
  /** Resolves with the share of checks that passed, 0 to 1. */
  checks: Promise<number>
  load?: () => Promise<SplashEye>
  /** Milliseconds from any fixed point. */
  now?: () => number
}

/**
 * Play until a key, the end of the timeline or a signal. Never throws: a
 * splash that fails ends early, and the command carries on without it.
 */
export async function playSplash(opts: SplashOptions): Promise<'done' | 'interrupted'> {
  const { stdin, stdout } = opts.terminal
  const now = opts.now ?? (() => performance.now())

  let share: number | undefined
  let settledAt = Infinity
  let start = now()
  const seconds = (): number => (now() - start) / 1000
  const settle = (passed: number): void => {
    share = passed
    settledAt = seconds()
  }
  // A failed check is the caller's to report; here it only ends the wait.
  opts.checks.then(settle, () => settle(0))

  let eye: SplashEye
  try {
    eye = await (opts.load ?? loadEye)()
  } catch {
    return 'done'
  }

  // What ended the splash. A signal from outside outranks one that was typed,
  // which outranks a key.
  let ending: { rank: 0 } | { rank: 1 | 2; signal: NodeJS.Signals } | undefined
  let wakeUp: (() => void) | undefined
  const end = (why: NonNullable<typeof ending>): void => {
    const first = ending === undefined
    if (ending === undefined || why.rank > ending.rank) ending = why
    // Typing must not cut the drain short; a signal from outside must.
    if (first || why.rank === 2) wakeUp?.()
  }
  const onSignal = (signal: NodeJS.Signals): void => end({ rank: 2, signal })
  const pause = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, ms)
      wakeUp = () => {
        clearTimeout(timer)
        resolve()
      }
    })

  let mouse = { col: 0, row: 0, at: -Infinity }
  let click = mouse
  const spot = ({ col, row, at }: typeof mouse, t: number): MouseSpot => ({ col, row, age: Math.min(t - at, NEVER) })
  let pending = ''
  let pendingSince = 0
  let draining = false
  const onData = (chunk: Buffer | string): void => {
    const data = pending + chunk.toString('latin1')
    const { events, rest } = parseInput(data)
    pending = rest
    pendingSince = now()
    for (const event of events) {
      if (event.kind === 'signal') end({ rank: 1, signal: event.signal })
      else if (event.kind === 'key') end({ rank: 0 })
      else {
        mouse = { col: event.col, row: event.row, at: seconds() }
        if (event.press) click = mouse
      }
    }
    if (draining && REPLY.test(data)) wakeUp?.()
  }

  const wasRaw = stdin.isRaw === true
  let restored = false
  const restore = (): void => {
    if (restored) return
    restored = true
    process.off('exit', restore)
    for (const signal of SIGNALS) process.off(signal, onSignal)
    stdin.off('data', onData)
    // Each step runs even if another fails, as when the terminal has gone.
    for (const step of [() => stdin.setRawMode(wasRaw), () => stdin.pause(), () => stdout.write(LEAVE)]) {
      try {
        step()
      } catch {
        // Nothing is left to restore on a terminal that refuses the call.
      }
    }
  }

  try {
    // Listen before touching the terminal, so no exit can miss the restore.
    process.on('exit', restore)
    for (const signal of SIGNALS) process.on(signal, onSignal)
    stdin.setRawMode(true)
    stdin.on('data', onData)
    stdin.resume()
    stdout.write(ENTER)

    try {
      start = now()
      if (share !== undefined) settledAt = 0
      while (ending === undefined) {
        const tick = now()
        const t = seconds()
        if (pending !== '' && tick - pendingSince > ESC_MS) break
        const mouseEnd = Math.min(mouse.at + AFTER_MOUSE, LONGEST_MOUSE)
        if (t >= Math.max(SHORTEST, settledAt + AFTER_CHECKS, mouseEnd)) break

        // A slow link drops frames instead of falling behind.
        if (!stdout.writableNeedDrain) {
          stdout.write(
            eye.frame(stdout.columns, stdout.rows, {
              t, colours: opts.colours, share: share ?? 0, mouse: spot(mouse, t), click: spot(click, t),
            }),
          )
        }
        await pause(Math.max(1, FRAME_MS - (now() - tick)))
      }
    } catch {
      // A frame that cannot be drawn ends the splash like a key does.
    }
    if (ending?.rank !== 2) {
      // Swallow mouse reports still in flight, or they would land on the prompt.
      pending = ''
      draining = true
      stdout.write(MOUSE_OFF + ASK)
      await pause(DRAIN_MS)
    }
  } catch {
    // The terminal refused a call. Restore what it allows and carry on.
  } finally {
    restore()
  }

  if (ending === undefined || ending.rank === 0) return 'done'
  try {
    // A typed signal goes to the whole process group, as the terminal sends it.
    process.kill(ending.rank === 1 ? 0 : process.pid, ending.signal)
  } catch {
    // Windows cannot raise every signal; the caller still stops.
  }
  // After Ctrl+Z the process stops above, and carries on here when resumed.
  return ending.signal === 'SIGTSTP' ? 'done' : 'interrupted'
}
