import { readFileSync, writeFileSync } from 'node:fs'
import { chromium } from 'playwright'
const [, , ...want] = process.argv
const DIR = process.env.OUT
const [from, to, step = 1] = want.map(Number)
const COLS = 120,
  ROWS = 34,
  FPS = 60,
  SIZE = 14.5,
  MIDX = 59.5,
  MIDY = 16.5 + SIZE * 0.14
const { instance } = await WebAssembly.instantiate(readFileSync(DIR + '/show.wasm'), {})
const w = instance.exports
w.__wasm_call_ctors?.()
const out = w.blood_alloc(COLS * ROWS * 7, 16) >>> 0,
  arg = w.blood_alloc(21 * 8, 16) >>> 0
const b = await chromium.launch(),
  p = await b.newPage({ viewport: { width: 1920, height: 1080 } })
await p.setContent('<canvas width=1920 height=1080></canvas>')
await p.evaluate(() => {
  const W = 16,
    H = 32,
    C = 120,
    x = document.querySelector('canvas').getContext('2d', { alpha: false })
  const font = '"JetBrainsMono Nerd Font","JetBrains Mono",Menlo,monospace'
  window.draw = ({ data, zoom, fx, fy, sx, sy, mx, my, press, cursor, texts, dim }) => {
    const d = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
    x.setTransform(1, 0, 0, 1, 0, 0)
    x.fillStyle = '#060a14'
    x.fillRect(0, 0, 1920, 1080)
    const ox = Math.min(0, Math.max(1920 - 1920 * zoom, 960 - fx * W * zoom)) + sx,
      oy = Math.min(-4, Math.max(1084 - 1088 * zoom, 540 - fy * H * zoom)) + sy
    x.setTransform(zoom, 0, 0, zoom, ox, oy)
    x.font = `600 26px ${font}`
    x.textAlign = 'center'
    x.textBaseline = 'middle'
    for (let i = 0; i < d.length / 7; i++) {
      x.fillStyle = `rgb(${d[i * 7 + 4]},${d[i * 7 + 5]},${d[i * 7 + 6]})`
      x.fillRect((i % C) * W, ((i / C) | 0) * H, W + 0.6, H + 0.6)
    }
    for (let i = 0; i < d.length / 7; i++)
      if (d[i * 7] !== 32) {
        x.fillStyle = `rgb(${d[i * 7 + 1]},${d[i * 7 + 2]},${d[i * 7 + 3]})`
        x.fillText(
          String.fromCharCode(d[i * 7]),
          ((i % C) + 0.5) * W,
          (((i / C) | 0) + 0.5) * H + 1,
        )
      }
    const px = ox + mx * W * zoom,
      py = oy + my * H * zoom
    x.setTransform(1, 0, 0, 1, 0, 0)
    if (dim > 0) {
      x.globalAlpha = dim
      x.fillStyle = '#060a14'
      x.fillRect(0, 0, 1920, 1080)
      x.globalAlpha = 1
    }
    if (cursor > 0) {
      x.save()
      x.globalAlpha = cursor
      x.translate(px, py)
      const s = 4.2 * (press ? 0.78 : 1)
      x.scale(s, s)
      x.shadowColor = '#000c'
      x.shadowBlur = 14
      x.beginPath()
      for (const [i, [a, e]] of [
        [0, 0],
        [0, 17],
        [4, 13.4],
        [6.8, 19.6],
        [9.6, 18.4],
        [6.9, 12.4],
        [12.2, 12.2],
      ].entries())
        if (i) x.lineTo(a, e)
        else x.moveTo(a, e)
      x.closePath()
      x.fillStyle = '#fff'
      x.fill()
      x.shadowBlur = 0
      x.lineWidth = 1.3
      x.strokeStyle = '#111'
      x.lineJoin = 'round'
      x.stroke()
      x.restore()
    }
    for (const [text, size, y, colour, a] of texts) {
      x.globalAlpha = a
      x.font = `700 ${size}px ${font}`
      x.fillStyle = colour
      x.fillText(text, 960, y)
    }
    x.globalAlpha = 1
    return document.querySelector('canvas').toDataURL('image/png').slice(22)
  }
})
const clamp = (v) => Math.min(1, Math.max(0, v)),
  ease = (k) => {
    k = clamp(k)
    return k * k * (3 - 2 * k)
  }
