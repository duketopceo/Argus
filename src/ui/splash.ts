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

/** Draws one frame; the pieces of the WebAssembly module the player needs. */
export interface SplashEye {
  frame(cols: number, rows: number, view: EyeView): string
  /** A cell in eye units: half-widths from the middle of the eye. */
  aim(cols: number, rows: number, col: number, row: number): Point
}

export interface Point {
  x: number
  y: number
}

export interface EyeView {
  /** Seconds since the splash began. */
  t: number
  light: Point
  /** The share of the small eyes that are awake, 0 to 1. */
  awake: number
  click: Point
  /** Seconds since the latest click; NO_CLICK or more means none. */
  clickAge: number
}

export const NO_CLICK = 100

const MIN_COLS = 60
const MIN_ROWS = 20
const FRAME_MS = 1000 / 30
/** Timeline, in seconds. */
const SHORTEST = 4.5
const AFTER_CHECKS = 3
const AFTER_MOUSE = 2
const LONGEST_MOUSE = 20
const IDLE_AFTER = 4
const WAKE_PER_SECOND = 0.45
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
const HINT = 'press any key to continue'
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

/**
 * Whether this terminal can show the splash and the user has not declined it.
 * The caller has already ruled out CI, `--json` and disabled colour.
 */
export function splashAllowed(env: NodeJS.ProcessEnv, terminal: SplashTerminal): boolean {
  if (isSet(env.ARGUS_NO_SPLASH) || isSet(env.ARGUS_NO_SPINNER)) return false
  const { stdout } = terminal
  if (stdout.isTTY !== true || terminal.stdin.isTTY !== true) return false
  if (!((stdout.columns ?? 0) >= MIN_COLS && (stdout.rows ?? 0) >= MIN_ROWS)) return false
  // The eye has no 16-colour form, so weaker terminals keep the plain checklist.
  if (stdout.getColorDepth(env) >= 24) return true
  // SSH passes TERM on but usually drops COLORTERM. An explicit colour choice still wins.
  return !isSet(env.NODE_DISABLE_COLORS) && env.FORCE_COLOR === undefined && TRUE_COLOUR_TERM.test(env.TERM ?? '')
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

/** Instantiate the embedded module. Loaded on demand: no other command needs it. */
export async function loadEye(): Promise<SplashEye> {
  const { SPLASH_WASM_BASE64 } = await import('./splash-wasm.generated.js')
  const { instance } = await WebAssembly.instantiate(Buffer.from(SPLASH_WASM_BASE64, 'base64'), {})
  const wasm = instance.exports as {
    memory: { buffer: ArrayBuffer }
    __wasm_call_ctors?: () => void
    blood_alloc: (bytes: number, align: number) => number
    eyeball_frame: (
      out: number, capacity: number, cols: number, rows: number, mono: number, t: number,
      lightX: number, lightY: number, awake: number, clickX: number, clickY: number, clickAge: number,
    ) => number
    eyeball_aim_x: (cols: number, rows: number, col: number) => number
    eyeball_aim_y: (cols: number, rows: number, row: number) => number
  }
  wasm.__wasm_call_ctors?.()
  let capacity = 0
  let out = 0
  return {
    frame(cols, rows, { t, light, awake, click, clickAge }) {
      // A cell is at most two 19-byte colour codes and one character.
      const needed = cols * rows * 40 + rows * 2 + 64
      if (needed > capacity) {
        out = wasm.blood_alloc(needed, 16) >>> 0
        capacity = needed
      }
      const length =
        wasm.eyeball_frame(
          out, capacity, cols, rows, 0, t, light.x, light.y, awake, click.x, click.y, clickAge,
        ) >>> 0
      if (length === 0) throw new Error(`splash: no frame for ${cols}x${rows}`)
      // Take the view after the call: growing the memory detaches older ones.
      return Buffer.from(wasm.memory.buffer, out, length).toString('latin1')
    },
    aim: (cols, rows, col, row) => ({
      x: wasm.eyeball_aim_x(cols, rows, col),
      y: wasm.eyeball_aim_y(cols, rows, row),
    }),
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

/** Colour steps this small, out of 255, are not worth sending. The eye draws in steps of 4. */
const SAME_COLOUR = 4

const sameColour = (a: number, b: number): boolean =>
  a === b ||
  (a >= 0 && b >= 0 &&
    Math.abs((a >> 16) - (b >> 16)) <= SAME_COLOUR &&
    Math.abs(((a >> 8) & 255) - ((b >> 8) & 255)) <= SAME_COLOUR &&
    Math.abs((a & 255) - (b & 255)) <= SAME_COLOUR)

const colour = (layer: 38 | 48, rgb: number): string =>
  `\x1b[${layer};2;${rgb >> 16};${(rgb >> 8) & 255};${rgb & 255}m`

/**
 * Turns whole frames into the cells that differ from what the screen shows.
 * Most of the picture is still, so this is a fraction of the bytes, which is
 * what keeps the eye smooth over SSH. It compares with the screen and not the
 * last frame, so skipped colour steps cannot add up.
 */
export function createPainter(): { reset(): void; paint(frame: string): string } {
  type Cell = { char: string; ink: number; paper: number }
  let shown: Cell[][] = []
  return {
    reset: () => {
      shown = []
    },
    paint(frame) {
      let out = ''
      // The colours of the cell being read, and those the terminal is using.
      let ink = -1
      let paper = -1
      let usedInk = -1
      let usedPaper = -1
      frame.split('\n').forEach((line, row) => {
        const cells = (shown[row] ??= [])
        let col = 0
        let cursor = -1
        // eslint-disable-next-line no-control-regex
        for (const part of line.matchAll(/\x1b\[(?:0|([34])8;2;(\d+);(\d+);(\d+))m|([^\x1b]+)/g)) {
          const text = part[5]
          if (text === undefined) {
            const rgb = (Number(part[2]) << 16) | (Number(part[3]) << 8) | Number(part[4])
            if (part[1] === '3') ink = rgb
            else if (part[1] === '4') paper = rgb
            else ink = paper = -1
            continue
          }
          for (const char of text) {
            const was = cells[col]
            const blank = char === ' '
            if (was?.char !== char || !sameColour(was.paper, paper) || !(blank || sameColour(was.ink, ink))) {
              if (cursor !== col) out += `\x1b[${row + 1};${col + 1}H`
              if ((paper < 0 && usedPaper >= 0) || (!blank && ink < 0 && usedInk >= 0)) {
                out += '\x1b[0m'
                usedInk = usedPaper = -1
              }
              if (paper !== usedPaper) out += colour(48, (usedPaper = paper))
              if (!blank && ink !== usedInk) out += colour(38, (usedInk = ink))
              out += char
              cells[col] = { char, ink, paper }
              cursor = col + 1
            }
            col += 1
          }
        }
      })
      return out === '' ? '' : `${out}\x1b[0m`
    },
  }
}

/** Where the light sweeps while the mouse is still, like a slow lighthouse. */
function sweep(t: number): Point {
  const angle = -Math.PI / 2 + 1.25 * Math.sin(t * 0.38)
  return { x: 1.5 * Math.cos(angle), y: 1.3 * Math.sin(angle) }
}

export interface SplashOptions {
  terminal: SplashTerminal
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

  let cols = 0
  let rows = 0
  let target: Point = { x: 0, y: -1 }
  let mouseAt = -Infinity
  let click: Point = { x: 0, y: 0 }
  let clickAt = -Infinity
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
      else if (cols > 0) {
        target = eye.aim(cols, rows, event.col, event.row)
        mouseAt = seconds()
        if (event.press) {
          click = target
          clickAt = mouseAt
        }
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
      let light = { x: 0, y: -1 }
      let speed = { x: 0, y: 0 }
      let awake = 0
      let before = 0
      const painter = createPainter()
      /** The screen still has to be cleared for its size. */
      let stale = true
      while (ending === undefined) {
        const tick = now()
        const t = seconds()
        const dt = Math.min(t - before, 0.05)
        before = t
        if (pending !== '' && tick - pendingSince > ESC_MS) break
        const mouseEnd = Math.min(mouseAt + AFTER_MOUSE, LONGEST_MOUSE)
        if (t >= Math.max(SHORTEST, settledAt + AFTER_CHECKS, mouseEnd)) break

        if (stdout.columns !== cols || stdout.rows - 1 !== rows) {
          cols = stdout.columns
          rows = stdout.rows - 1
          painter.reset()
          stale = true
        }
        const aim = t - mouseAt < IDLE_AFTER ? target : sweep(t)
        // A damped spring carries the light, so it glides instead of jumping.
        speed = {
          x: speed.x + ((aim.x - light.x) * 70 - speed.x * 14) * dt,
          y: speed.y + ((aim.y - light.y) * 70 - speed.y * 14) * dt,
        }
        light = { x: light.x + speed.x * dt, y: light.y + speed.y * dt }
        awake = Math.min(awake + dt * WAKE_PER_SECOND, share ?? 0)
        // A slow link drops frames instead of falling behind.
        if (!stdout.writableNeedDrain) {
          const frame = eye.frame(cols, rows, {
            t, light, awake, click, clickAge: Math.min(t - clickAt, NO_CLICK),
          })
          let backdrop = ''
          if (stale) {
            const indent = Math.max(0, Math.floor((cols - HINT.length) / 2))
            backdrop = `\x1b[2J\x1b[${rows + 1};${indent + 1}H\x1b[2m${HINT}\x1b[0m`
            stale = false
          }
          const changes = backdrop + painter.paint(frame)
          if (changes !== '') stdout.write(`\x1b[?2026h${changes}\x1b[?2026l`)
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
