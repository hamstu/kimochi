#!/usr/bin/env node
// Fast check of Kimochi's layer-shell pop-ups on real KWin: no game, no picker, no OCR, no 10ten.
// One Plasma session per scale; in it each build's Kimochi is started and its pop-up windows are
// driven through their real commands (`show_popover`/`hide_popover` for the Yomitan API card and
// the cards opened from inside it, `popup_window` for popup-host). After each step it reads KWin's
// window list, counts "invalid geometry" in kwin.log, and checks that GTK's main thread still
// answers (WebKit's inspector). A wedged app is stopped by its PID and restarted for the next case.
//
//   node scripts/e2e-kde/popups.mjs                                    # this repo's debug build
//   node scripts/e2e-kde/popups.mjs --scales 1,1.25 --outputs 2
//   node scripts/e2e-kde/popups.mjs --bin main=/path/a/kimochi --bin fix=/path/b/kimochi
//   options: --keep (reuse a running session of the same scale and outputs), --shots
//
// See README.md ("Pop-up probe"). Each case is `ok` (KWin shows the window where Kimochi placed it,
// ±1), `MISSING`, `CLOSED` (KWin logged "invalid geometry") or `WEDGED` (GTK stopped answering).
// Results go to $KIMOCHI_KDE_OUT (default ${TMPDIR:-/tmp}/kimochi-kde-popups); exit code 1 when
// any case is not ok.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import net from 'node:net'

const HERE = new URL('.', import.meta.url).pathname
const REPO = resolve(HERE, '../..')
const argv = process.argv.slice(2)
const flag = (n) => argv.includes(n)
const value = (n, d) => (argv.indexOf(n) >= 0 ? argv[argv.indexOf(n) + 1] : d)
const values = (n) => argv.flatMap((a, i) => (a === n && argv[i + 1] ? argv[i + 1].split(',') : []))
const scales = value('--scales', '1').split(',')
const outputs = value('--outputs', '1')

// The builds to compare: `--bin label=path` (repeatable), else rig.sh's default binary. rig.sh
// mounts the repo and the first binary's directory into the container: keep other builds in one
// of those (e.g. copies under src-tauri/target/).
const defaultBin = join(process.env.CARGO_TARGET_DIR ?? join(REPO, 'src-tauri/target'), 'debug/kimochi')
const builds = (values('--bin').length ? values('--bin') : [`current=${process.env.KIMOCHI_BIN ?? defaultBin}`]).map(
  (spec) => {
    const at = spec.indexOf('=')
    return at > 0 ? { label: spec.slice(0, at), bin: resolve(spec.slice(at + 1)) } : { label: spec, bin: resolve(spec) }
  }
)
for (const { label, bin } of builds) if (!existsSync(bin)) throw new Error(`no binary for ${label}: ${bin}`)
process.env.KIMOCHI_BIN ??= builds[0].bin
const { rig, until, sleep, RIG } = await import(join(HERE, 'rig.mjs'))
const { evaluate, targets } = await import(join(HERE, 'wk.mjs'))

const t0 = Date.now()
const secs = () => ((Date.now() - t0) / 1000).toFixed(0) + 's'
const log = (...a) => console.log(`[${secs()}]`, ...a)
const withTimeout = (p, ms, fallback) =>
  Promise.race([p, sleep(ms).then(() => fallback)]).catch((e) => `ERR ${e.message}`)

// The mock Yomitan API gives the card an entry to show (the host network reaches it).
const portOpen = (port) =>
  new Promise((done) => {
    const s = net.connect(port, '127.0.0.1', () => (s.destroy(), done(true)))
    s.on('error', () => done(false))
  })
let mock = null
if (!(await portOpen(19633))) {
  mock = spawn(process.execPath, [join(HERE, 'mock-yomitan.mjs')], { stdio: 'ignore' })
  await until('the mock Yomitan API', () => portOpen(19633), { timeout: 5000 })
}

const invalidCount = () =>
  rig
    .log('kwin.log')
    .split('\n')
    .filter((l) => /invalid geometry/.test(l)).length
/** Kimochi's layer windows other than the overlay (which fills its output). */
const panels = (outs) =>
  rig
    .windows()
    .filter((w) => w.class === 'kimochi' && w.layer > 2)
    .filter((w) => !outs.some((o) => o.width === w.frame.width && o.height === w.frame.height))
    .map((w) => [w.frame.x, w.frame.y, w.frame.width, w.frame.height].map(Math.round))
const alive = async () =>
  (await withTimeout(
    evaluate('panel.html', '1', { timeout: 2500 }).then(() => true),
    3000,
    false
  )) === true
