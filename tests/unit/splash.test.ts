import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, readdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { main, type CliDeps } from '../../src/cli.js'
import { SPLASH_SOURCE_SHA256 } from '../../src/ui/splash-wasm.generated.js'
import {
  loadEye, NEVER, parseInput, playSplash, splashColours,
  type EyeView, type SplashEye, type SplashOptions, type SplashTerminal,
} from '../../src/ui/splash.js'

const FULL = 2 ** 24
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
    colours: FULL,
    share: 1,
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

// Vitest rewrites the import inside the scaffolded TypeScript config to a path Node cannot load.
vi.mock('../../src/config.js', async (original) => {
  const real = await original<typeof import('../../src/config.js')>()
  return { ...real, loadConfig: async () => real.resolveConfig({}) }
})

describe('splashColours', () => {
  it('allows a large 24-bit terminal', () => {
    expect(splashColours({}, fakeTerminal().terminal)).toBe(FULL)
    expect(splashColours({ ARGUS_NO_SPLASH: '0' }, fakeTerminal().terminal)).toBe(FULL)
  })

  it('falls back to 256 colours', () => {
    expect(splashColours({ TERM: 'xterm-256color' }, fakeTerminal({ depth: 8 }).terminal)).toBe(256)
  })

  it.each([
    ['ARGUS_NO_SPLASH', { ARGUS_NO_SPLASH: '1' }, {}],
    ['ARGUS_NO_SPINNER', { ARGUS_NO_SPINNER: '1' }, {}],
    ['piped stdin', {}, { stdinTTY: false }],
    ['piped stdout', {}, { stdoutTTY: false }],
    ['too narrow', {}, { cols: 59 }],
    ['too short', {}, { rows: 19 }],
    ['16 colours', {}, { depth: 4 }],
  ])('refuses: %s', (_name, env, over) => {
    expect(splashColours(env, fakeTerminal(over).terminal)).toBe(0)
  })
})

