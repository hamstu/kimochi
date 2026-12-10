/**
 * The docs screenshot stage. Reads one shot from ?shot=<JSON> (a resolved entry of
 * site-docs/shots/shots.config.mjs plus `theme` and `url`), frames the harness page in #app and
 * exposes `window.__stage` to the capture script (scripts/docs-screenshots.mjs):
 *
 *   await __stage.ready          the frame loaded and the shot's `ready` selector exists
 *   __stage.point(target)        a target's centre in page coordinates, for real CDP mouse input
 *   __stage.mark()               draws the shot's marks over the window
 *   __stage.clip()               the stage's box, for Page.captureScreenshot
 *
 * A target is a CSS selector, or { selector, text?, index?, pad? }: `text` keeps elements whose
 * text contains it, `index` picks one of the matches (default 0). Selectors run inside the frame.
 */
const shot = JSON.parse(new URLSearchParams(location.search).get('shot') ?? '{}')
const root = document.documentElement
root.dataset.theme = shot.theme ?? 'light'

const stage = document.getElementById('stage')
const win = document.getElementById('window')
const viewport = document.getElementById('viewport')
const frame = document.getElementById('app')
const marks = document.getElementById('marks')
const notes = document.getElementById('notes')
const badges = document.getElementById('badges')
const glows = document.getElementById('glows')

const [width, height] = shot.size ?? [900, 560]

// The social card: wordmark and tagline on the left, the app window running off the right edge.
if (shot.layout === 'og') {
  document.body.classList.add('og')
  stage.insertAdjacentHTML(
    'afterbegin',
    `<div class="og-copy"><div class="og-mark"><img src="/__shots/icon.svg" alt="" /><b>Kimochi</b>${shot.copy.mark ? `<span>${shot.copy.mark}</span>` : ''}</div>
     <h1>${shot.copy.title}</h1>
     <p>${shot.copy.lede}</p>
     <p class="og-url">${shot.copy.url}</p></div>`
  )
}
let crop = shot.crop ?? { x: 0, y: 0, width, height }
// `pad`: one number, or [top, right, bottom, left] to leave room for notes on one side.
let [padTop, padRight, padBottom, padLeft] =
  [shot.pad ?? 48].flat().length === 4 ? shot.pad : Array(4).fill(shot.pad ?? 48)
stage.style.padding = `${padTop}px ${padRight}px ${padBottom}px ${padLeft}px`

// What's new banners (scripts/whats-new-media.mjs): a fixed 16:9 canvas with a backdrop, the
// window centred on it (moved by `offset` [dx, dy]), notes free to sit in the margins.
if (shot.layout === 'banner') {
  document.body.classList.add('banner')
  const [cw, ch] = shot.canvas ?? [1280, 720]
  const [ox, oy] = shot.offset ?? [0, 0]
  const titlebar = shot.frame === 'titlebar' ? 30 : 0
  padLeft = Math.round((cw - crop.width) / 2 + ox)
  padTop = Math.round((ch - crop.height - titlebar) / 2 + oy)
  padRight = cw - padLeft - crop.width
  padBottom = ch - padTop - crop.height - titlebar
  stage.style.width = `${cw}px`
  stage.style.height = `${ch}px`
  stage.style.padding = `${padTop}px 0 0 ${padLeft}px`
  // `fade`: the sides where the crop cuts the window, which dissolve into the backdrop instead of
  // ending in a hard edge. The mask sits on a wrapper with room for the window's shadow.
  const fades = [shot.fade ?? []].flat()
  if (fades.length) {
    const room = 64
    const wrap = document.createElement('div')
    wrap.id = 'fade'
    wrap.style.padding = `${room}px`
    wrap.style.margin = `${-room}px`
    win.replaceWith(wrap)
    wrap.append(win)
    const ramp = shot.fadeLength ?? 140
    const to = { right: 'to right', bottom: 'to bottom', left: 'to left', top: 'to top' }
    const masks = fades.map(
      (side) => `linear-gradient(${to[side]}, #000 calc(100% - ${room + ramp}px), transparent calc(100% - ${room}px))`
    )
    wrap.style.maskImage = masks.join(', ')
    wrap.style.maskComposite = 'intersect'
  }
  if (shot.caption) {
    stage.insertAdjacentHTML('beforeend', `<div class="caption">${shot.caption}</div>`)
  }
}
if (shot.radius != null) win.style.setProperty('--radius', `${shot.radius}px`)
if (shot.frame === 'bare') win.classList.add('bare')
if (shot.frame === 'titlebar') {
  const bar = document.getElementById('titlebar')
  bar.hidden = false
  document.getElementById('title').textContent = shot.title ?? 'Kimochi'
}
viewport.style.width = `${crop.width}px`
viewport.style.height = `${crop.height}px`
frame.style.width = `${width}px`
frame.style.height = `${height}px`
frame.style.marginLeft = `${-crop.x}px`
frame.style.marginTop = `${-crop.y}px`

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function find(target) {
  const spec = typeof target === 'string' ? { selector: target } : target
  let doc = frame.contentDocument
  // `in`: a frame inside the page (an html shot that shows two windows), searched instead.
  if (spec.in) doc = doc?.querySelector(spec.in)?.contentDocument
  if (!doc) return null
  let found = [...doc.querySelectorAll(spec.selector)]
  if (spec.text) found = found.filter((el) => el.textContent?.includes(spec.text))
  return found[spec.index ?? 0] ?? null
}