const KEYS = [
  [0, 60, 18],
  [1, 60, 18],
  [1.22, 22, 20],
  [1.5, 22, 20],
  [1.72, 98, 17],
  [2.1, 98, 17],
  [2.8, 104, 7],
  [3.35, 104, 7],
  [3.85, 14, 28],
  [4.3, 14, 28],
  [4.85, 108, 29],
  [5.3, 108, 29],
  [5.85, 13, 6],
  [6.1, 13, 6],
]
const spin = (v) => {
  const a = -2.45 + ((v - 6.1) / 1.2) * 2 * Math.PI * 1.55,
    r = 1 - 0.1 * (v - 6.1)
  return [60 + 47 * r * Math.cos(a), 17 + 13 * r * Math.sin(a)]
}
const POKE = 7.75
const at = (v) => {
  if (v > 6.1) {
    const s = spin(Math.min(v, 7.3))
    if (v < 7.3)
      return v < 6.25
        ? [13 + (s[0] - 13) * ease((v - 6.1) / 0.15), 6 + (s[1] - 6) * ease((v - 6.1) / 0.15)]
        : s
    const k = ease((v - 7.3) / 0.4)
    if (v < 8.15) return [s[0] + (61 - s[0]) * k, s[1] + (19 - s[1]) * k]
    const e = ease((v - 8.15) / 0.75),
      j = 0.35 * (1 - e)
    return [61 - 34 * e + j * Math.sin(v * 95), 19 + 19 * e + j * 0.5 * Math.sin(v * 121)]
  }
  const i = Math.max(
      1,
      KEYS.findIndex((k) => k[0] > v),
    ),
    i2 = KEYS[i] && KEYS[i][0] > v ? i : KEYS.length - 1,
    a = KEYS[i2 - 1],
    c = KEYS[i2],
    k = ease((v - a[0]) / (c[0] - a[0]))
  return [a[1] + (c[1] - a[1]) * k, a[2] + (c[2] - a[2]) * k]
}
const CLICKS = [
  [3, 0],
  [4, 2.5],
  [5, 5.5],
  [6, 1.2],
  [7.75, 1.2],
]
const beats = (v) => {
  const q = Math.min(v, 7.5) - 3
  if (q < 0) return 0
  const n = Math.floor(q / 0.5)
  return n + 1 - Math.exp(-7 * (q - n * 0.5))
}
const blinkAt = (v, c, l = 0.22) => {
  const k = (v - c) / l
  return k > 0 && k < 1 ? 1 - Math.sin(Math.PI * k) ** 2 : 1
}
const uv = ([c, r]) => [(c - MIDX) / 2 / SIZE, (r - MIDY) / SIZE]
let lx = 0,
  ly = -0.1,
  vx = 0,
  vy = 0