describe('24-bit colour without COLORTERM, as over SSH', () => {
  const colours = (env: NodeJS.ProcessEnv) => splashColours(env, fakeTerminal({ depth: 1 }).terminal)

  it.each(['foot', 'xterm-ghostty', 'xterm-kitty', 'alacritty', 'wezterm'])('knows %s by its TERM', (TERM) => {
    expect(colours({ TERM })).toBe(FULL)
  })

  it.each([
    [{}], [{ TERM: 'xterm-256color' }], [{ TERM: 'dumb' }], [{ TERM: 'footer' }],
    [{ TERM: 'foot', FORCE_COLOR: '1' }], [{ TERM: 'foot', NODE_DISABLE_COLORS: '1' }],
  ])('still refuses %j', (env) => {
    expect(colours(env)).toBe(0)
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

  it('ends by itself, and is told the share of checks that passed', async () => {
    const views: EyeView[] = []
    const outcome = await play(fakeTerminal(), {
      share: 0.5,
      load: async () => fakeEye((v) => views.push(v)),
      now: fastClock(4),
    })
    expect(outcome).toBe('done')
    expect(views.at(-1)?.t).toBeGreaterThan(2.5)
    expect(views.at(-1)?.t).toBeLessThan(3.5)
    expect(views.at(-1)?.share).toBe(0.5)
    expect(views[0]).toMatchObject({ colours: FULL, mouse: { age: NEVER }, click: { age: NEVER } })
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
    expect(last?.click).toMatchObject({ col: 3, row: 2 })
    expect(last?.mouse).toMatchObject({ col: 3, row: 2 })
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
      colours: FULL,
      share: 1,
      load: async () => {
        throw new Error('no wasm')
      },
    })
    expect(outcome).toBe('done')
    expect(term.text()).toBe('')
    expect(term.raw).toEqual([])
  })

  it('draws for the size the window has now', async () => {
    const term = fakeTerminal()
    const sizes = new Set<number>()
    await play(term, {
      load: async () => ({
        frame: (cols) => {
          sizes.add(cols)
          term.stdout.columns = 100
          return 'eye'
        },
      }),
      now: fastClock(4),
    })
    expect([...sizes]).toEqual([80, 100])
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
  const never = { col: 0, row: 0, age: NEVER }
  const view: EyeView = { t: 1, colours: FULL, share: 0, mouse: never, click: never }

  type Seen = { char: string; ink: string; paper: string }
  /** Draws terminal output on a screen, as a terminal would. */
  function draw(output: string, screen = new Map<string, Seen>()): Map<string, Seen> {
    let [row, col, ink, paper] = [1, 1, '', '']
    // eslint-disable-next-line no-control-regex
    for (const [, args = '', kind, char] of output.matchAll(/\x1b\[([?\d;]*)([A-Za-z])|([^\x1b])/g)) {
      if (char !== undefined) screen.set(`${row},${col++}`, { char, ink, paper })
      else if (kind === 'J') screen.clear()
      else if (kind === 'H') [row, col] = args.split(';').map(Number) as [number, number]
      else if (kind === 'm' && args.startsWith('38')) ink = args
      else if (kind === 'm' && args.startsWith('48')) paper = args
      else if (kind === 'm') [ink, paper] = ['', '']
    }
    return screen
  }
  const text = (screen: Map<string, Seen>, row: number, cols: number): string =>
    Array.from({ length: cols }, (_, i) => screen.get(`${row},${i + 1}`)?.char ?? '').join('')

  it.each([FULL, 256])('fills the window with printable ASCII in %i colours', async (colours) => {
    for (const [cols, rows] of [[60, 20], [80, 24], [200, 60]] as const) {
      const output = (await loadEye()).frame(cols, rows, { ...view, colours })
      const screen = draw(output)
      for (let row = 1; row < rows; row++) expect(text(screen, row, cols)).toMatch(new RegExp(`^[ -~]{${cols}}$`))
      expect(text(screen, rows, cols)).toBe('press any key to continue')
      expect(output.includes('8;5;')).toBe(colours === 256)
      expect(output.includes('8;2;')).toBe(colours === FULL)
    }
  })

  it.each([FULL, 256])('sends only changes, and they add up to the whole picture in %i colours', async (colours) => {
    const eye = await loadEye()
    const [cols, rows] = [80, 24]
    const screen = new Map<string, Seen>()
    let first = 0
    let later = 0
    for (let n = 0; n <= 45; n++) {
      const t = n / 30
      const now = { ...view, t, colours, share: 0, mouse: never, click: { col: 70, row: 2, age: t > 1 ? t - 1 : NEVER } }
      const changes = eye.frame(cols, rows, now)
      if (n === 0) first = changes.length
      else later = Math.max(later, changes.length)
      draw(changes, screen)
      if (n !== 45) continue
      // A second size forces a full redraw at the same moment.
      eye.frame(cols + 1, rows, now)
      const whole = draw(eye.frame(cols, rows, now))
      expect(screen.size).toBe(whole.size)
      for (const [key, want] of whole) {
        const got = screen.get(key)!
        expect(got.char, key).toBe(want.char)
        for (const part of want.char === ' ' ? (['paper'] as const) : (['paper', 'ink'] as const)) {
          const [a, b] = [got[part], want[part]].map((v) => v.split(';').slice(2).map(Number)) as [number[], number[]]
          const off = Math.max(0, ...a.map((v, i) => Math.abs(v - b[i]!)))
          expect(off, `${key} ${part}`).toBeLessThanOrEqual(colours === FULL ? 4 : 0)
        }
      }
    }
    expect(later).toBeLessThan(first)
  })

  it('counts the eyes that are awake', async () => {
    for (const [cols, rows] of [[60, 20], [110, 36], [200, 61]] as const) {
      const awake = async (share: number): Promise<[number, number]> => {
        const eye = await loadEye()
        const screen = new Map<string, Seen>()
        for (let t = 0; t <= 4; t += 0.5) draw(eye.frame(cols, rows, { ...view, t, share }), screen)
        const caption = /(\d+) of (\d+) eyes awake/.exec(text(screen, rows - 1, cols))
        return [Number(caption?.[1]), Number(caption?.[2])]
      }
      const [none, total] = await awake(0)
      expect(total).toBeGreaterThan(0)
      expect(none).toBe(0)
      // A sky that holds fewer than 100 eyes must still show the true share.
      expect((await awake(0.5))[0]).toBe(Math.floor(total / 2))
      expect((await awake(1))[0]).toBe(total)
    }
  })

  it('answers the mouse', async () => {
    const after = async (over: Partial<EyeView>): Promise<string> => {
      const eye = await loadEye()
      eye.frame(80, 24, view)
      return eye.frame(80, 24, { ...view, t: 1.5, ...over })
    }
    const calm = await after({})
    expect(await after({})).toBe(calm)
    expect(await after({ mouse: { col: 5, row: 20, age: 0 } })).not.toBe(calm)
    expect(await after({ click: { col: 5, row: 2, age: 0.5 } })).not.toBe(calm)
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
    expect(() => eye.frame(1001, 20, view)).toThrow('no frame')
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

  it('plays last, after every line is printed and every file written', async () => {
    const plain = await init()
    const term = impatient()
    const lines: string[] = []
    let before = -1
    const write = term.stdout.write.bind(term.stdout)
    term.stdout.write = (text: string) => {
      if (before < 0) before = lines.length
      return write(text)
    }
    await init({ terminal: term.terminal, out: (line) => lines.push(line) })
    expect(before).toBe(plain.lines.length)
  })

  describe('after the guided setup', () => {
    const guided = { isInteractive: true, prompt: async () => '' }

    it('plays last, once the setup has printed everything', async () => {
      const plain = await init(guided)
      const term = impatient()
      const lines: string[] = []
      let before = -1
      const write = term.stdout.write.bind(term.stdout)
      term.stdout.write = (text: string) => {
        if (before < 0) before = lines.length
        return write(text)
      }
      const print = (line: string) => lines.push(line)
      const { code } = await init({ ...guided, terminal: term.terminal, out: print, err: print })
      expect(code).toBe(0)
      expect(term.text()).toContain(LEFT_ALT_SCREEN)
      expect(before).toBe(plain.lines.length)
    })

    it('stays away when the setup failed', async () => {
      const term = fakeTerminal()
      const { code } = await init({
        ...guided,
        terminal: term.terminal,
        env: { HOME: tmpdir(), PATH: '', OPENROUTER_API_KEY: 'sk-or-rejected' },
        fetch: async () => new Response('rejected', { status: 401 }),
      })
      expect(code).toBe(1)
      expect(term.text()).toBe('')
    })
  })

  it('does not play again when the config already exists', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'argus-splash-'))
    await init({ cwd })
    const term = fakeTerminal()
    expect((await init({ cwd, terminal: term.terminal })).code).toBe(0)
    expect(term.text()).toBe('')
  })

  it('Ctrl+C returns 130 with the setup complete', async () => {
    const plain = await init()
    stubKill()
    const term = fakeTerminal()
    term.stdin.on('newListener', (event) => event === 'data' && setTimeout(() => term.type('\x03'), 50))
    expect(await init({ terminal: term.terminal })).toEqual({ ...plain, code: 130 })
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