/** Where a nested frame (`in`) sits in the page, so boxes inside it land in the right place. */
function inset(spec) {
  if (typeof spec !== 'object' || !spec.in) return { x: 0, y: 0 }
  const r = frame.contentDocument.querySelector(spec.in).getBoundingClientRect()
  return { x: r.left, y: r.top }
}

/** A target's box in window coordinates (the window's top-left is 0,0), padded. */
function box(target) {
  const el = find(target)
  if (!el) throw Error(`No element for ${JSON.stringify(target)}`)
  const r = el.getBoundingClientRect()
  const pad = typeof target === 'object' ? (target.pad ?? 0) : 0
  const top = document.getElementById('titlebar').hidden ? 0 : 30
  const at = inset(target)
  return {
    x: r.left + at.x - crop.x - pad,
    y: r.top + at.y - crop.y + top - pad,
    width: r.width + pad * 2,
    height: r.height + pad * 2
  }
}

async function waitFor(selector, timeout = 20000) {
  const deadline = Date.now() + timeout
  while (!find(selector)) {
    if (Date.now() > deadline) throw Error(`Timed out waiting for ${selector}`)
    await sleep(100)
  }
}

const ready = new Promise((resolve, reject) => {
  frame.addEventListener(
    'load',
    async () => {
      try {
        // Fonts first, so measured boxes do not shift after the shot is marked.
        await frame.contentDocument.fonts?.ready
        if (shot.ready) await waitFor(shot.ready)
        await sleep(shot.settle ?? 600)
        resolve(true)
      } catch (error) {
        reject(error)
      }
    },
    { once: true }
  )
  frame.src = shot.url
})

/** Shows only one element of the page (scrolled into view), as if it were the window. */
function clipTo(target) {
  // Of several matches, the biggest one on screen (the site keeps small copies for other layouts).
  const spec = typeof target === 'string' ? { selector: target } : target
  const area = (el) => el.getBoundingClientRect().width * el.getBoundingClientRect().height
  const el = [...frame.contentDocument.querySelectorAll(spec.selector)].sort((a, b) => area(b) - area(a))[0]
  el.scrollIntoView({ block: 'center', inline: 'center' })
  const r = el.getBoundingClientRect()
  // Rounded inwards, so a fractional edge never shows a sliver of the page behind it.
  const x = Math.ceil(r.left)
  const y = Math.ceil(r.top)
  crop = { x, y, width: Math.floor(r.right) - x, height: Math.floor(r.bottom) - y }
  viewport.style.width = `${crop.width}px`
  viewport.style.height = `${crop.height}px`
  frame.style.marginLeft = `${-crop.x}px`
  frame.style.marginTop = `${-crop.y}px`
}

function place(el, { x, y, width: w, height: h }) {
  el.style.left = `${x}px`
  el.style.top = `${y}px`
  if (w != null) el.style.width = `${w}px`
  if (h != null) el.style.height = `${h}px`
}

const CURSOR = `<svg class="cursor" viewBox="0 0 24 24"><path d="M5 2.5v17.2l4.4-4.1 2.9 6.6 2.9-1.3-2.9-6.5h6.1z" fill="#111" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>`

/** Where a note sits relative to its target's box, in stage coordinates. */
function notePosition(b, side, note, offset) {
  const gap = offset ?? 28
  const x = padLeft + b.x
  const y = padTop + b.y
  const cx = x + b.width / 2
  const cy = y + b.height / 2
  const w = note.offsetWidth
  const h = note.offsetHeight
  switch (side) {
    case 'left':
      return { x: x - gap - w, y: cy - h / 2, ax: x, ay: cy }
    case 'top':
      return { x: cx - w / 2, y: y - gap - h, ax: cx, ay: y }
    case 'bottom':
      return { x: cx - w / 2, y: y + b.height + gap, ax: cx, ay: y + b.height }
    default:
      return { x: x + b.width + gap, y: cy - h / 2, ax: x + b.width, ay: cy }
  }
}