const invoke = (cmd, args) =>
  withTimeout(
    evaluate(
      'panel.html',
      `window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)}).then(() => 'ok', (e) => 'ERR ' + e)`,
      { timeout: 4000 }
    ),
    4500,
    'NO ANSWER'
  )
const placed = () => rig.evidence().filter((e) => e.check === 'popover-placed')

async function startApp(bin) {
  // Stop the running Kimochi by its PID: its CLI answers even when GTK's main thread is wedged.
  let pid = null
  for (const b of [bin, ...builds.map((x) => x.bin)]) {
    try {
      const s = JSON.parse(rig.sh('x', 'timeout', '5', b, 'status', '--json', '--no-start'))
      if (s.running && s.pid) pid = s.pid
      break
    } catch {
      // Not this build's CLI, or nothing running: try the next.
    }
  }
  if (pid) {
    rig.sh('x', 'kill', String(pid))
    await until(
      'the old Kimochi to exit',
      () => rig.sh('x', 'bash', '-c', `kill -0 ${pid} 2>/dev/null && echo up || echo gone`) === 'gone',
      { timeout: 8000 }
    ).catch(() => rig.sh('x', 'kill', '-9', String(pid)))
  }
  rig.sh(
    'x',
    'bash',
    '-c',
    `WEBKIT_INSPECTOR_HTTP_SERVER=127.0.0.1:9333 nohup "${bin}" > "$RIG/log/kimochi.log" 2>&1 &`
  )
  await until('the Kimochi CLI', () => JSON.parse(rig.sh('x', bin, 'status', '--json', '--no-start')).running, {
    timeout: 60000,
    every: 300
  })
  await until('the panel webview', alive, { timeout: 30000, every: 300 })
  // The pop-up windows are built a moment after startup.
  await until('popup-host', async () => (await targets()).some((t) => t.url.includes('popup-host')), {
    timeout: 20000,
    every: 300
  })
  // `popover-placed` evidence (where each card went) is written in verbose mode only.
  await withTimeout(
    evaluate('panel.html', `window.__TAURI_INTERNALS__.invoke('debug_verbose_set', {enabled: true})`),
    4000,
    null
  )
  // KDE's one-time Global Shortcuts dialog: accept it so screenshots are clean (nothing waits on it).
  if (rig.windows().some((w) => w.caption.startsWith('Global Shortcuts'))) {
    rig.js(
      `for (const w of workspace.windowList()) if (w.caption.startsWith('Global Shortcuts')) workspace.activeWindow = w`
    )
    rig.input('key', 28)
  }
}

/** The cases, in the first output's logical size (W × H). */
function cases(W, H) {
  const card = (name, ax, ay, level = 0) => ({
    name,
    kind: 'card',
    level,
    args: {
      term: '食べる',
      cursorX: ax + 10,
      cursorY: ay + 10,
      width: 480,
      height: 360,
      baseUrl: 'http://127.0.0.1:19633',
      focus: false,
      anchor: { x: ax, y: ay, height: 40 },
      level
    }
  })
  const host = (name, rect) => ({ name, kind: 'host', rect })
  const hide = (name, level = 0, left = 0) => ({ name, kind: 'card-hide', level, left })
  const hostHide = (name) => ({ name, kind: 'host-hide', left: 0 })
  return [
    card('card-centre', Math.round(W / 2 - 100), Math.round(H * 0.6)),
    card('card-next-word', Math.round(W / 2 + 200), Math.round(H * 0.6)), // a move, no hide
    card('card-left-edge', 2, Math.round(H * 0.6)),
    card('card-right-edge', W - 30, Math.round(H * 0.6)),
    card('card-top (opens below)', Math.round(W / 3), 8),
    card('card-bottom-corner', W - 30, H - 45),
    hide('card-hide'),
    card('card-after-hide', Math.round(W / 2 - 100), Math.round(H * 0.6)), // mapped again
    // A word looked up inside the card opens a second card on top of it (reader-popup-2).
    card('card-nested', Math.round(W / 2 - 60), Math.round(H * 0.6 - 200), 1),
    hide('card-nested-hide', 1, 1), // the first card stays
    hide('card-hide-2'),
    host('host-plain', { x: 300, y: 200, width: 420, height: 320 }),
    host('host-moved', { x: W - 500, y: H - 400, width: 420, height: 320 }),
    host('host-past-right', { x: W - 100, y: 100, width: 420, height: 320 }),
    host('host-negative', { x: -40, y: -20, width: 420, height: 320 }),
    hostHide('host-hide'),
    host('host-after-hide', { x: 400, y: 300, width: 420, height: 320 }),
    hostHide('host-hide-2')
  ]
}

