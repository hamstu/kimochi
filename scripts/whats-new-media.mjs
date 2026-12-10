#!/usr/bin/env node
/**
 * Renders the pictures and videos of a release's What's new (site-docs/public/whats-new/<slug>/)
 * from the browser preview harness, as declared in site-docs/shots/whats-new.config.mjs.
 *
 *   npm run whats-new:media -- [--release next] [--only id,id] [--no-video] [--port <n>] [--list]
 *   npm run whats-new:media -- --encode <recording.mp4> --as <id> [--release next]
 *
 * Each shot is the docs' screenshot stage (site-docs/shots/stage/, scripts/docs-screenshots.mjs)
 * in its banner layout: a 16:9 canvas with the window on a branded backdrop. Out come:
 *
 * - `<id>.webp`, `<id>-1440.webp`, `<id>-960.webp`: the still with the shot's marks. A still-only
 *   shot's notes are not drawn in: `<id>.json` places them for the app to draw (WhatsNewTour.tsx).
 * - with `video`: `<id>.webm` (VP9) and `<id>.mp4` (H.264) at 60 fps, silent, at the same three
 *   widths: the shot's `video.film`, rendered a frame at a time on virtual time (`film` below),
 *   then encoded by ffmpeg. Needs ffmpeg on PATH. `--encode` does the same for a hand recording.
 *
 * Nothing touches the desktop: one headless Chrome, the harness on its own Vite server.
 */
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { evaluate, launchChrome } from './cdp.mjs'
import { act, pageUrl, setupPage, startServers } from './docs-screenshots.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const docs = path.join(root, 'site-docs')
const OUT_BASE = path.join(docs, 'public/whats-new')
const WIDTH = 1920
const HEIGHT = 1080
const STILL_WIDTH = 2560
const FPS = 60

const requireDocs = createRequire(path.join(docs, 'package.json'))
const sharp = (await import(pathToFileURL(requireDocs.resolve('sharp')).href)).default
const { RELEASES } = await import(pathToFileURL(path.join(docs, 'shots/whats-new.config.mjs')).href)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function options(argv) {
  const value = (flag) => {
    const at = argv.indexOf(flag)
    return at >= 0 ? argv[at + 1] : undefined
  }
  return {
    release: value('--release') ?? 'next',
    only: value('--only')?.split(',').filter(Boolean),
    video: !argv.includes('--no-video'),
    port: Number(value('--port') ?? 1484),
    list: argv.includes('--list')
  }
}

async function viewport(page, [cw, ch], width) {
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: cw,
    height: ch,
    deviceScaleFactor: width / cw,
    mobile: false
  })
}

async function motion(page, theme, reduce) {
  await page.send('Emulation.setEmulatedMedia', {
    features: [
      { name: 'prefers-color-scheme', value: theme },
      { name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }
    ]
  })
}

/** Loads the stage around one shot (banner layout) and waits until it is ready. */
async function load(page, servers, shot, theme) {
  const config = { ...shot, layout: 'banner', theme, video: undefined, html: undefined }
  if (shot.html) config.url = 'about:blank'
  else config.url = pageUrl(shot, theme)
  const loaded = page.once('Page.loadEventFired', { timeout: 60000 })
  await page.send('Page.navigate', {
    url: `${servers.previewUrl}/__shots/stage.html?shot=${encodeURIComponent(JSON.stringify(config))}`
  })
  await loaded
  if (shot.html) await evaluate(page, `document.getElementById('app').srcdoc = ${JSON.stringify(shot.html)}`)
  await evaluate(page, '__stage.ready')
}

