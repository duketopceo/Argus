import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, readdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { main, type CliDeps } from '../../src/cli.js'
import { SPLASH_SOURCE_SHA256 } from '../../src/ui/splash-wasm.generated.js'
import {
  createPainter, loadEye, NO_CLICK, parseInput, playSplash, splashAllowed,
  type EyeView, type SplashEye, type SplashOptions, type SplashTerminal,
} from '../../src/ui/splash.js'

const ESC = '\x1b'
const LEFT_ALT_SCREEN = `${ESC}[?1049l`
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT', 'SIGTSTP'] as const

/** A terminal that records what was written and lets a test type. */
function fakeTerminal(over: { cols?: number; rows?: number; depth?: number; stdinTTY?: boolean; stdoutTTY?: boolean; answers?: boolean } = {}) {
  const input = new EventEmitter()
  const written: string[] = []
  const raw: boolean[] = []
  let paused = true
  const stdin = Object.assign(input, {
    isTTY: over.stdinTTY ?? true,
    isRaw: false,
    setRawMode(on: boolean) {
      raw.push(on)
      this.isRaw = on
      return this
    },
    resume() {
      paused = false
      return this
    },
    pause() {
      paused = true
      return this
    },
  })
  const stdout = {
    isTTY: over.stdoutTTY ?? true,
    columns: over.cols ?? 80,
    rows: over.rows ?? 24,
    writableNeedDrain: false,
    getColorDepth: () => over.depth ?? 24,
    write(text: string) {
      written.push(text)
      // A real terminal answers a cursor query after the reports already sent.
      if (over.answers !== false && text.includes(`${ESC}[6n`)) {
        setTimeout(() => {
          input.emit('data', Buffer.from(`${ESC}[<35;9;9M`))
          input.emit('data', Buffer.from(`${ESC}[1;1R`))
        }, 5)
      }
      return true
    },
  }
  return {
    terminal: { stdin, stdout } as unknown as SplashTerminal,
    type: (text: string) => input.emit('data', Buffer.from(text, 'latin1')),
    text: () => written.join(''),
    stdin,
    stdout,
    raw,
    isPaused: () => paused,
    listeners: () => input.listenerCount('data'),
  }
}

/** Stop `process.kill` from ending the test worker, and record its calls. */
const stubKill = () => vi.spyOn(process, 'kill').mockReturnValue(true)
afterEach(() => vi.restoreAllMocks())

/** An eye that records each view and draws nothing much. */
function fakeEye(onFrame: (view: EyeView, n: number) => void = () => undefined): SplashEye {
  let n = 0
  return {
    frame: (_cols, _rows, view) => {
      onFrame(view, ++n)
      return 'eye'
    },
    aim: (_cols, _rows, col, row) => ({ x: col, y: row }),
  }
}

const signalCount = (): number => SIGNALS.reduce((n, s) => n + process.listenerCount(s), process.listenerCount('exit'))

/** A clock that runs `speed` times faster than real time. */
const fastClock = (speed: number) => {
  const from = performance.now()
  return () => (performance.now() - from) * speed
}

/** Play against a fake terminal and assert that everything was put back, once. */
async function play(term: ReturnType<typeof fakeTerminal>, opts: Partial<SplashOptions> = {}) {
  const before = signalCount()
  const outcome = await playSplash({
    terminal: term.terminal,
    checks: Promise.resolve(1),
    load: async () => fakeEye(),
    ...opts,
  })
  expect(term.text().split(LEFT_ALT_SCREEN)).toHaveLength(2)
  expect(term.text().endsWith(LEFT_ALT_SCREEN)).toBe(true)
  expect(term.text()).toContain(`${ESC}[?25h`)
  expect(term.text()).toContain(`${ESC}[?1003l`)
  expect(term.stdin.isRaw).toBe(false)
  expect(term.isPaused()).toBe(true)
  expect(term.listeners()).toBe(0)
  expect(signalCount()).toBe(before)
  return outcome
}