/** A note: a label beside its target with a dashed leader ending in a dot on the target's edge. */
function drawNote(m, b, className = '') {
  const note = document.createElement('div')
  note.className = `note ${className}`.trim()
  if (m.n != null) {
    const n = document.createElement('span')
    n.className = 'n'
    n.textContent = String(m.n)
    note.append(n)
  }
  note.append(document.createTextNode(m.text))
  notes.append(note)
  const p = notePosition(b, m.side ?? 'right', note, m.offset)
  place(note, p)
  const fromX =
    m.side === 'left'
      ? p.x + note.offsetWidth
      : m.side === 'top' || m.side === 'bottom'
        ? p.x + note.offsetWidth / 2
        : p.x
  const fromY = m.side === 'top' ? p.y + note.offsetHeight : m.side === 'bottom' ? p.y : p.y + note.offsetHeight / 2
  const dx = p.ax - fromX
  const dy = p.ay - fromY
  const leader = document.createElement('div')
  leader.className = `leader ${className}`.trim()
  place(leader, { x: fromX, y: fromY, width: Math.hypot(dx, dy) })
  leader.style.transform = `rotate(${Math.atan2(dy, dx)}rad)`
  const dot = document.createElement('div')
  dot.className = `dot ${className}`.trim()
  place(dot, { x: p.ax, y: p.ay })
  notes.append(leader, dot)
  return [note, leader, dot]
}

/** A note's place without drawing it: its dot (ax, ay) and the end of its leader at the label (lx, ly). */
function measureNote(m) {
  const [note, leader, dot] = drawNote(m, box(m.target))
  const geometry = {
    text: m.text,
    side: m.side ?? 'right',
    ax: parseFloat(dot.style.left),
    ay: parseFloat(dot.style.top),
    lx: parseFloat(leader.style.left),
    ly: parseFloat(leader.style.top)
  }
  note.remove()
  leader.remove()
  dot.remove()
  return geometry
}

/**
 * `live`: notes are not drawn but measured, for a viewer that draws them itself at a steady text size
 * (the app's What's new): each note's dot (ax, ay) and the end of its leader at the label (lx, ly), in
 * stage pixels. Returns them with the window's box, which is what a small banner zooms in on.
 */
function mark({ live = false } = {}) {
  const live_notes = []
  for (const m of shot.marks ?? []) {
    if (live && m.type === 'note') {
      live_notes.push(measureNote(m))
      continue
    }
    const b = box(m.target)
    const radius = `${m.radius ?? 8}px`
    if (m.type === 'glow' || m.type === 'focus') {
      if (m.type === 'focus' || m.dim) {
        const dim = document.createElement('div')
        dim.className = 'focus'
        dim.style.setProperty('--r', radius)
        // A number: how dark the rest of the window goes (a spotlight), instead of the theme's.
        if (typeof m.dim === 'number') dim.style.setProperty('--dim', `rgb(8 9 14 / ${m.dim})`)
        place(dim, b)
        marks.append(dim)
      }
      if (m.type === 'glow' || m.glow !== false) {
        const glow = document.createElement('div')
        glow.className = 'glow'
        glow.style.setProperty('--r', radius)
        place(glow, b)
        glows.append(glow)
      }
    } else if (m.type === 'badge') {
      const badge = document.createElement('div')
      badge.className = 'badge'
      badge.textContent = String(m.n)
      const at = m.at ?? 'top-left'
      const [dx, dy] = m.nudge ?? [0, 0]
      place(badge, {
        x: (at.endsWith('right') ? b.x + b.width : b.x) + dx,
        y: (at.startsWith('bottom') ? b.y + b.height : b.y) + dy
      })
      badges.append(badge)
    } else if (m.type === 'note') {
      drawNote(m, b)
    } else if (m.type === 'cursor') {
      marks.insertAdjacentHTML('beforeend', CURSOR)
      const cursor = marks.lastElementChild
      place(cursor, { x: b.x + b.width * (m.fx ?? 0.5) - 4, y: b.y + b.height * (m.fy ?? 0.6) - 2 })
    }
  }
  return { notes: live_notes, window: { x: padLeft, y: padTop, width: crop.width, height: crop.height } }
}

/** A target's centre in page coordinates (the stage page, which the frame sits inside). */
function point(target) {
  const b = box(target)
  const w = win.getBoundingClientRect()
  return { x: w.left + b.x + b.width / 2, y: w.top + b.y + b.height / 2 }
}