for (let n = 0; n < to; n++) {
  const v = n / FPS,
    spot = at(v),
    aim = v > 8.75 ? [0, 0] : uv(spot)
  for (let i = 0; i < 4; i++) {
    const h = 1 / FPS / 4
    vx += ((aim[0] - lx) * 260 - vx * 27) * h
    vy += ((aim[1] - ly) * 260 - vy * 27) * h
    lx += vx * h
    ly += vy * h
  }
  if (n < from || (n - from) % step) continue
  const i = CLICKS.findLastIndex((c) => v >= c[0]),
    sky = Math.min(i, 3),
    done = v >= 9
  const age = sky < 0 ? 100 : v - CLICKS[sky][0],
    pos = sky < 0 ? [0, 0] : uv(at(CLICKS[sky][0]))
  const poke = v - POKE,
    flinch = poke > 0 && poke < 0.4 ? Math.sin((Math.PI * poke) / 0.4) : 0
  const open =
    v < 9
      ? ease((v - 0.5) / 0.22) *
        blinkAt(v, 2.35) *
        blinkAt(v, 5.5, 0.18) *
        (1 - 0.8 * flinch) *
        (1 - ease((v - 8.72) / 0.22))
      : 1
  const w1 = v - 9,
    cross = ease((v - 9.75) / 0.18) * (1 - ease((v - 10.45) / 0.18))
  const wa = ease((w1 - 0.25) / 0.14) * blinkAt(v, 10.4),
    wb =
      ease((w1 - 0.5) / 0.14) *
      blinkAt(v, 10.4) *
      (v > 11.1 && v < 11.55 ? 1 - ease((v - 11.1) / 0.1) + ease((v - 11.42) / 0.12) : 1)
  const args = [
    10 + (v > POKE && !done ? POKE : v),
    v < 3 ? 0 : Math.min(3.6, 0.4 + (v - 3) * 3.4),
    0.12 * Math.min(v, 7.5) + 0.34 * beats(v) + (done ? 0.5 * w1 : 0),
    sky > 0 ? CLICKS[sky - 1][1] : 0,
    done || sky < 0 ? 0 : CLICKS[sky][1],
    ...pos,
    done ? w1 : age,
    open,
    v < 7.6 ? 0.25 : 0,
    lx,
    ly,
    v < 2.1 ? 0.25 : 0.9 * (1 - ease((poke + 0.1) / 0.2)),
    poke > 0 ? ease(poke / 0.3) : 0,
    poke > 0 ? poke : 100,
    wa,
    wb,
    cross,
    -cross,
    0.12 * (1 - cross) - 0.1,
    done ? 1 : 0,
  ]
  new Float64Array(w.memory.buffer, arg, 21).set(args)
  const got = w.eyeball_showcase(out, COLS * ROWS, arg, 21, COLS, ROWS, SIZE)
  if (got !== COLS * ROWS) throw new Error('no frame at ' + v)
  const data = Buffer.from(w.memory.buffer, out, got * 7).toString('base64')
  const beat = v >= 3 && v < 7.5 ? 0.035 * Math.exp(-8 * ((v - 3) % 0.5)) : 0
  const zoom = done
    ? 1 + 0.05 * Math.exp(-7 * w1)
    : 1 +
      2.1 * (1 - ease((v - 2.1) / 0.65)) +
      beat +
      (poke > -0.05 ? 0.25 * ease((poke + 0.05) / 0.1) : 0)
  const shake = poke > 0 && poke < 0.45 ? 16 * (1 - poke / 0.45) : 0
  const png = await p.evaluate((o) => window.draw(o), {
    data,
    zoom,
    fx: 60,
    fy: v < 3 ? 17.5 : 18,
    sx: shake * Math.sin(v * 110),
    sy: shake * 0.6 * Math.sin(v * 143),
    mx: spot[0],
    my: spot[1],
    press: CLICKS.some((c) => v >= c[0] && v < c[0] + 0.13),
    cursor: done ? 0 : clamp((v - 0.95) / 0.1),
    dim: v < 0.5 ? 1 - ease(v / 0.45) * 0.8 : v < 0.7 ? 0.2 * (1 - (v - 0.5) / 0.2) : 0,
    texts: done
      ? [
          ['written in', 76, 100, '#ffffff', clamp(w1 / 0.12)],
          ['argus  /  new release soon', 58, 975, '#ffdc96', clamp((v - 10.5) / 0.2)],
        ]
      : [],
  })
  writeFileSync(`${DIR}/frames/${String(n).padStart(4, '0')}.png`, Buffer.from(png, 'base64'))
}
await b.close()