describe('splashAllowed', () => {
  it('allows a large 24-bit terminal', () => {
    expect(splashAllowed({}, fakeTerminal().terminal)).toBe(true)
    expect(splashAllowed({ ARGUS_NO_SPLASH: '0' }, fakeTerminal().terminal)).toBe(true)
  })

  it.each([
    ['ARGUS_NO_SPLASH', { ARGUS_NO_SPLASH: '1' }, {}],
    ['ARGUS_NO_SPINNER', { ARGUS_NO_SPINNER: '1' }, {}],
    ['piped stdin', {}, { stdinTTY: false }],
    ['piped stdout', {}, { stdoutTTY: false }],
    ['too narrow', {}, { cols: 59 }],
    ['too short', {}, { rows: 19 }],
    ['256 colours', {}, { depth: 8 }],
  ])('refuses: %s', (_name, env, over) => {
    expect(splashAllowed(env, fakeTerminal(over).terminal)).toBe(false)
  })
})

describe('24-bit colour without COLORTERM, as over SSH', () => {
  const allowed = (env: NodeJS.ProcessEnv) => splashAllowed(env, fakeTerminal({ depth: 1 }).terminal)

  it.each(['foot', 'xterm-ghostty', 'xterm-kitty', 'alacritty', 'wezterm'])('knows %s by its TERM', (TERM) => {
    expect(allowed({ TERM })).toBe(true)
  })

  it.each([
    [{}], [{ TERM: 'xterm-256color' }], [{ TERM: 'dumb' }], [{ TERM: 'footer' }],
    [{ TERM: 'foot', FORCE_COLOR: '1' }], [{ TERM: 'foot', NODE_DISABLE_COLORS: '1' }],
  ])('still refuses %j', (env) => {
    expect(allowed(env)).toBe(false)
  })
})