async function still(page, servers, shot, theme, dir) {
  const canvas = shot.canvas ?? [1280, 720]
  await viewport(page, canvas, STILL_WIDTH)
  await motion(page, theme, true)
  await load(page, servers, shot, theme)
  await act(page, shot.actions)
  await sleep(shot.after ?? 400)
  // Notes are drawn by the app at a steady text size (WhatsNewTour.tsx), not into the picture:
  // <id>.json gives each one's place, and the window's box a small banner zooms to. A film writes
  // its own (its notes come and go), after this.
  const layout = await evaluate(page, '__stage.mark({ live: true })')
  if (!shot.video) {
    const round = (v) => Math.round(v * 10) / 10
    const json = {
      canvas: canvas,
      focus: shot.focus ?? layout.window,
      notes: layout.notes.map((n) => ({ ...n, ax: round(n.ax), ay: round(n.ay), lx: round(n.lx), ly: round(n.ly) }))
    }
    const file = path.join(dir, `${shot.id}.json`)
    await writeFile(file, `${JSON.stringify(json, null, 2)}\n`)
    console.log(`✓ ${path.relative(root, file)}  ${json.notes.length} note(s)`)
  }
  await sleep(200)
  const { data } = await page.send('Page.captureScreenshot', {
    format: 'png',
    clip: { x: 0, y: 0, width: canvas[0], height: canvas[1], scale: 1 }
  })
  await writeStill(Buffer.from(data, 'base64'), shot.id, dir)
}

/** Every width the app's srcset names (ui/whats-new.ts), each scaled from the full drawing. */
async function writeStill(image, id, dir) {
  for (const width of [WIDTH, 1440, 960]) {
    const name = width === WIDTH ? `${id}.webp` : `${id}-${width}.webp`
    const file = path.join(dir, name)
    const height = Math.round((width * HEIGHT) / WIDTH)
    const webp = await sharp(image)
      .resize(width, height, { kernel: 'lanczos3' })
      .webp({ quality: width === WIDTH ? 88 : 90, effort: 6, smartSubsample: true })
      .toBuffer()
    await writeFile(file, webp)
    console.log(`✓ ${path.relative(root, file)}  ${width}×${height}  ${Math.round(webp.length / 1024)} KB`)
  }
}

function ffmpeg(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' })
    child.on('error', reject)
    child.on('exit', (code) => (code === 0 ? resolve() : reject(Error(`ffmpeg exited with ${code}`))))
  })
}

const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)
const mix = (a, b, t) => a + (b - a) * t

/**
 * A film: the shot's `video.film`, rendered one frame at a time on Chrome's virtual time, so every
 * frame is exactly 1/FPS apart however long a screenshot takes. The pointer and the camera are
 * placed by this script each frame (eased, the pointer on a slight arc); the app underneath gets
 * real input (the pointer's moves, presses and releases), so menus open and highlight as they
 * would for a person. The last frames cross-fade into the first, so the loop has no seam.
 */