function clip() {
  const r = stage.getBoundingClientRect()
  return { x: r.left, y: r.top, width: Math.ceil(r.width), height: Math.ceil(r.height) }
}

/**
 * Opens a target's context menu. Chrome's headless input does not raise `contextmenu` from CDP
 * mouse presses, so the event is dispatched where a right-click would land.
 */
function contextMenu(target) {
  const el = find(target)
  const r = el.getBoundingClientRect()
  const init = {
    bubbles: true,
    cancelable: true,
    button: 2,
    buttons: 2,
    clientX: r.left + 40,
    clientY: r.top + r.height / 2
  }
  el.dispatchEvent(new frame.contentWindow.PointerEvent('pointerdown', { ...init, pointerType: 'mouse' }))
  el.dispatchEvent(new frame.contentWindow.MouseEvent('contextmenu', init))
}

/** Runs `code` (a function body) inside the frame, for setup the harness has no parameter for. */
function run(code) {
  return new frame.contentWindow.Function(code)()
}

/**
 * Videos (scripts/whats-new-media.mjs): a pointer that glides to a target before the real input
 * lands there, since a headless browser draws none, and a ripple where it presses.
 */
let pointer = null
async function cursorTo(target, ms = 650) {
  const b = box(target)
  const fx = typeof target === 'object' ? (target.fx ?? 0.5) : 0.5
  const fy = typeof target === 'object' ? (target.fy ?? 0.55) : 0.55
  const x = padLeft + b.x + b.width * fx - 4
  const y = padTop + b.y + b.height * fy - 2
  if (!pointer) {
    notes.insertAdjacentHTML('beforeend', CURSOR)
    pointer = notes.lastElementChild
    pointer.classList.add('live')
    const [sx, sy] = shot.cursorFrom ?? [x + 120, y + 90]
    pointer.style.transform = `translate(${sx}px, ${sy}px)`
    await sleep(30)
  }
  pointer.style.transitionDuration = `${ms}ms`
  pointer.style.transform = `translate(${x}px, ${y}px)`
  await sleep(ms)
}
function press() {
  if (!pointer) return
  const ripple = document.createElement('div')
  ripple.className = 'ripple'
  const m = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(pointer.style.transform)
  place(ripple, { x: Number(m?.[1] ?? 0) + 4, y: Number(m?.[2] ?? 0) + 2 })
  notes.append(ripple)
  pointer.classList.add('down')
  setTimeout(() => pointer?.classList.remove('down'), 160)
  setTimeout(() => ripple.remove(), 700)
}
function hideCursor() {
  if (pointer) pointer.style.opacity = '0'
}

/**
 * Films (scripts/whats-new-media.mjs renders them a frame at a time on virtual time): the script
 * sets the pointer and the camera for every frame, and adds notes and glows as the story needs.
 * Stage coordinates throughout: the camera scales #stage from its top-left corner.
 */
function stageBox(target) {
  const b = box(target)
  return { x: padLeft + b.x, y: padTop + b.y, width: b.width, height: b.height }
}
let filmPointer = null
function filmCursor(x, y, down = false, hidden = false) {
  if (!filmPointer) {
    notes.insertAdjacentHTML('beforeend', CURSOR)
    filmPointer = notes.lastElementChild
    filmPointer.classList.add('film')
  }
  filmPointer.style.transform = `translate(${x - 4}px, ${y - 2}px) scale(${down ? 0.84 : 1})`
  filmPointer.style.opacity = hidden ? '0' : '1'
}
function filmCamera(s, tx, ty) {
  stage.style.transformOrigin = '0 0'
  stage.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`
}
function filmRipple(x, y) {
  const ripple = document.createElement('div')
  ripple.className = 'ripple'
  place(ripple, { x, y })
  notes.append(ripple)
  setTimeout(() => ripple.remove(), 700)
}
const filmMarks = []
function filmNote(m) {
  filmMarks.push(...drawNote(m, box(m.target), 'appear'))
}
function filmGlow(target, radius = 10) {
  const b = box(target)
  const glow = document.createElement('div')
  glow.className = 'glow appear'
  glow.style.setProperty('--r', `${radius}px`)
  place(glow, b)
  glows.append(glow)
  filmMarks.push(glow)
}
function filmClear() {
  for (const el of filmMarks.splice(0)) {
    el.classList.add('vanish')
    setTimeout(() => el.remove(), 600)
  }
}

window.__stage = {
  ready,
  point,
  mark,
  clip,
  run,
  waitFor,
  clipTo,
  contextMenu,
  cursorTo,
  press,
  hideCursor,
  stageBox,
  filmCursor,
  filmCamera,
  filmRipple,
  filmNote,
  measureNote,
  filmGlow,
  filmClear
}