describe('createPainter', () => {
  const at = (row: number, col: number): string => `${ESC}[${row};${col}H`
  const paper = (n: number): string => `${ESC}[48;2;${n};${n};${n}m`
  const ink = (n: number): string => `${ESC}[38;2;${n};${n};${n}m`
  const RESET = `${ESC}[0m`

  it('sends a whole frame first, then only what changed', () => {
    const painter = createPainter()
    expect(painter.paint(`${paper(8)}ab\ncd${RESET}`)).toBe(`${at(1, 1)}${paper(8)}ab${at(2, 1)}cd${RESET}`)
    expect(painter.paint(`${paper(8)}ab\ncd${RESET}`)).toBe('')
    expect(painter.paint(`${paper(8)}ab\ncX${RESET}`)).toBe(`${at(2, 2)}${paper(8)}X${RESET}`)
    painter.reset()
    expect(painter.paint(`${paper(8)}ab\ncX${RESET}`)).toContain('ab')
  })

  it('skips one colour step, but never lets skipped steps add up', () => {
    const painter = createPainter()
    painter.paint(`${paper(8)} ${RESET}`)
    expect(painter.paint(`${paper(12)} ${RESET}`)).toBe('')
    expect(painter.paint(`${paper(16)} ${RESET}`)).toBe(`${at(1, 1)}${paper(16)} ${RESET}`)
  })

  it('ignores the ink of a blank, and returns to the default colours', () => {
    const painter = createPainter()
    painter.paint(`${paper(8)}${ink(8)} ${RESET}`)
    expect(painter.paint(`${paper(8)}${ink(200)} ${RESET}`)).toBe('')
    expect(painter.paint(`${paper(80)}${ink(200)}a${RESET}b`)).toBe(
      `${at(1, 1)}${paper(80)}${ink(200)}a${RESET}b${RESET}`,
    )
  })

  it('leaves the same picture on screen as whole frames would', async () => {
    const eye = await loadEye()
    const painter = createPainter()
    const [cols, rows] = [80, 23]
    type Seen = { char: string; ink: number[]; paper: number[] }
    const draw = (screen: Map<string, Seen>, output: string): Map<string, Seen> => {
      let [row, col, front, back] = [1, 1, [] as number[], [] as number[]]
      // eslint-disable-next-line no-control-regex
      for (const m of output.matchAll(/\x1b\[([\d;]*)([Hm])|(\n)|([ -~])/g)) {
        const args = (m[1] ?? '').split(';').map(Number)
        if (m[2] === 'H') [row, col] = [args[0]!, args[1]!]
        else if (m[2] === 'm' && args[0] === 0) [front, back] = [[], []]
        else if (m[2] === 'm' && args[0] === 38) front = args.slice(2)
        else if (m[2] === 'm') back = args.slice(2)
        else if (m[3] !== undefined) [row, col] = [row + 1, 1]
        else screen.set(`${row},${col++}`, { char: m[4]!, ink: front, paper: back })
      }
      return screen
    }
    const screen = new Map<string, Seen>()
    let [whole, sent, worst] = [0, 0, 0]
    for (let n = 0; n < 60; n++) {
      const t = n / 30
      const clickAge = t > 1 ? t - 1 : NO_CLICK
      const frame = eye.frame(cols, rows, {
        t, light: { x: Math.sin(t), y: -1 }, awake: t / 2, click: { x: 0, y: 0 }, clickAge,
      })
      const changes = painter.paint(frame)
      whole += frame.length
      sent += changes.length
      draw(screen, changes)
      const wanted = draw(new Map(), frame)
      expect(screen.size).toBe(cols * rows)
      for (const [key, want] of wanted) {
        const got = screen.get(key)!
        if (got.char !== want.char) throw new Error(`frame ${n}, cell ${key}: ${got.char} for ${want.char}`)
        const pairs = want.char === ' ' ? [[got.paper, want.paper]] : [[got.paper, want.paper], [got.ink, want.ink]]
        for (const [a, b] of pairs) worst = Math.max(worst, ...b!.map((v, i) => Math.abs(v - a![i]!)))
      }
    }
    expect(worst).toBeLessThanOrEqual(4)
    expect(sent).toBeLessThan(whole / 2)
  })
})

describe('parseInput', () => {
  it('reads movement, clicks, releases and the wheel as mouse events', () => {
    const { events, rest } = parseInput(`${ESC}[<35;10;5M${ESC}[<0;10;5M${ESC}[<0;10;5m${ESC}[<64;1;1M`)
    expect(rest).toBe('')
    expect(events).toEqual([
      { kind: 'mouse', col: 9, row: 4, press: false },
      { kind: 'mouse', col: 9, row: 4, press: true },
      { kind: 'mouse', col: 9, row: 4, press: false },
      { kind: 'mouse', col: 0, row: 0, press: false },
    ])
  })

  it('keeps a report that was cut between reads', () => {
    const report = `${ESC}[<35;10;5M`
    for (let cut = 1; cut < report.length; cut++) {
      const first = parseInput(report.slice(0, cut))
      expect(first.events, `cut at ${cut}`).toEqual([])
      expect(parseInput(first.rest + report.slice(cut)).events).toHaveLength(1)
    }
  })

  it('tells signal keys from other keys', () => {
    expect(parseInput('\x03\x1a\x1c').events).toEqual([
      { kind: 'signal', signal: 'SIGINT' },
      { kind: 'signal', signal: 'SIGTSTP' },
      { kind: 'signal', signal: 'SIGQUIT' },
    ])
    expect(parseInput(' ').events).toEqual([{ kind: 'key' }])
    expect(parseInput(`${ESC}[A`).events[0]).toEqual({ kind: 'key' })
  })
})

describe('playSplash', () => {
  it('ends on a key and restores the terminal', async () => {
    const term = fakeTerminal()
    let frames = 0
    const outcome = await play(term, { load: async () => fakeEye((_v, n) => ((frames = n), n === 2 && term.type('x'))) })
    expect(outcome).toBe('done')
    expect(frames).toBe(2)
    expect(term.raw).toEqual([true, false])
  })

  it('ends on a lone Esc', async () => {
    const term = fakeTerminal()
    let frames = 0
    await play(term, { load: async () => fakeEye((_v, n) => ((frames = n), n === 2 && term.type(ESC))) })
    expect(frames).toBeLessThan(10)
  })

  it('ends by itself, and wakes the share of eyes that passed', async () => {
    const views: EyeView[] = []
    const outcome = await play(fakeTerminal(), {
      checks: Promise.resolve(0.5),
      load: async () => fakeEye((v) => views.push(v)),
      now: fastClock(4),
    })
    expect(outcome).toBe('done')
    expect(views.at(-1)?.t).toBeGreaterThan(4)
    expect(views.at(-1)?.t).toBeLessThan(5)
    expect(views.at(-1)?.awake).toBe(0.5)
    expect(views[0]?.clickAge).toBe(NO_CLICK)
  })

  it('wakes no eyes when no check passes, or when checking fails', async () => {
    for (const check of [async () => 0, async () => Promise.reject(new Error('detect'))]) {
      let most = 0
      await play(fakeTerminal(), {
        checks: check(),
        load: async () => fakeEye((v) => (most = Math.max(most, v.awake))),
        now: fastClock(10),
      })
      expect(most).toBe(0)
    }
  })

  it('holds for a slow check, then shows its result', async () => {
    let settle: (share: number) => void = () => undefined
    const checks = new Promise<number>((resolve) => (settle = resolve))
    let last = 0
    await play(fakeTerminal(), {
      checks,
      load: async () =>
        fakeEye((v) => {
          last = v.t
          if (v.t > 8) settle(1)
        }),
      now: fastClock(10),
    })
    expect(last).toBeGreaterThan(10)
  })

  it('mouse play aims the light and extends the splash, up to a limit', async () => {
    const term = fakeTerminal()
    let last: EyeView | undefined
    await play(term, {
      load: async () =>
        fakeEye((v) => {
          last = v
          term.type(`${ESC}[<${v.t > 10 ? 0 : 35};4;3M`)
        }),
      now: fastClock(20),
    })
    expect(last?.t).toBeGreaterThan(18)
    expect(last?.t).toBeLessThan(22)
    expect(last?.click).toEqual({ x: 3, y: 2 })
    expect(last?.light.x).toBeCloseTo(3, 0)
  })

  it('keeps listening after the mouse is off, until the terminal answers', async () => {
    const term = fakeTerminal({ answers: false })
    const started = performance.now()
    const playing = play(term, { load: async () => fakeEye((_v, n) => n === 2 && term.type('x')) })
    await vi.waitFor(() => expect(term.text()).toContain(`${ESC}[6n`))
    expect(term.text().indexOf(`${ESC}[?1003l`)).toBeLessThan(term.text().indexOf(`${ESC}[6n`))
    term.type(`more keys${ESC}[<35;4;3M`)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(term.listeners()).toBe(1)
    expect(term.text()).not.toContain(LEFT_ALT_SCREEN)
    term.type(`${ESC}[1;1R`)
    await playing
    expect(performance.now() - started).toBeLessThan(450)
  })

  it('does not wait for ever on a terminal that never answers', async () => {
    const term = fakeTerminal({ answers: false })
    expect(await play(term, { load: async () => fakeEye((_v, n) => n === 2 && term.type('x')) })).toBe('done')
  })

  it.each([
    ['Ctrl+C', '\x03', 'SIGINT', 'interrupted'],
    ['Ctrl+\\', '\x1c', 'SIGQUIT', 'interrupted'],
    ['Ctrl+Z', '\x1a', 'SIGTSTP', 'done'],
  ])('%s restores first, then signals the process group', async (_name, key, signal, expected) => {
    const term = fakeTerminal()
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      expect(term.text().endsWith(LEFT_ALT_SCREEN)).toBe(true)
      return true
    })
    const outcome = await play(term, { load: async () => fakeEye((_v, n) => n === 2 && term.type(key)) })
    expect(outcome).toBe(expected)
    expect(kill.mock.calls).toEqual([[0, signal]])
  })

  it.each(SIGNALS)('%s restores, then is raised again', async (signal) => {
    const kill = stubKill()
    const outcome = await play(fakeTerminal(), {
      load: async () => fakeEye((_v, n) => n === 2 && process.emit(signal, signal)),
    })
    // A suspended command carries on when it is resumed.
    expect(outcome).toBe(signal === 'SIGTSTP' ? 'done' : 'interrupted')
    expect(kill.mock.calls).toEqual([[process.pid, signal]])
  })

  it('is still interrupted when the signal cannot be raised', async () => {
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw new Error('ENOSYS')
    })
    const outcome = await play(fakeTerminal(), {
      load: async () => fakeEye((_v, n) => n === 2 && process.emit('SIGHUP', 'SIGHUP')),
    })
    expect(outcome).toBe('interrupted')
  })

  it('a render failure drains the mouse, restores the terminal and does not throw', async () => {
    const term = fakeTerminal()
    const outcome = await play(term, {
      load: async () =>
        fakeEye(() => {
          throw new Error('trap')
        }),
    })
    expect(term.text()).toContain(`${ESC}[6n`)
    expect(outcome).toBe('done')
  })

  it('a module that does not load leaves the terminal untouched', async () => {
    const term = fakeTerminal()
    const outcome = await playSplash({
      terminal: term.terminal,
      checks: Promise.resolve(1),
      load: async () => {
        throw new Error('no wasm')
      },
    })
    expect(outcome).toBe('done')
    expect(term.text()).toBe('')
    expect(term.raw).toEqual([])
  })

  it('clears and starts again when the window changes size', async () => {
    const term = fakeTerminal()
    await play(term, {
      load: async () => fakeEye((_v, n) => n === 3 && Object.assign(term.stdout, { columns: 100 })),
      now: fastClock(4),
    })
    // Once to enter, once for the first frame, once for the new size.
    expect(term.text().split(`${ESC}[2J`)).toHaveLength(4)
    expect(term.text().split('press any key')).toHaveLength(3)
    expect(term.text().split('eye')).toHaveLength(3)
  })

  it('draws nothing while the terminal is behind', async () => {
    const term = fakeTerminal()
    term.stdout.writableNeedDrain = true
    let frames = 0
    await play(term, { load: async () => fakeEye(() => frames++), now: fastClock(20) })
    expect(frames).toBe(0)
  })
})