async function film(page, servers, shot, theme, dir) {
  const canvas = shot.canvas ?? [1280, 720]
  const [cw, ch] = canvas
  await viewport(page, canvas, WIDTH)
  await motion(page, theme, false)
  await load(page, servers, shot, theme)
  // The shot's own actions first when the film starts from the still's state (a menu open).
  if (shot.video.act) {
    await act(page, shot.actions)
    await sleep(shot.after ?? 400)
  }
  const origin = await evaluate(
    page,
    `(() => { const r = document.getElementById('stage').getBoundingClientRect(); return { x: r.left, y: r.top } })()`
  )
  const work = await mkdtemp(path.join(os.tmpdir(), 'kimochi-whats-new-'))
  const steps = shot.video.film
  const frameMs = 1000 / FPS
  const cursor = { x: cw * 0.78, y: ch * 0.95, down: false, hidden: false, ...(shot.video.from ?? {}) }
  const camera = { s: 1, tx: 0, ty: 0 }
  let n = 0
  let pressedUntil = -1
  const notes = []
  let focus = null

  const stageBox = (target) => evaluate(page, `__stage.stageBox(${JSON.stringify(target)})`)
  const screen = (p) => ({ x: origin.x + camera.tx + p.x * camera.s, y: origin.y + camera.ty + p.y * camera.s })
  const mouse = (type, p, extra = {}) =>
    page.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'none', ...extra })

  /** Where the camera sits to put a target's centre in the middle of the canvas at a zoom. */
  async function cameraFor(spec) {
    if (!spec || spec === 'wide') return { s: 1, tx: 0, ty: 0 }
    const b = await stageBox(spec.target)
    const s = spec.zoom ?? 1.5
    const cx = b.x + b.width * (spec.fx ?? 0.5)
    const cy = b.y + b.height * (spec.fy ?? 0.5)
    const clamp = (v, lo) => Math.min(0, Math.max(lo, v))
    return { s, tx: clamp(cw / 2 - cx * s, cw - cw * s), ty: clamp(ch / 2 - cy * s, ch - ch * s) }
  }
  async function pointOf(target) {
    const b = await stageBox(target)
    const fx = typeof target === 'object' ? (target.fx ?? 0.5) : 0.5
    const fy = typeof target === 'object' ? (target.fy ?? 0.55) : 0.55
    return { x: b.x + b.width * fx, y: b.y + b.height * fy }
  }

  async function shoot() {
    const down = n <= pressedUntil
    await evaluate(
      page,
      `__stage.filmCursor(${cursor.x}, ${cursor.y}, ${down}, ${cursor.hidden}); __stage.filmCamera(${camera.s}, ${camera.tx}, ${camera.ty})`
    )
    const { data } = await page.send('Page.captureScreenshot', {
      format: 'jpeg',
      quality: 94,
      clip: { x: 0, y: 0, width: cw, height: ch, scale: 1 }
    })
    await writeFile(path.join(work, `f${String(n).padStart(5, '0')}.jpg`), Buffer.from(data, 'base64'))
    n++
    await advance(frameMs)
  }
  async function advance(ms) {
    const expired = page.once('Emulation.virtualTimeBudgetExpired', { timeout: 30000 })
    await page.send('Emulation.setVirtualTimePolicy', { policy: 'advance', budget: ms })
    await expired
  }
  /** Tweens the pointer and/or the camera over `ms`, a frame at a time. */
  async function tween(ms, to) {
    const frames = Math.max(1, Math.round(ms / frameMs))
    const c0 = { ...cursor }
    const k0 = { ...camera }
    // The arc: the path bows a little to one side, as a hand's does.
    const bow = to.cursor ? Math.hypot(to.cursor.x - c0.x, to.cursor.y - c0.y) * 0.08 : 0
    for (let i = 1; i <= frames; i++) {
      const t = ease(i / frames)
      if (to.cursor) {
        const nx = -(to.cursor.y - c0.y)
        const ny = to.cursor.x - c0.x
        const len = Math.hypot(nx, ny) || 1
        const arc = Math.sin(Math.PI * t) * bow
        cursor.x = mix(c0.x, to.cursor.x, t) + (nx / len) * arc
        cursor.y = mix(c0.y, to.cursor.y, t) + (ny / len) * arc
      }
      if (to.camera) {
        camera.s = mix(k0.s, to.camera.s, t)
        camera.tx = mix(k0.tx, to.camera.tx, t)
        camera.ty = mix(k0.ty, to.camera.ty, t)
      }
      if (to.cursor && !cursor.hidden) await mouse('mouseMoved', screen(cursor))
      await shoot()
    }
  }
  const hold = async (ms) => {
    for (let i = 0; i < Math.round(ms / frameMs); i++) await shoot()
  }

  await page.send('Emulation.setVirtualTimePolicy', { policy: 'pause' })
  try {
    await hold(shot.video.lead ?? 400)
    for (const step of steps) {
      const to = {}
      const target = step.click ?? step.cursor
      if (target) to.cursor = await pointOf(target)
      if (step.camera !== undefined) to.camera = await cameraFor(step.camera)
      if (to.cursor || to.camera) await tween(step.ms ?? 700, to)
      if (step.click) {
        await hold(90)
        const at = screen(cursor)
        pressedUntil = n + Math.round(140 / frameMs)
        await mouse('mousePressed', at, { button: 'left', buttons: 1, clickCount: 1 })
        await evaluate(page, `__stage.filmRipple(${cursor.x}, ${cursor.y})`)
        await hold(70)
        await mouse('mouseReleased', at, { button: 'left', buttons: 0, clickCount: 1 })
      }
      // Notes are the app's to draw (one text size at any banner size): kept with when they show and
      // where, through the camera as it stands while they do.
      if (step.note) {
        const g = await evaluate(page, `__stage.measureNote(${JSON.stringify(step.note)})`)
        const at = (x, y) => [camera.tx + x * camera.s, camera.ty + y * camera.s]
        const [ax, ay] = at(g.ax, g.ay)
        const [lx, ly] = at(g.lx, g.ly)
        notes.push({ ...g, ax, ay, lx, ly, from: n / FPS, to: null })
      }
      if (step.glow) await evaluate(page, `__stage.filmGlow(${JSON.stringify(step.glow)}, ${step.radius ?? 10})`)
      if (step.clear) {
        await evaluate(page, '__stage.filmClear()')
        for (const note of notes) note.to ??= n / FPS
      }
      if (step.glow) {
        const b = await stageBox(step.glow)
        const box = {
          x: camera.tx + b.x * camera.s,
          y: camera.ty + b.y * camera.s,
          w: b.width * camera.s,
          h: b.height * camera.s
        }
        focus = focus
          ? {
              x0: Math.min(focus.x0, box.x),
              y0: Math.min(focus.y0, box.y),
              x1: Math.max(focus.x1, box.x + box.w),
              y1: Math.max(focus.y1, box.y + box.h)
            }
          : { x0: box.x, y0: box.y, x1: box.x + box.w, y1: box.y + box.h }
      }
      if (step.hide) cursor.hidden = true
      await hold(step.after ?? step.wait ?? 350)
    }
  } catch (error) {
    await rm(work, { recursive: true, force: true })
    throw error
  }

  try {
    // The seam: the last frames blend into the first, so the loop runs on without a cut.
    const blend = Math.round((shot.video.crossfade ?? 500) / frameMs)
    const name = (i) => path.join(work, `f${String(i).padStart(5, '0')}.jpg`)
    const first = await sharp(name(0)).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    for (let k = 1; k <= blend; k++) {
      const alpha = Math.round((255 * k) / (blend + 1))
      const pixels = Buffer.from(first.data)
      for (let i = 3; i < pixels.length; i += 4) pixels[i] = alpha
      const over = await sharp(pixels, { raw: first.info }).png().toBuffer()
      const out = await sharp(name(n - 1))
        .composite([{ input: over }])
        .jpeg({ quality: 94 })
        .toBuffer()
      await writeFile(name(n), out)
      n++
    }

    // The still from the film itself (`poster`: ms into it), so the video starts on its poster.
    if (shot.video.poster != null)
      await writeStill(await readFile(name(Math.min(n - 1, Math.round(shot.video.poster / frameMs)))), shot.id, dir)

    // The notes' timeline (WhatsNewTour.tsx shows each from `from` to `to`, in seconds, as it plays;
    // the poster's own moment before it does), and what a small banner zooms in on.
    const seconds = n / FPS
    const round = (v) => Math.round(v * 100) / 100
    const layout = {
      canvas,
      focus: focus
        ? {
            x: round(focus.x0),
            y: round(focus.y0),
            width: round(focus.x1 - focus.x0),
            height: round(focus.y1 - focus.y0)
          }
        : { x: 0, y: 0, width: cw, height: ch },
      poster: round((shot.video.poster ?? 0) / 1000),
      duration: round(seconds),
      notes: notes.map((note) => ({
        ...note,
        ax: round(note.ax),
        ay: round(note.ay),
        lx: round(note.lx),
        ly: round(note.ly),
        from: round(note.from),
        to: round(note.to ?? seconds)
      }))
    }
    await writeFile(path.join(dir, `${shot.id}.json`), `${JSON.stringify(layout, null, 2)}\n`)
    console.log(`✓ ${path.relative(root, path.join(dir, `${shot.id}.json`))}  ${notes.length} timed note(s)`)

    const input = ['-framerate', String(FPS), '-i', path.join(work, 'f%05d.jpg')]
    await encodeVideo(input, shot.id, dir, n / FPS)
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

/**
 * A video at every width the app picks from (1920, 1440, 960, as the stills): each scaled down here
 * with lanczos, since a browser shrinking 1920 pixels of video to a small dialog draws text jagged.
 */
async function encodeVideo(input, id, dir, seconds) {
  for (const width of [WIDTH, 1440, 960]) {
    const height = Math.round((width * HEIGHT) / WIDTH)
    const suffix = width === WIDTH ? '' : `-${width}`
    const scale = ['-vf', `scale=${width}:${height}:flags=lanczos,format=yuv420p`, '-an']
    const webm = path.join(dir, `${id}${suffix}.webm`)
    const mp4 = path.join(dir, `${id}${suffix}.mp4`)
    await ffmpeg([
      ...input,
      ...scale,
      '-c:v',
      'libvpx-vp9',
      '-b:v',
      '0',
      '-crf',
      '36',
      '-row-mt',
      '1',
      '-deadline',
      'good',
      webm
    ])
    await ffmpeg([
      ...input,
      ...scale,
      '-c:v',
      'libx264',
      '-preset',
      'slow',
      '-crf',
      '24',
      '-movflags',
      '+faststart',
      mp4
    ])
    for (const file of [webm, mp4]) {
      const { size } = await stat(file)
      console.log(`✓ ${path.relative(root, file)}  ${seconds.toFixed(1)} s  ${Math.round(size / 1024)} KB`)
    }
  }
}

async function main() {
  // `--encode <file> --as <id>`: a recording made by hand (already 16:9) encoded at every width.
  const argv = process.argv.slice(2)
  if (argv.includes('--encode')) {
    const file = argv[argv.indexOf('--encode') + 1]
    const id = argv[argv.indexOf('--as') + 1]
    const release = argv.includes('--release') ? argv[argv.indexOf('--release') + 1] : 'next'
    const dir = path.join(OUT_BASE, release)
    await encodeVideo(['-i', file], id, dir, 0)
    return
  }

  const opts = options(process.argv.slice(2))
  const shots = RELEASES[opts.release]
  if (!shots) throw Error(`No release "${opts.release}" in whats-new.config.mjs (${Object.keys(RELEASES).join(', ')})`)
  if (opts.list) {
    for (const s of shots)
      console.log(`${s.id.padEnd(24)} ${s.video ? 'still + video' : 'still'}  ${s.page ?? '(html)'}`)
    return
  }
  const chosen = opts.only ? shots.filter((s) => opts.only.includes(s.id)) : shots
  const dir = path.join(OUT_BASE, opts.release)
  await mkdir(dir, { recursive: true })
  const servers = await startServers(opts.port, false)
  const browser = await launchChrome({ args: ['--force-color-profile=srgb', '--font-render-hinting=none'] })
  let failed = 0
  try {
    const page = await setupPage(browser)
    // A cold Vite optimises dependencies on the first load and reloads the page: let that happen
    // before any shot waits for its page.
    const warm = page.once('Page.loadEventFired', { timeout: 120000 })
    await page.send('Page.navigate', { url: `${servers.previewUrl}/dev/panel.html?window=log&ext=ready` })
    await warm
    await sleep(4000)
    for (const shot of chosen) {
      const theme = shot.theme ?? 'dark'
      try {
        await still(page, servers, shot, theme, dir)
        if (shot.video && opts.video) {
          // A tab of its own: virtual time, once paused, stays in charge of the tab it ran in.
          const tab = await setupPage(browser)
          try {
            await film(tab, servers, shot, theme, dir)
          } finally {
            await browser.send('Target.closeTarget', { targetId: tab.targetId }).catch(() => undefined)
          }
        }
      } catch (error) {
        failed++
        console.error(`✗ ${shot.id}: ${error.message}`)
      }
    }
  } finally {
    await browser.close()
    await servers.preview.close()
  }
  if (failed) {
    console.error(`${failed} shot(s) failed`)
    process.exitCode = 1
  }
}

await main()