/** Where KWin should show the window for a case, or null when that can't be known. */
function expected(c, W, H, placedBefore) {
  if (c.kind === 'card') {
    const p = placed()
      .slice(placedBefore)
      .filter((e) => (e.level ?? 0) === c.level)
      .at(-1)
    if (!p) return null
    // The window is the card plus its shadow margins (16 pt sides/bottom, 6 pt top), kept inside
    // the output (layer::place): a card at an edge sits up to its margin further in.
    const [w, h] = [p.card[2] + 32, p.card[3] + 22]
    const x = Math.min(Math.max(p.card[0] - 16, 0), W - w)
    const y = Math.min(Math.max(p.card[1] - 6, 0), H - h)
    return [x, y, w, h].map(Math.round)
  }
  if (c.kind === 'host') {
    const r = c.rect
    return [Math.min(Math.max(r.x, 0), W - r.width), Math.min(Math.max(r.y, 0), H - r.height), r.width, r.height]
  }
  return null
}

const results = []
const OUT = process.env.KIMOCHI_KDE_OUT ?? join(process.env.TMPDIR ?? '/tmp', 'kimochi-kde-popups')
mkdirSync(OUT, { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
for (const scale of scales) {
  const session = JSON.stringify({ scale, outputs })
  const marker = join(RIG, 'popups-session.json')
  const reuse =
    flag('--keep') && existsSync(join(RIG, 'ready')) && existsSync(marker) && readFileSync(marker, 'utf8') === session
  if (reuse) log(`session reused: scale ${scale}, ${outputs} output(s)`)
  else {
    log(`session: scale ${scale}, ${outputs} output(s)`)
    rig.up({ SCALE: scale, OUTPUTS: outputs })
    writeFileSync(marker, session)
  }
  const outs = JSON.parse(
    rig.js(
      `out(workspace.screens.map(o => ({name: o.name, x: o.geometry.x, y: o.geometry.y, width: o.geometry.width, height: o.geometry.height})))`
    )
  )
  const { width: W, height: H } = outs[0]
  for (const { label, bin } of builds) {
    log(`${label} @ ${scale}: starting Kimochi`)
    await startApp(bin)
    for (const c of cases(W, H)) {
      const before = invalidCount()
      const placedBefore = placed().length
      let call
      if (c.kind === 'card') call = await invoke('show_popover', c.args)
      else if (c.kind === 'card-hide') call = await invoke('hide_popover', { level: c.level })
      else if (c.kind === 'host') call = await invoke('popup_window', { rect: c.rect, visible: true })
      else call = await invoke('popup_window', { rect: null, visible: false })
      await sleep(c.kind.endsWith('hide') ? 400 : 900)
      const frames = panels(outs)
      const closed = invalidCount() - before
      const ok = await alive()
      const expect = expected(c, W, H, placedBefore)
      const near = (f) => expect && f.every((v, i) => Math.abs(v - expect[i]) <= 1)
      const shown = c.kind.endsWith('hide') ? frames.length === c.left : frames.some(near)
      const verdict = !ok ? 'WEDGED' : closed ? 'CLOSED' : shown ? 'ok' : 'MISSING'
      const row = { build: label, scale, case: c.name, verdict, call, closedByKwin: closed, alive: ok, expect, frames }
      if (flag('--shots') || verdict !== 'ok') {
        const name = `${stamp}-${label}-${scale}-${c.name.replace(/\W+/g, '_')}.png`
        mkdirSync(join(RIG, 'out'), { recursive: true })
        try {
          rig.shot(join(RIG, 'out', name))
          row.shot = join(OUT, name)
          copyFileSync(join(RIG, 'out', name), row.shot)
        } catch {
          // A screenshot is a nicety; the verdict stands without it.
        }
      }
      results.push(row)
      log(
        `${verdict.padEnd(7)} ${label} @${scale} ${c.name}${expect ? ` expect ${expect}` : ''} got ${JSON.stringify(frames)}${call === 'ok' ? '' : ` (${call})`}`
      )
      if (!ok) {
        log(`${label}: main thread wedged; restarting Kimochi for the next case`)
        await startApp(bin)
      }
    }
  }
}
if (mock) mock.kill()
const file = join(OUT, `${stamp}.json`)
writeFileSync(file, JSON.stringify(results, null, 1))
const bad = results.filter((r) => r.verdict !== 'ok')
console.log(`\n${results.length - bad.length}/${results.length} ok in ${secs()}  ${file}`)
for (const { label } of builds) {
  const mine = results.filter((r) => r.build === label)
  const verdicts = [...new Set(mine.filter((r) => r.verdict !== 'ok').map((r) => r.verdict))]
  console.log(
    `  ${label}: ${mine.filter((r) => r.verdict === 'ok').length}/${mine.length} ok${verdicts.length ? `  (${verdicts.join(', ')})` : ''}`
  )
}
process.exit(bad.length ? 1 : 0)