describe('the embedded eye', () => {
  const view: EyeView = { t: 1, light: { x: 0, y: -1 }, awake: 0, click: { x: 0, y: 0 }, clickAge: NO_CLICK }
  // eslint-disable-next-line no-control-regex
  const plain = (frame: string): string => frame.replace(/\x1b\[[\d;]*m/g, '')

  it('fills the grid it is asked for, with printable ASCII', async () => {
    const eye = await loadEye()
    for (const [cols, rows] of [[60, 19], [80, 23], [200, 60], [1, 1]] as const) {
      const lines = plain(eye.frame(cols, rows, view)).split('\n')
      expect(lines).toHaveLength(rows)
      for (const line of lines) expect(line).toMatch(new RegExp(`^[ -~]{${cols}}$`))
    }
  })

  it('counts the eyes that are awake', async () => {
    const eye = await loadEye()
    for (const [cols, rows] of [[60, 19], [110, 35], [200, 60]] as const) {
      const awake = (share: number): [number, number] => {
        const caption = /(\d+) of (\d+) eyes awake/.exec(plain(eye.frame(cols, rows, { ...view, awake: share })))
        return [Number(caption?.[1]), Number(caption?.[2])]
      }
      const [none, total] = awake(0)
      expect(total).toBeGreaterThan(0)
      expect(none).toBe(0)
      // A sky that holds fewer than 100 eyes must still show the true share.
      expect(awake(0.5)[0]).toBe(Math.floor(total / 2))
      expect(awake(1)[0]).toBe(total)
    }
  })

  it('maps the mouse to the eye, and a click changes the picture', async () => {
    const eye = await loadEye()
    expect(eye.aim(81, 23, 40, 0).x).toBe(0)
    expect(eye.aim(81, 23, 40, 0).y).toBeLessThan(-0.5)
    expect(eye.aim(81, 23, 80, 0).x).toBeGreaterThan(1)
    const calm = eye.frame(80, 23, view)
    expect(eye.frame(80, 23, view)).toBe(calm)
    expect(eye.frame(80, 23, { ...view, clickAge: 0.5 })).not.toBe(calm)
  })

  it('was built from the committed Blood source (assets/splash/README.md)', async () => {
    const dir = join(import.meta.dirname, '../../assets/splash')
    const hash = createHash('sha256')
    for (const name of (await readdir(dir)).filter((n) => n.endsWith('.blood')).sort()) {
      hash.update(await readFile(join(dir, name)))
    }
    expect(hash.digest('hex')).toBe(SPLASH_SOURCE_SHA256)
  })

  it('refuses a size it cannot draw', async () => {
    const eye = await loadEye()
    expect(() => eye.frame(0, 10, view)).toThrow('no frame')
    expect(() => eye.frame(1001, 1, view)).toThrow('no frame')
  })
})

describe('init with a splash', () => {
  async function init(over: Partial<CliDeps> = {}, argv: string[] = ['init']) {
    const cwd = await mkdtemp(join(tmpdir(), 'argus-splash-'))
    const lines: string[] = []
    const code = await main(argv, {
      cwd,
      out: (line) => lines.push(line),
      err: (line) => lines.push(line),
      env: { HOME: cwd, PATH: process.env.PATH ?? '' },
      isTTY: true,
      exec: async () => ({ code: 1, stdout: '', stderr: 'unauthenticated' }),
      ...over,
    })
    const config = await readFile(join(cwd, 'argus-reviewer.config.ts'), 'utf8').catch(() => undefined)
    return { code, lines, config, entries: await readdir(cwd) }
  }

  /** Presses a key as soon as the splash starts listening. */
  function impatient() {
    const term = fakeTerminal()
    term.stdin.on('newListener', (event) => event === 'data' && setTimeout(() => term.type(' '), 50))
    return term
  }

  it('changes no output, file or exit code', async () => {
    const term = impatient()
    const [plain, splashed] = [await init(), await init({ terminal: term.terminal })]
    expect(term.text()).toContain(LEFT_ALT_SCREEN)
    expect(splashed).toEqual(plain)
  })

  it.each([
    ['--no-splash', ['init', '--no-splash'], {}],
    ['--json', ['init', '--json'], {}],
    ['--no-color', ['init', '--no-color'], {}],
    ['NO_COLOR', ['init'], { NO_COLOR: '1' }],
    ['CI', ['init'], { CI: 'true' }],
    ['GITHUB_ACTIONS', ['init'], { GITHUB_ACTIONS: 'true' }],
    ['--help', ['init', '--help'], {}],
    ['--pr', ['init', '--pr'], {}],
  ])('does not touch the terminal with %s', async (_name, argv, env) => {
    const term = fakeTerminal()
    await init({ terminal: term.terminal, env: { HOME: tmpdir(), PATH: '', ...env } }, argv)
    expect(term.text()).toBe('')
    expect(term.raw).toEqual([])
  })

  it('Ctrl+C returns 130 and writes nothing', async () => {
    stubKill()
    const term = fakeTerminal()
    term.stdin.on('newListener', (event) => event === 'data' && setTimeout(() => term.type('\x03'), 50))
    const { code, lines, entries } = await init({ terminal: term.terminal })
    expect({ code, lines, entries }).toEqual({ code: 130, lines: [], entries: [] })
  })

  it('completes when the terminal fails', async () => {
    const term = fakeTerminal()
    term.stdin.setRawMode = () => {
      throw new Error('EIO')
    }
    const { code, config } = await init({ terminal: term.terminal })
    expect(code).toBe(0)
    expect(config).toBeDefined()
  })
})
