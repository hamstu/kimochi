/* eslint @typescript-eslint/explicit-function-return-type: "off" -- Plain JS runtime glue. */
/**
 * The region editor: draw a box on the screen, adjust it, confirm it. One implementation for both
 * callers — "Select region" on a screen source and Quick Shot — which differ only in what they do
 * with the rectangle afterwards. It is a DOM helper with no framework and no backend calls: it
 * returns a rectangle and nothing else.
 *
 * ## Interaction
 *
 * Drag to draw. The frame and its size readout follow the pointer; the readout lives in the frame's
 * thick bottom edge (the "foot"), which flips above the box near the bottom of the display and
 * slides left near its right side, so it is always on screen. Letting go does not commit: the box
 * becomes editable — drag inside or on the foot to move it, drag an edge or corner to resize, the
 * arrow keys nudge it — and Return, a double-click inside, or the foot's confirm button commits.
 * Escape cancels at any point. Dragging outside an existing box starts a new one. A caller can
 * forward its own trigger with `shortcutPressed` (Quick Shot's shortcut pressed again): it cancels
 * while there is no box and confirms once there is.
 *
 * ## Limits and a picture
 *
 * `area` limits drawing, moving and resizing to one rectangle of the surface (a window's bounds),
 * and presses outside it do nothing. `initial` opens with an existing box, ready to adjust.
 * `picture` dims everything and shows an image at that rectangle — a recent screenshot of the
 * window being edited, refreshed with `setPicture`, crossfading — so the window stands out even
 * when other windows cover it.
 *
 * While drawing, holding Space moves the box with the pointer instead of resizing it; letting go
 * carries on drawing from where the box now is.
 *
 * Any size of box is kept — it can be adjusted afterwards — except a plain click, which draws
 * nothing.
 *
 * ## Touch and controller
 *
 * Touch draws, moves and resizes like a mouse; `touch` makes the handles, grab zones and buttons
 * big enough for a finger (a touch press always grabs generously). With `pad` (the confirm and
 * cancel buttons' names), a controller can do it all: the caller passes the sticks to `sticks()`,
 * and the first push switches to stick mode — the left stick moves the box's top-left corner and
 * the right stick its bottom-right, each marked with crosshairs — and a bar along the bottom says
 * which button saves and which cancels (and can be tapped). A box drawn by touch or mouse leaves
 * stick mode until a stick moves again.
 *
 * ## A drag whose pointer goes quiet
 *
 * On Windows the press that starts a drag reaches the overlay from the native mouse hook, and the
 * moves from the webview. The webview's mouse moves can stop mid-drag: a pen in range, or a touch,
 * is a pointer of its own and takes over its input. A caller that tracks the pointer natively
 * feeds `dragAt`; once the gesture's own pointer has been silent for `QUIET_MS`, those samples move
 * the box instead, until the pointer speaks again or the button is released.
 *
 * `onTrace` (optional) receives a record of each gesture: where it began and ended, which pointer
 * drove it, how many of its moves came from the pointer or from `dragAt`, and how many events
 * from other pointers it ignored. It is for diagnostics; the editor works the same without it.
 *
 * Until a box exists, a small bubble rides just above the cursor saying what to do. It follows the
 * container's own pointer events, and `pointerAt` for callers that track the pointer themselves (a
 * non-key panel sees no hover events). Drawing hides it.
 *
 * The frame sits *outside* the selected area, so it never covers what is being chosen.
 *
 * ## Coordinates
 *
 * Everything here is in points, never pixels: CSS points inside the window, desktop points outside.
 * There is no `devicePixelRatio` anywhere in this file; converting points to capture pixels needs
 * the display's `scale_factor` (capture pixels per desktop point: the Retina backing scale on
 * macOS, the DPI scale on Windows), which only the caller knows.
 *
 * ## Two call shapes
 *
 *     await selectRegion(container)    // -> {x, y, width, height} in this window's CSS pixels, or
 *                                      //    null. Mounts into `container`. Never rejects.
 *     await selectRegion({ bounds })   // -> {local, desktop, bounds}, or null. `bounds` is the
 *                                      //    display in desktop points, so `desktop` is filled in.
 *
 * ## Click-through
 *
 * The overlay is click-through except where it publishes interactive rectangles to the native side.
 * A caller that publishes its own full-display region needs nothing here; otherwise pass
 * `onHitRects` with the bounds form and publish what it reports (the display while active, empty
 * once the run ends).
 */

import { padGlyphHtml } from './pad-layout.js'

const Z_INDEX_OVERLAY = 6000

/** How long a drag's own pointer must be silent before `dragAt` samples move the box. */
const QUIET_MS = 120

const now = () => globalThis.performance?.now() ?? Date.now()

/** A box needs some size in both axes: a plain click draws nothing. */
const MINIMUM_DRAG = 1

/** The cursor bubble: its gap above the cursor, and how quickly it catches up (per second). */
const BUBBLE_GAP = 16
const BUBBLE_SPEED = 45
/** How long live DOM pointer moves keep async polled pointer samples from fighting the bubble. */
const DOM_POINTER_GRACE_MS = 150

const nextFrame = (callback) => globalThis.requestAnimationFrame?.(callback) ?? setTimeout(callback, 16)
const cancelFrame = (id) => (globalThis.cancelAnimationFrame ? globalThis.cancelAnimationFrame(id) : clearTimeout(id))

/** Frame geometry, in points: the ring around the box and the thick edge holding the controls. */
const RING = 4
const FOOT = 28
/** How far from an edge a press still grabs it. */
const GRAB = 8
/** The same for a finger, and the foot's height when the editor is touch-sized. */
const TOUCH_GRAB = 22
const TOUCH_FOOT = 40
/** A stick moves a corner at this many points per second, from a light push to a full one. */
const STICK_MIN = 50
const STICK_MAX = 800
/** In stick mode the corners stay at least this far apart, so the box never flips. */
const STICK_GAP = 16
/** Below this a stick is at rest. */
const STICK_DEADZONE = 0.2

const THEMES = {
  dark: {
    accent: '#5b7bf0',
    tint: 'rgba(91, 123, 240, 0.10)',
    lift: '0 10px 28px rgba(0, 0, 0, 0.45)',
    highlight: 'rgba(255, 255, 255, 0.38)',
    shade: 'rgba(0, 0, 0, 0.45)',
    hint: 'rgba(24, 25, 27, 0.94)',
    hintText: '#edeef0',
    hintEdge: 'rgba(255, 255, 255, 0.1)',
    keyBg: 'rgba(255, 255, 255, 0.1)',
    keyEdge: 'rgba(255, 255, 255, 0.22)'
  },
  light: {
    accent: '#3e63dd',
    tint: 'rgba(62, 99, 221, 0.08)',
    lift: '0 10px 28px rgba(0, 0, 0, 0.22)',
    highlight: 'rgba(255, 255, 255, 0.5)',
    shade: 'rgba(0, 0, 0, 0.3)',
    hint: 'rgba(255, 255, 255, 0.97)',
    hintText: '#1c2024',
    hintEdge: 'rgba(0, 0, 0, 0.1)',
    keyBg: 'rgba(0, 0, 0, 0.04)',
    keyEdge: 'rgba(0, 0, 0, 0.18)'
  }
}

/**
 * The box's colour per `accent`: blue (the theme's own, the OCR crop) or green (the Anki crop;
 * Radix green 9 on dark, green 10 on light, the app's `--k-ok` family). Overrides the theme's
 * `accent` and `tint`.
 */
const ACCENTS = {
  blue: { dark: null, light: null },
  green: {
    dark: { accent: '#30a46c', tint: 'rgba(48, 164, 108, 0.12)' },
    light: { accent: '#2b9a66', tint: 'rgba(43, 154, 102, 0.10)' }
  }
}

/** Space between the foot's title and its readout. */
const TITLE_GAP = 10

const MONO = 'ui-monospace, "SF Mono", Menlo, monospace'
const UI = 'system-ui, -apple-system, sans-serif'

const CURSORS = {
  l: 'ew-resize',
  r: 'ew-resize',
  t: 'ns-resize',
  b: 'ns-resize',
  tl: 'nwse-resize',
  br: 'nwse-resize',
  tr: 'nesw-resize',
  bl: 'nesw-resize',
  move: 'move',
  outside: 'crosshair'
}

function assign(element, styles) {
  Object.assign(element.style, styles)
  return element
}

function rectangleFrom(start, end) {
  return {
    x: Math.round(Math.min(start.x, end.x)),
    y: Math.round(Math.min(start.y, end.y)),
    width: Math.round(Math.abs(end.x - start.x)),
    height: Math.round(Math.abs(end.y - start.y))
  }
}

/** A box edge's whole-point offset from its area's corner; the box never starts before the corner. */
export const areaOffset = (edge, corner) => Math.max(0, Math.round(edge - corner))

function roundRect(rect) {
  const x = Math.round(rect.x)
  const y = Math.round(rect.y)
  return {
    ...rect,
    x,
    y,
    width: Math.round(rect.x + rect.width) - x,
    height: Math.round(rect.y + rect.height) - y
  }
}

function isRect(value) {
  return (
    value && [value.x, value.y, value.width, value.height].every(Number.isFinite) && value.width > 0 && value.height > 0
  )
}

const bigEnough = (rect) => isRect(rect) && rect.width >= MINIMUM_DRAG && rect.height >= MINIMUM_DRAG

/**
 * How long after the editor opens a press of the shortcut that opened it is ignored. Every native
 * trigger already reports one press per physical press (none passes on auto-repeat), so this only
 * guards against the opening press arriving twice or a held trigger bouncing.
 */
export const SHORTCUT_SETTLE_MS = 300

/**
 * What a press of the shortcut that opened the editor does while it is up (Quick Shot): with no
 * box worth confirming it cancels, as Escape does; with one it confirms, as Return does. Mid-drag
 * it does nothing: the box is still being shaped, and letting go and pressing again confirms it.
 *
 * @param {{running: boolean, dragging: boolean, box: boolean, openFor: number}} editor `openFor`
 *   is how long it has been up, in milliseconds.
 * @returns {'cancel' | 'confirm' | 'ignore'}
 */
export function shortcutPressOutcome({ running, dragging, box, openFor }) {
  if (!running || dragging || !(openFor >= SHORTCUT_SETTLE_MS)) return 'ignore'
  return box ? 'confirm' : 'cancel'
}

function systemTheme() {
  try {
    return globalThis.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
  } catch {
    return 'dark'
  }
}

/**
 * Which part of `rect` a point is on: an edge or corner (`l`, `tr`, ...), `move` inside, or
 * `outside`.
 */
function zoneOf(point, rect, grab = GRAB) {
  const within = (value, low, high) => value >= low - grab && value <= high + grab
  if (!within(point.x, rect.x, rect.x + rect.width)) return 'outside'
  if (!within(point.y, rect.y, rect.y + rect.height)) return 'outside'
  const near = (value, edge) => Math.abs(value - edge) <= grab
  const vertical = near(point.y, rect.y) ? 't' : near(point.y, rect.y + rect.height) ? 'b' : ''
  const horizontal = near(point.x, rect.x) ? 'l' : near(point.x, rect.x + rect.width) ? 'r' : ''
  return vertical + horizontal || 'move'
}

/** How far a stick at `value` (-1..1) moves a corner in `seconds`. */
export function stickTravel(value, seconds) {
  const magnitude = Math.abs(value)
  if (magnitude < STICK_DEADZONE) return 0
  const t = Math.min(1, (magnitude - STICK_DEADZONE) / (1 - STICK_DEADZONE))
  return Math.sign(value) * (STICK_MIN + (STICK_MAX - STICK_MIN) * t * t) * seconds
}

/**
 * One editor. A single instance may be started repeatedly; only one run is active at a time, and
 * starting again cancels the previous run rather than stacking surfaces.
 */
export class RegionSelect {
  /**
   * @param {{onHitRects?: Function, container?: HTMLElement, cancelOnMisclick?: boolean,
   *   confirmLabel?: string, alternateLabel?: string, theme?: 'light' | 'dark', area?: object,
   *   initial?: object, picture?: object, accent?: 'blue' | 'green', title?: string}} options
   *   `area`, `initial` and `picture` are rectangles in surface points; see above.
   *   `alternateLabel` adds a second, outlined confirm button left of the primary one; the
   *   result's `action` says which committed it (`primary` for Return and a double-click too).
   *   `accent` colours the box (blue by default; green for the Anki crop area), and `title` names
   *   it at the start of the foot, shown only while the foot has room for it. `touch` sizes it
   *   for a finger; `pad` ({confirm, cancel} button names) turns on the controller bar and
   *   `sticks()` (see the top of this file).
   */
  constructor({
    onHitRects,
    container,
    cancelOnMisclick = false,
    confirmLabel = 'Confirm',
    alternateLabel = null,
    theme,
    area = null,
    initial = null,
    picture = null,
    accent = 'blue',
    title = null,
    touch = false,
    pad = null,
    onTrace = null
  } = {}) {
    this._touch = Boolean(touch)
    this._pad = pad && typeof pad === 'object' ? { confirm: pad.confirm ?? 'A', cancel: pad.cancel ?? 'B' } : null
    this._foot = this._touch ? TOUCH_FOOT : FOOT
    this._sticks = { left: { x: 0, y: 0 }, right: { x: 0, y: 0 } }
    this._stickMode = false
    this._stickFrame = 0
    this._stickAt = 0
    this._accent = ACCENTS[accent] ? accent : 'blue'
    this._title = typeof title === 'string' && title.trim() ? title.trim() : null
    this._area = isRect(area) ? { ...area } : null
    this._initial = isRect(initial) ? { ...initial } : null
    this._picture = isRect(picture) ? { ...picture } : null
    this._pictureUrl = null
    this._pristine = false
    this._pointer = null
    this._domPointerAt = -Infinity
    this._bubble = null
    this._bubbleAt = 0
    this._bubbleShowing = false
    this._hintSize = null
    this._frame = 0
    this._onHitRects = onHitRects
    this._onTrace = typeof onTrace === 'function' ? onTrace : null
    this._mount = container ?? null
    this._cancelOnMisclick = cancelOnMisclick
    this._confirmLabel = confirmLabel
    this._alternateLabel = alternateLabel
    this._theme = theme
    this._bounds = null
    this._container = null
    this._els = null
    this._rect = null
    this._editing = false
    this._gesture = null
    this._settle = null
    this._startedAt = 0
    this._detach = []
  }

  /** True while the editor is on screen. */
  get active() {
    return this._container !== null
  }

  /** True while a box is being drawn, moved or resized: callers hold off background work. */
  get dragging() {
    return this._gesture !== null
  }

  /** True while the box is still the `initial` one (or `reset`'s), untouched. */
  get pristine() {
    return this.active && this._pristine && !this._gesture
  }

  /**
   * Start over with `initial` (or no box), as if just opened: for a caller that moved the surface
   * to another display, where the old box means nothing. `area`, when given, replaces the limits
   * too (`null` lifts them): another display can show a different part of the source.
   */
  reset(initial = null, { area } = {}) {
    if (!this._els) return
    if (area !== undefined) this._area = isRect(area) ? { ...area } : null
    this._gesture = null
    this._rect = isRect(initial) ? this._clampMove({ ...initial }) : null
    this._editing = this._rect !== null
    this._pristine = this._rect !== null
    this._draw()
  }

  /**
   * Show `url` in the picture rectangle, fading in over the previous image. The image is decoded
   * before it is added, off the main thread where the engine allows: a full-size screenshot
   * decoded in place would stall a drag in progress.
   */
  async setPicture(url) {
    const els = this._els
    if (!els?.stage || !url || url === this._pictureUrl) return
    this._pictureUrl = url
    const image = assign(document.createElement('img'), {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      opacity: '0',
      transition: 'opacity 500ms ease-out'
    })
    image.alt = ''
    image.draggable = false
    image.decoding = 'async'
    image.src = url
    try {
      await image.decode()
    } catch {
      return
    }
    // Superseded or closed while decoding.
    if (this._els !== els || this._pictureUrl !== url) return
    els.stage.append(image)
    // Two paints at opacity 0 first, or the fade would be skipped.
    nextFrame(() =>
      nextFrame(() => {
        image.style.opacity = '1'
        setTimeout(() => {
          for (const old of [...els.stage.children]) if (old !== image) old.remove()
        }, 560)
      })
    )
  }

  /** True while there is no box and nothing being dragged: the cursor bubble is up. */
  get idle() {
    return this.active && !this._rect && !this._gesture
  }

  /**
   * Where the pointer is, in this surface's points, or null when it is off the surface. For
   * callers that track the pointer natively; the surface's own pointer events also feed this.
   * `snap` moves the bubble there at once instead of easing (after the surface itself moved).
   * `polled` marks a slower async native sample, ignored while live DOM pointer moves are active
   * on this surface so polling never pulls the bubble backwards or flickers it.
   */
  pointerAt(point, { snap = false, polled = false } = {}) {
    if (!this._els) return
    if (snap) {
      this._domPointerAt = -Infinity
      this._bubble = null
    } else if (polled && now() - this._domPointerAt < DOM_POINTER_GRACE_MS) {
      return
    }
    this._pointer = point && Number.isFinite(point.x) && Number.isFinite(point.y) ? point : null
    this._drawBubble()
  }

  /**
   * The controller's sticks, each `{x, y}` from -1 to 1 with y positive up, sent whenever they
   * change (a stick held still need not be resent). The first push away from rest starts stick
   * mode, with the box opened at `initial`, or the middle half of the surface.
   */
  sticks(left, right) {
    if (!this._els) return
    const read = (stick) => ({
      x: Number.isFinite(stick?.x) ? stick.x : 0,
      y: Number.isFinite(stick?.y) ? stick.y : 0
    })
    this._sticks = { left: read(left), right: read(right) }
    const moving = [this._sticks.left, this._sticks.right].some(
      (stick) => Math.hypot(stick.x, stick.y) >= STICK_DEADZONE
    )
    if (!moving || this._gesture) return
    if (!this._stickMode) {
      if (!this._rect) {
        const limits = this._limits()
        this._rect = this._clampMove(
          this._initial ?? {
            x: limits.x + Math.round(limits.width / 4),
            y: limits.y + Math.round(limits.height / 4),
            width: Math.round(limits.width / 2),
            height: Math.round(limits.height / 2)
          }
        )
      }
      this._stickMode = true
      this._editing = true
      this._pristine = false
      this._draw()
    }
    if (!this._stickFrame) {
      this._stickAt = 0
      this._stickFrame = nextFrame((time) => this._stepSticks(time))
    }
  }

  /** True while the sticks are moving the box's corners. */
  get stickMode() {
    return this.active && this._stickMode
  }

  _stepSticks(time) {
    this._stickFrame = 0
    if (!this._els || !this._stickMode || this._gesture || !this._rect) return
    const now = Number.isFinite(time) ? time : performance.now()
    // The first frame only starts the clock; a long gap (a stalled frame) moves no further than
    // a tenth of a second would.
    const seconds = this._stickAt ? Math.min(0.1, (now - this._stickAt) / 1000) : 0
    this._stickAt = now
    const { left, right } = this._sticks
    const limits = this._limits()
    const clamp = (value, low, high) => Math.min(Math.max(value, low), high)
    const { x, y, width, height } = this._rect
    // The top-left corner stops short of where the bottom-right was, and the bottom-right short
    // of where the top-left now is: pushed together, they meet and stay on the surface.
    const x0 = clamp(x + stickTravel(left.x, seconds), limits.x, x + width - STICK_GAP)
    const y0 = clamp(y - stickTravel(left.y, seconds), limits.y, y + height - STICK_GAP)
    const x1 = clamp(x + width + stickTravel(right.x, seconds), x0 + STICK_GAP, limits.x + limits.width)
    const y1 = clamp(y + height - stickTravel(right.y, seconds), y0 + STICK_GAP, limits.y + limits.height)
    // Whole points on screen, with the fraction kept so a light push still creeps.
    this._rect = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
    this._draw()
    const moving = [left, right].some((stick) => Math.hypot(stick.x, stick.y) >= STICK_DEADZONE)
    if (moving) this._stickFrame = nextFrame((t) => this._stepSticks(t))
  }

  /** The current box in overlay-local points, or null. */
  get rect() {
    return this._rect ? roundRect(this._rect) : null
  }

  /**
   * Interactive rectangles in DESKTOP points, for the native click-through hit test.
   * Empty when inactive, so the caller can publish this value in both directions.
   */
  get hitRects() {
    if (!this._bounds || !this.active) return []
    const { x, y, width, height } = this._bounds
    return [{ x, y, width, height }]
  }

  /**
   * Runs the editor.
   *
   * @param {{bounds?: {x:number,y:number,width:number,height:number}, signal?: AbortSignal,
   *   container?: HTMLElement}} options `bounds` is the display this overlay covers, in desktop
   *   points.
   * @returns {Promise<{local: object, desktop: object|null, bounds: object|null} | null>}
   */
  start({ bounds, signal, container } = {}) {
    if (bounds !== undefined && !isRect(bounds)) {
      return Promise.reject(new Error('Region selection needs the display bounds it covers.'))
    }
    if (container) this._mount = container
    // A second start supersedes the first; the earlier caller is told it was cancelled.
    this.cancel()

    this._bounds = bounds ? { ...bounds } : null
    this._rect = null
    this._editing = false
    this._pristine = false
    this._startedAt = performance.now()
    this._render()
    if (this._initial) this.reset(this._initial)
    this._publishHitRects()

    return new Promise((resolve) => {
      this._settle = (result) => {
        this._settle = null
        this._teardown()
        resolve(result)
      }

      if (signal) {
        if (signal.aborted) return this._settle(null)
        this._listen(signal, 'abort', () => this._settle?.(null))
      }

      this._listen(document, 'keydown', (event) => this._key(event))
      this._listen(document, 'keyup', (event) => this._keyUp(event))
      this._listen(this._container, 'pointerdown', (event) => this._begin(event))
      this._listen(this._container, 'pointermove', (event) => this._update(event))
      this._listen(this._container, 'pointerup', (event) => this._finish(event))
      this._listen(this._container, 'pointerleave', () => {
        this._domPointerAt = -Infinity
        if (!this._gesture) this.pointerAt(null)
      })
      this._listen(this._container, 'pointercancel', (event) => this._abandon(event))
      this._listen(this._container, 'lostpointercapture', (event) => this._abandon(event))
      this._listen(this._container, 'dblclick', (event) => {
        if (this._editing && zoneOf(this._point(event), this._rect) === 'move') this.confirm()
      })
    })
  }

  /**
   * Commits the current box, if there is one worth committing.
   * @param {'primary' | 'alternate'} [action] which confirm button committed it
   */
  confirm(action = 'primary') {
    if (!this._settle || !this._editing || !bigEnough(this._rect)) return
    const local = roundRect(this._rect)
    this._settle(
      this._bounds
        ? {
            action,
            local,
            desktop: {
              x: local.x + this._bounds.x,
              y: local.y + this._bounds.y,
              width: local.width,
              height: local.height
            },
            bounds: { ...this._bounds }
          }
        : { action, local, desktop: null, bounds: null }
    )
  }

  /**
   * The shortcut that opened the editor was pressed again: cancel or confirm through the same
   * paths as Escape and Return, as `shortcutPressOutcome` decides. Returns what it did.
   */
  shortcutPressed(now = performance.now()) {
    const outcome = shortcutPressOutcome({
      running: Boolean(this._settle),
      dragging: this.dragging,
      box: this._editing && bigEnough(this._rect),
      openFor: now - this._startedAt
    })
    if (outcome === 'confirm') this.confirm()
    else if (outcome === 'cancel') this.cancel()
    return outcome
  }

  /** Cancels a running editor; its promise resolves with null. Safe to call when inactive. */
  cancel() {
    this._settle?.(null)
  }

  /** Removes everything this instance put in the document. Safe to call more than once. */
  destroy() {
    this.cancel()
    this._teardown()
  }

  // ---------------------------------------------------------------- input

  _listen(target, type, handler, options) {
    target.addEventListener(type, handler, options)
    this._detach.push(() => target.removeEventListener(type, handler, options))
  }

  _point(event) {
    // The surface covers the window exactly, so client coordinates are overlay-local points.
    const rect = this._container.getBoundingClientRect()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }

  /** How near an edge a press grabs it: generous for a finger, or everywhere when touch-sized. */
  _grab(event) {
    return this._touch || event?.pointerType === 'touch' ? TOUCH_GRAB : GRAB
  }

  _leaveStickMode() {
    if (!this._stickMode) return
    this._stickMode = false
    cancelFrame(this._stickFrame)
    this._stickFrame = 0
    if (this._rect) this._rect = roundRect(this._rect)
  }

  _viewport() {
    const rect = this._container.getBoundingClientRect()
    return { width: rect.width ?? Infinity, height: rect.height ?? Infinity }
  }

  _key(event) {
    if (event.key === ' ') {
      event.preventDefault()
      // Held while drawing: the box moves with the pointer until Space is let go.
      if (this._gesture?.kind === 'draw') {
        this._gesture.spacing = true
        this._container.style.cursor = 'move'
      }
    } else if (event.key === 'Escape') {
      event.preventDefault()
      this._settle?.(null)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      this.confirm()
    } else if (this._editing && !this._gesture && event.key.startsWith('Arrow')) {
      event.preventDefault()
      this._pristine = false
      const step = event.shiftKey ? 10 : 1
      const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
      const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
      this._rect = this._clampMove({ ...this._rect, x: this._rect.x + dx, y: this._rect.y + dy })
      this._draw()
    }
  }

  _keyUp(event) {
    if (event.key !== ' ') return
    event.preventDefault()
    if (this._gesture?.kind === 'draw') {
      this._gesture.spacing = false
      this._container.style.cursor = CURSORS.outside
    }
  }

  _begin(event) {
    if (event.button !== 0 || this._gesture) return
    event.preventDefault()
    const point = this._point(event)
    const zone = this._editing ? zoneOf(point, this._rect, this._grab(event)) : 'outside'
    // Outside the area there is nothing to select.
    if (zone === 'outside' && !this._inArea(point)) return
    this._pristine = false
    this._leaveStickMode()
    this._container.setPointerCapture(event.pointerId)
    if (zone === 'outside') {
      this._editing = false
      this._rect = null
      this._gesture = this._newGesture(event, { kind: 'draw', start: point })
    } else {
      this._gesture = this._newGesture(event, {
        kind: zone === 'move' ? 'move' : 'resize',
        edges: zone,
        start: point,
        from: { ...this._rect }
      })
    }
    this._draw()
  }

  /** A gesture owned by `event`'s pointer, with the bookkeeping `dragAt` and `onTrace` use. */
  _newGesture(event, fields) {
    const gesture = {
      ...fields,
      pointerId: event.pointerId,
      pointerType: event.pointerType || 'mouse',
      movedAt: now(),
      began: now(),
      moves: 0,
      nativeMoves: 0,
      ignored: {}
    }
    this._trace('gesture-begin', {
      kind: gesture.kind,
      edges: gesture.edges,
      start: gesture.start,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      isPrimary: event.isPrimary,
      isTrusted: event.isTrusted
    })
    return gesture
  }

  _trace(type, fields) {
    if (!this._onTrace) return
    try {
      this._onTrace({ type, ...fields })
    } catch {
      // Diagnostics never break the editor.
    }
  }

  /** The foot's own background is a handle for moving the box; its edge still resizes. */
  _beginMove(event) {
    if (event.button !== 0 || this._gesture || !this._editing) return
    // Over the box's edge (the handles draw above the foot), let the surface start a resize.
    if (zoneOf(this._point(event), this._rect, this._grab(event)) !== 'outside') return
    this._pristine = false
    this._leaveStickMode()
    event.preventDefault()
    event.stopPropagation()
    this._container.setPointerCapture(event.pointerId)
    this._gesture = this._newGesture(event, {
      kind: 'move',
      start: this._point(event),
      from: { ...this._rect }
    })
  }

  _update(event) {
    const gesture = this._gesture
    if (!gesture) {
      const point = this._point(event)
      this._domPointerAt = now()
      this.pointerAt(point)
      const zone = this._editing ? zoneOf(point, this._rect, this._grab(event)) : 'outside'
      this._container.style.cursor = zone === 'outside' && !this._inArea(point) ? 'default' : CURSORS[zone]
      return
    }
    if (gesture.pointerId !== event.pointerId) {
      // Another pointer (a pen in range, a finger, a synthetic feed): counted, never followed.
      const key = `${event.pointerType || '?'}${event.isTrusted === false ? '-synthetic' : ''}`
      gesture.ignored[key] = (gesture.ignored[key] ?? 0) + 1
      return
    }
    gesture.movedAt = now()
    gesture.moves++
    this._drag(gesture, this._clampPoint(this._point(event)))
  }

  /**
   * The drag's pointer as sampled natively (overlay-local points), for when the webview stops
   * reporting it. Moves the box only while the gesture's own pointer has been silent for
   * `QUIET_MS`, and only for a mouse gesture: a pen or finger drag is the webview's own. Returns
   * whether the sample was used.
   */
  dragAt(point) {
    const gesture = this._gesture
    if (!gesture || gesture.pointerType !== 'mouse') return false
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return false
    if (now() - gesture.movedAt < QUIET_MS) return false
    gesture.nativeMoves++
    this._drag(gesture, this._clampPoint(point))
    return true
  }

  /** Moves the box for `gesture` to the (clamped) pointer `point`. */
  _drag(gesture, point) {
    if (gesture.kind === 'draw') {
      // With Space held the start travels with the pointer, so the whole box moves.
      if (gesture.spacing && gesture.last) {
        gesture.start = this._clampPoint({
          x: gesture.start.x + point.x - gesture.last.x,
          y: gesture.start.y + point.y - gesture.last.y
        })
      }
      gesture.last = point
      this._rect = rectangleFrom(gesture.start, point)
    } else if (gesture.kind === 'move') {
      const { from, start } = gesture
      this._rect = this._clampMove({
        ...from,
        x: from.x + point.x - start.x,
        y: from.y + point.y - start.y
      })
    } else {
      const { from, edges } = gesture
      let left = from.x
      let top = from.y
      let right = from.x + from.width
      let bottom = from.y + from.height
      if (edges.includes('l')) left = point.x
      if (edges.includes('r')) right = point.x
      if (edges.includes('t')) top = point.y
      if (edges.includes('b')) bottom = point.y
      // Dragging an edge past its opposite flips the box rather than inverting it.
      this._rect = rectangleFrom({ x: left, y: top }, { x: right, y: bottom })
    }
    this._draw()
  }

  _finish(event) {
    const gesture = this._gesture
    if (gesture?.pointerId !== event.pointerId) return
    this._gesture = null
    if (this._container.hasPointerCapture(event.pointerId)) {
      this._container.releasePointerCapture(event.pointerId)
    }
    if (gesture.kind === 'draw') {
      this._rect = rectangleFrom(gesture.start, this._clampPoint(this._point(event)))
    }
    this._trace('gesture-end', {
      kind: gesture.kind,
      start: gesture.start,
      end: this._point(event),
      rect: this._rect,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      isTrusted: event.isTrusted,
      ms: Math.round(now() - gesture.began),
      moves: gesture.moves,
      nativeMoves: gesture.nativeMoves,
      ignored: gesture.ignored
    })
    // An edit that collapses the box to nothing is undone; the box stays as it was.
    if (gesture.kind !== 'draw' && !bigEnough(this._rect)) {
      this._rect = gesture.from
      this._draw()
      return
    }
    // A click without a drag draws nothing: stay open for another attempt, bubble back at the
    // cursor.
    if (!bigEnough(this._rect)) {
      this._rect = null
      this._editing = false
      this._pointer = this._point(event)
      this._bubble = null
      this._draw()
      if (this._cancelOnMisclick) this._settle?.(null)
      return
    }
    this._editing = true
    this._draw()
  }

  _abandon(event) {
    const gesture = this._gesture
    if (gesture?.pointerId !== event.pointerId) return
    this._gesture = null
    this._trace('gesture-abandoned', {
      kind: gesture.kind,
      reason: event.type,
      start: gesture.start,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      moves: gesture.moves,
      nativeMoves: gesture.nativeMoves,
      ignored: gesture.ignored
    })
    if (gesture.kind === 'draw') {
      this._rect = null
      this._editing = false
    } else {
      this._rect = gesture.from
    }
    this._draw()
  }

  /** The rectangle boxes must stay inside: the area, or the whole surface. */
  _limits() {
    if (this._area) return this._area
    const { width, height } = this._viewport()
    return { x: 0, y: 0, width, height }
  }

  _inArea(point) {
    const { x, y, width, height } = this._limits()
    return point.x >= x && point.y >= y && point.x <= x + width && point.y <= y + height
  }

  _clampPoint(point) {
    const { x, y, width, height } = this._limits()
    return {
      x: Math.min(Math.max(point.x, x), x + width),
      y: Math.min(Math.max(point.y, y), y + height)
    }
  }

  _clampMove(rect) {
    const { x, y, width, height } = this._limits()
    const w = Math.min(rect.width, width)
    const h = Math.min(rect.height, height)
    return {
      ...rect,
      width: w,
      height: h,
      x: Math.round(Math.min(Math.max(rect.x, x), Math.max(x, x + width - w))),
      y: Math.round(Math.min(Math.max(rect.y, y), Math.max(y, y + height - h)))
    }
  }

  // ---------------------------------------------------------------- drawing

  _draw() {
    const els = this._els
    if (!els) return
    const rect = this._rect
    this._drawBubble()
    this._drawPad()
    if (!isRect(rect)) {
      els.frame.style.display = 'none'
      els.foot.style.display = 'none'
      els.grips.style.display = 'none'
      return
    }

    const viewport = this._viewport()
    // The foot goes under the box, above it when there is no room below, and inside the box's
    // bottom edge when the box fills the display's height.
    const below = rect.y + rect.height + this._foot <= viewport.height
    const above = !below && rect.y - this._foot >= 0
    const place = below ? 'below' : above ? 'above' : 'inside'

    assign(els.frame, {
      display: 'block',
      left: `${rect.x - RING}px`,
      top: `${rect.y - (place === 'above' ? this._foot : RING)}px`,
      width: `${rect.width + RING * 2}px`,
      height: `${rect.height + RING + (place === 'inside' ? RING : this._foot)}px`,
      borderTopWidth: `${place === 'above' ? this._foot : RING}px`,
      borderBottomWidth: `${place === 'below' ? this._foot : RING}px`
    })
    // The bevel spans the whole frame, thick edge included.
    assign(els.bevel, {
      top: `-${place === 'above' ? this._foot : RING}px`,
      bottom: `-${place === 'below' ? this._foot : RING}px`
    })

    const editing = this._editing && !this._gesture
    const shown = roundRect(rect)
    els.size.textContent = `${shown.width} × ${shown.height}`
    // Within an area (a window), the position counts from its corner. A window's corner can be a
    // fractional point (125%: 430.4) while the box snaps to whole points, so the offset is whole too.
    const corner = this._area ?? { x: 0, y: 0 }
    els.origin.textContent = `${areaOffset(shown.x, corner.x)}, ${areaOffset(shown.y, corner.y)}`
    // The controller bar has its own Cancel and Save.
    els.actions.style.display = this._editing && !this._pad ? 'flex' : 'none'
    this._fitTitle(rect.width + RING * 2)
    assign(els.grips, {
      display: editing ? 'block' : 'none',
      left: `${rect.x}px`,
      top: `${rect.y}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`
    })

    const frameLeft = rect.x - RING
    const frameWidth = rect.width + RING * 2
    assign(els.foot, {
      display: 'flex',
      minWidth: `${frameWidth}px`,
      top: `${place === 'below' ? rect.y + rect.height : place === 'above' ? rect.y - this._foot : rect.y + rect.height - this._foot}px`,
      borderRadius: place === 'below' ? '0 0 6px 6px' : place === 'above' ? '6px 6px 0 0' : '6px'
    })
    // Wider than the box (a small selection) and out of room on the right: hang it from the
    // box's right edge instead of its left, so it stays attached and on the display.
    const footWidth = Math.max(els.foot.offsetWidth || 0, frameWidth)
    const left =
      frameLeft + footWidth > viewport.width ? Math.max(0, frameLeft + frameWidth - footWidth) : Math.max(0, frameLeft)
    els.foot.style.left = `${left}px`
  }

  /**
   * Controller mode's parts: crosshairs through the two corners the sticks move (stick mode only),
   * and the bar saying what each button does, at the bottom unless the box is down there.
   */
  _drawPad() {
    const els = this._els
    if (!els?.bar) return
    const rect = this._rect
    const crosshairs = this._stickMode && isRect(rect)
    for (const [cross, x, y] of [
      [els.crossTopLeft, rect?.x, rect?.y],
      [els.crossBottomRight, rect ? rect.x + rect.width : 0, rect ? rect.y + rect.height : 0]
    ]) {
      cross.style.display = crosshairs ? 'block' : 'none'
      if (crosshairs) cross.style.transform = `translate3d(${x}px, ${y}px, 0)`
    }
    const boxed = isRect(rect) && this._editing
    els.barStart.style.display = boxed ? 'none' : ''
    els.barSticks.style.display = boxed ? '' : 'none'
    els.barSave.style.display = boxed ? '' : 'none'
    const viewport = this._viewport()
    const low = isRect(rect) && rect.y + rect.height + this._foot + 72 > viewport.height
    assign(els.bar, low ? { top: '16px', bottom: 'auto' } : { top: 'auto', bottom: '16px' })
  }

  /**
   * Show the title only when it fits in the foot without widening it past the frame: measure the
   * foot's own content without it, and add the title's width.
   */
  _fitTitle(frameWidth) {
    const els = this._els
    if (!els?.title) return
    els.title.style.display = 'none'
    els.foot.style.minWidth = '0px'
    els.foot.style.display = 'flex'
    const without = els.foot.offsetWidth || 0
    els.title.style.display = ''
    const titleWidth = els.title.offsetWidth || 0
    const fits = without > 0 && titleWidth > 0 && without + titleWidth + TITLE_GAP <= frameWidth
    els.title.style.display = fits ? '' : 'none'
  }

  /**
   * The cursor bubble: shown while idle with the pointer on the surface, centred just above the
   * cursor (below it near the top edge), kept inside the surface, and eased toward the cursor so it
   * glides rather than jumps.
   */
  _drawBubble() {
    const els = this._els
    if (!els) return
    // In controller mode the button bar already says how to start and how to cancel; a second,
    // keyboard-only hint ("esc to cancel") following a touch or the trackpad read as two modes.
    const showing = this.idle && this._pointer !== null && !this._pad
    if (!showing) {
      if (this._bubbleShowing) {
        this._bubbleShowing = false
        els.hint.style.opacity = '0'
        els.hint.style.scale = '0.92'
      }
      if (this._frame) {
        cancelFrame(this._frame)
        this._frame = 0
      }
      this._bubble = null
      this._bubbleAt = 0
      return
    }
    // Position the bubble before fading it in, so it never flashes at the top-left corner.
    if (this._bubble === null) {
      const target = this._bubbleTarget()
      this._bubble = target
      els.hint.style.transform = `translate3d(${target.x}px, ${target.y}px, 0)`
    }
    if (!this._bubbleShowing) {
      this._bubbleShowing = true
      els.hint.style.opacity = '1'
      els.hint.style.scale = '1'
    }
    if (!this._frame) {
      this._bubbleAt = 0
      this._frame = nextFrame((time) => this._stepBubble(time))
    }
  }

  _bubbleTarget() {
    const { width, height } = this._viewport()
    if (!this._hintSize) {
      const box = this._els.hint
      const w = box.offsetWidth || 0
      const h = box.offsetHeight || 0
      if (w > 0 && h > 0) this._hintSize = { w, h }
    }
    const { w, h } = this._hintSize ?? { w: 0, h: 0 }
    const { x, y } = this._pointer
    const below = y - BUBBLE_GAP - h < 4
    return {
      x: Math.min(Math.max(x - w / 2, 4), Math.max(4, width - w - 4)),
      y: Math.min(below ? y + BUBBLE_GAP + 12 : y - BUBBLE_GAP - h, Math.max(4, height - h - 4))
    }
  }

  _stepBubble(time) {
    this._frame = 0
    const els = this._els
    if (!els || !this._pointer || !this.idle) return
    const current = Number.isFinite(time) ? time : now()
    // Frame-rate-independent catch-up: tight and fluid across 60 Hz, 120 Hz and slower sessions.
    const dt = this._bubbleAt ? Math.min(0.05, Math.max(0.001, (current - this._bubbleAt) / 1000)) : 1 / 60
    this._bubbleAt = current
    const ease = 1 - Math.exp(-dt * BUBBLE_SPEED)
    const target = this._bubbleTarget()
    const from = this._bubble ?? target
    const next = {
      x: from.x + (target.x - from.x) * ease,
      y: from.y + (target.y - from.y) * ease
    }
    const settled = Math.abs(target.x - next.x) < 0.3 && Math.abs(target.y - next.y) < 0.3
    this._bubble = settled ? target : next
    els.hint.style.transform = `translate3d(${this._bubble.x}px, ${this._bubble.y}px, 0)`
    if (!settled) this._frame = nextFrame((t) => this._stepBubble(t))
  }

  _render() {
    const themeName = THEMES[this._theme] ? this._theme : systemTheme()
    const theme = { ...THEMES[themeName], ...(ACCENTS[this._accent][themeName] ?? {}) }
    const container = assign(document.createElement('div'), {
      position: 'fixed',
      inset: '0',
      backgroundColor: 'transparent',
      zIndex: String(Z_INDEX_OVERLAY),
      cursor: 'crosshair',
      touchAction: 'none',
      userSelect: 'none',
      webkitUserSelect: 'none'
    })
    container.dataset.kimochiRegionSelect = 'true'

    // The picture: everything dimmed, and the image of what is being edited at its own place.
    let shade = null
    let stage = null
    if (this._picture) {
      shade = assign(document.createElement('div'), {
        position: 'absolute',
        inset: '0',
        backgroundColor: 'rgba(0, 0, 0, 0.62)',
        pointerEvents: 'none',
        opacity: '0',
        transition: 'opacity 200ms ease-out'
      })
      const { x, y, width, height } = this._picture
      stage = assign(document.createElement('div'), {
        position: 'absolute',
        left: `${x}px`,
        top: `${y}px`,
        width: `${width}px`,
        height: `${height}px`,
        overflow: 'hidden',
        borderRadius: '10px',
        backgroundColor: 'rgba(0, 0, 0, 0.35)',
        boxShadow: '0 0 0 1px rgba(255, 255, 255, 0.14), 0 24px 64px rgba(0, 0, 0, 0.55)',
        pointerEvents: 'none',
        opacity: '0',
        transform: 'scale(0.985)',
        transition: 'opacity 220ms ease-out, transform 260ms cubic-bezier(0.16, 1, 0.3, 1)'
      })
      nextFrame(() =>
        nextFrame(() => {
          shade.style.opacity = '1'
          stage.style.opacity = '1'
          stage.style.transform = 'none'
        })
      )
    }

    // The ring: the box's border, drawn outside the selected area. Its inner 1px line is the
    // shadow side of a raised edge; the bevel child carries the lit top and shaded bottom.
    const frame = assign(document.createElement('div'), {
      position: 'absolute',
      display: 'none',
      boxSizing: 'border-box',
      border: `${RING}px solid ${theme.accent}`,
      borderRadius: '6px',
      backgroundColor: theme.tint,
      backgroundClip: 'padding-box',
      boxShadow: `inset 0 0 0 1px ${theme.shade}, ${theme.lift}`,
      pointerEvents: 'none'
    })
    const bevel = assign(document.createElement('div'), {
      position: 'absolute',
      left: `-${RING}px`,
      right: `-${RING}px`,
      borderRadius: '6px',
      boxShadow: `inset 0 1px 0 ${theme.highlight}, inset 0 -1px 0 ${theme.shade}`,
      pointerEvents: 'none'
    })
    frame.append(bevel)

    // Resize handles at the corners and edge midpoints, on a layer of their own over the box so
    // the foot cannot cover the ones on the edge it borders.
    const grips = assign(document.createElement('div'), {
      position: 'absolute',
      display: 'none',
      pointerEvents: 'none'
    })
    const handles = []
    for (const [x, y] of [
      [0, 0],
      [50, 0],
      [100, 0],
      [0, 50],
      [100, 50],
      [0, 100],
      [50, 100],
      [100, 100]
    ]) {
      const half = this._touch ? 9 : 5
      const handle = assign(document.createElement('div'), {
        position: 'absolute',
        left: `calc(${x}% - ${half}px)`,
        top: `calc(${y}% - ${half}px)`,
        width: `${half * 2}px`,
        height: `${half * 2}px`,
        boxSizing: 'border-box',
        borderRadius: '3px',
        backgroundColor: '#fff',
        border: `2px solid ${theme.accent}`,
        boxShadow: `0 1px 2px ${theme.shade}`,
        pointerEvents: 'none'
      })
      handles.push(handle)
      grips.append(handle)
    }

    // The foot: the frame's thick edge, holding the readout and the controls.
    const foot = assign(document.createElement('div'), {
      position: 'absolute',
      display: 'none',
      alignItems: 'center',
      gap: '10px',
      boxSizing: 'border-box',
      height: `${this._foot}px`,
      padding: `0 ${RING + 4}px`,
      backgroundColor: theme.accent,
      boxShadow: `inset 0 -1px 0 ${theme.shade}, ${theme.lift}`,
      color: '#fff',
      font: `500 11px/1 ${MONO}`,
      whiteSpace: 'nowrap',
      cursor: 'move'
    })
    // What the box is ("Anki crop area"), when the caller names it; `_fitTitle` hides it when the
    // foot is too narrow.
    const title = this._title
      ? assign(document.createElement('span'), { font: `600 11px/1 ${UI}`, opacity: '0.92' })
      : null
    if (title) {
      title.textContent = this._title
      title.dataset.regionTitle = 'true'
    }
    const size = assign(document.createElement('span'), { fontWeight: '600' })
    const origin = assign(document.createElement('span'), { opacity: '0.7' })
    const spacer = assign(document.createElement('span'), { flex: '1' })
    const actions = assign(document.createElement('span'), {
      display: 'none',
      alignItems: 'center',
      gap: '4px',
      marginLeft: '6px'
    })
    // `style`: primary (filled white), outline (the alternate confirm) or quiet (Esc).
    const button = (label, style, onPress) => {
      const element = assign(document.createElement('button'), {
        height: this._touch ? '30px' : '20px',
        padding: this._touch ? '0 12px' : '0 8px',
        border: '0',
        borderRadius: '4px',
        font: `600 ${this._touch ? 13 : 11}px/1 ${UI}`,
        color: style === 'primary' ? theme.accent : '#fff',
        backgroundColor:
          style === 'primary' ? '#fff' : style === 'outline' ? 'transparent' : 'rgba(255, 255, 255, 0.16)',
        boxShadow:
          style === 'primary'
            ? `0 1px 0 ${theme.shade}`
            : style === 'outline'
              ? 'inset 0 0 0 1px rgba(255, 255, 255, 0.7)'
              : 'none',
        cursor: 'pointer'
      })
      element.type = 'button'
      element.textContent = label
      // Presses on a control are not the start of a drag.
      element.addEventListener('pointerdown', (event) => event.stopPropagation())
      element.addEventListener('click', (event) => {
        event.stopPropagation()
        onPress()
      })
      return element
    }
    actions.append(
      button(this._touch ? 'Cancel' : 'Esc', 'quiet', () => this.cancel()),
      ...(this._alternateLabel ? [button(this._alternateLabel, 'outline', () => this.confirm('alternate'))] : []),
      button(this._touch ? this._confirmLabel : `${this._confirmLabel} ⏎`, 'primary', () => this.confirm())
    )
    foot.append(...(title ? [title] : []), size, origin, spacer, actions)
    foot.addEventListener('pointerdown', (event) => this._beginMove(event))

    // The cursor bubble. Positioned by transform from the top-left; fades and scales in place.
    const hint = assign(document.createElement('div'), {
      position: 'fixed',
      left: '0',
      top: '0',
      display: 'flex',
      alignItems: 'center',
      gap: '6px',
      padding: '6px 9px 6px 11px',
      borderRadius: '8px',
      backgroundColor: theme.hint,
      color: theme.hintText,
      boxShadow: `0 0 0 1px ${theme.hintEdge}, ${theme.lift}`,
      font: `500 12px/16px ${UI}`,
      whiteSpace: 'nowrap',
      pointerEvents: 'none',
      opacity: '0',
      scale: '0.92',
      transformOrigin: '50% 100%',
      transition: 'opacity 140ms ease-out, scale 180ms cubic-bezier(0.16, 1, 0.3, 1)',
      willChange: 'transform'
    })
    const message = document.createElement('span')
    message.textContent = 'Drag to select an area'
    const divider = assign(document.createElement('span'), {
      width: '1px',
      height: '12px',
      margin: '0 3px',
      backgroundColor: theme.hintEdge
    })
    // Escape drawn as a key cap: a raised face with a heavier bottom edge.
    const key = assign(document.createElement('kbd'), {
      display: 'inline-flex',
      alignItems: 'center',
      height: '18px',
      padding: '0 5px',
      boxSizing: 'border-box',
      borderRadius: '4px',
      backgroundColor: theme.keyBg,
      boxShadow: `inset 0 0 0 1px ${theme.keyEdge}, inset 0 -1.5px 0 ${theme.keyEdge}`,
      font: `600 10px/1 ${UI}`,
      letterSpacing: '0.02em'
    })
    key.textContent = 'esc'
    const cancel = assign(document.createElement('span'), { opacity: '0.7' })
    cancel.textContent = 'to cancel'
    hint.append(message, divider, key, cancel)

    const pad = this._pad ? this._renderPad(theme) : {}

    if (shade) container.append(shade, stage)
    // The crosshairs go under the box, so they never cross its handles.
    container.append(...(pad.under ?? []), frame, foot, grips, hint, ...(pad.parts ?? []))
    ;(this._mount ?? document.body).append(container)
    this._container = container
    this._els = { frame, bevel, foot, title, size, origin, actions, grips, hint, message, stage, ...pad.els }
    this._drawPad()
    this._drawBubble()
  }

  /** Controller mode's crosshairs and button bar (see `_drawPad`). */
  _renderPad(theme) {
    const line = (styles) =>
      assign(document.createElement('div'), {
        position: 'absolute',
        backgroundColor: theme.accent,
        opacity: '0.55',
        pointerEvents: 'none',
        ...styles
      })
    // A crosshair: lines across the whole surface through its corner, and a ring on the corner
    // naming the stick that moves it.
    const crosshair = (stick, labelAt) => {
      const cross = assign(document.createElement('div'), {
        position: 'absolute',
        left: '0',
        top: '0',
        width: '0',
        height: '0',
        display: 'none',
        pointerEvents: 'none',
        willChange: 'transform'
      })
      const ring = assign(document.createElement('div'), {
        position: 'absolute',
        left: '-11px',
        top: '-11px',
        width: '22px',
        height: '22px',
        boxSizing: 'border-box',
        borderRadius: '50%',
        border: `2px solid ${theme.accent}`,
        backgroundColor: 'rgba(255, 255, 255, 0.9)',
        boxShadow: `0 1px 3px ${theme.shade}`
      })
      const label = assign(document.createElement('div'), {
        position: 'absolute',
        ...labelAt,
        padding: '3px 6px',
        borderRadius: '5px',
        backgroundColor: theme.accent,
        color: '#fff',
        font: `600 12px/1 ${UI}`,
        whiteSpace: 'nowrap'
      })
      label.textContent = stick
      cross.append(
        line({ left: '-100vw', top: '-0.5px', width: '200vw', height: '1px' }),
        line({ top: '-100vh', left: '-0.5px', height: '200vh', width: '1px' }),
        ring,
        label
      )
      return cross
    }
    // Labels inside the box, so they stay on screen whatever the corner's place.
    const crossTopLeft = crosshair('Left stick', { left: '16px', top: '16px' })
    const crossBottomRight = crosshair('Right stick', { right: '16px', bottom: '16px' })

    // The bar: what to do, and the two buttons, which a finger can tap too.
    const bar = assign(document.createElement('div'), {
      position: 'fixed',
      left: '50%',
      bottom: '16px',
      transform: 'translateX(-50%)',
      display: 'flex',
      alignItems: 'center',
      gap: '14px',
      padding: '8px 8px 8px 16px',
      borderRadius: '12px',
      backgroundColor: theme.hint,
      color: theme.hintText,
      boxShadow: `0 0 0 1px ${theme.hintEdge}, ${theme.lift}`,
      font: `500 14px/20px ${UI}`,
      whiteSpace: 'nowrap'
    })
    // A controller button drawn as a round cap.
    const cap = (name) => {
      const element = assign(document.createElement('span'), {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        minWidth: '24px',
        height: '24px',
        padding: '0 6px',
        boxSizing: 'border-box',
        borderRadius: '12px',
        backgroundColor: theme.keyBg,
        boxShadow: `inset 0 0 0 1px ${theme.keyEdge}, inset 0 -1.5px 0 ${theme.keyEdge}`,
        font: `700 12px/1 ${UI}`
      })
      element.innerHTML = padGlyphHtml(name)
      return element
    }
    const barStart = document.createElement('span')
    barStart.textContent = 'Drag on the screen, or move a stick to start'
    const barSticks = assign(document.createElement('span'), { opacity: '0.8' })
    barSticks.textContent = 'Sticks move the corners'
    const barButton = (name, label, onPress, primary) => {
      const element = assign(document.createElement('button'), {
        display: 'inline-flex',
        alignItems: 'center',
        gap: '8px',
        height: '40px',
        padding: '0 14px 0 8px',
        border: '0',
        borderRadius: '8px',
        font: `600 14px/1 ${UI}`,
        color: primary ? '#fff' : theme.hintText,
        backgroundColor: primary ? theme.accent : 'transparent',
        boxShadow: primary ? 'none' : `inset 0 0 0 1px ${theme.hintEdge}`,
        cursor: 'pointer'
      })
      element.type = 'button'
      const text = document.createElement('span')
      text.textContent = label
      element.append(cap(name), text)
      element.addEventListener('pointerdown', (event) => event.stopPropagation())
      element.addEventListener('click', (event) => {
        event.stopPropagation()
        onPress()
      })
      return element
    }
    const barCancel = barButton(this._pad.cancel, 'Cancel', () => this.cancel(), false)
    const barSave = barButton(this._pad.confirm, this._confirmLabel, () => this.confirm(), true)
    bar.append(barStart, barSticks, barCancel, barSave)
    bar.dataset.regionPadBar = 'true'
    return {
      under: [crossTopLeft, crossBottomRight],
      parts: [bar],
      els: { crossTopLeft, crossBottomRight, bar, barStart, barSticks, barSave }
    }
  }

  _publishHitRects() {
    this._onHitRects?.(this.hitRects)
  }

  _teardown() {
    for (const detach of this._detach.splice(0)) detach()
    this._gesture = null
    this._editing = false
    this._rect = null
    cancelFrame(this._frame)
    this._frame = 0
    cancelFrame(this._stickFrame)
    this._stickFrame = 0
    this._stickMode = false
    this._pointer = null
    this._domPointerAt = -Infinity
    this._bubble = null
    this._bubbleAt = 0
    this._bubbleShowing = false
    this._hintSize = null
    this._pictureUrl = null
    this._pristine = false
    this._container?.remove()
    this._container = null
    this._els = null
    // Publish the empty set before forgetting the bounds, so the caller can restore click-through.
    this._publishHitRects()
    this._bounds = null
  }
}

/**
 * One-shot editor run, in either call shape.
 *
 * Given an element: mounts into it and resolves with `{x, y, width, height}` in this window's CSS
 * pixels, or null. It never rejects and never stays pending — a caller holding a full-display hit
 * region for the duration can release it in a `finally` without risk of the overlay swallowing
 * every click.
 *
 * Given options with `bounds`: resolves with `{local, desktop, bounds}`, or null.
 *
 * @param {HTMLElement | {bounds?: object, container?: HTMLElement, signal?: AbortSignal,
 *   onHitRects?: Function, cancelOnMisclick?: boolean, confirmLabel?: string,
 *   theme?: 'light'|'dark'}} target
 * @param {{confirmLabel?: string, theme?: 'light'|'dark', signal?: AbortSignal}} [options]
 *   Extra options for the element form.
 */
export async function selectRegion(target = {}, options = {}) {
  const element = typeof target === 'object' && 'nodeType' in target ? target : null
  const settings = element ? { ...options, container: element } : target
  const selector = new RegionSelect(settings)
  try {
    const result = await selector.start(settings)
    if (!element) return result
    return result ? result.local : null
  } catch (error) {
    // The element form promises never to reject: a caller releasing its hit region in a `finally`
    // must not have to guard against a throw here.
    if (!element) throw error
    console.error('[region-select] selection failed:', error)
    return null
  } finally {
    selector.destroy()
  }
}

export default { RegionSelect, selectRegion, stickTravel, shortcutPressOutcome, MINIMUM_DRAG, SHORTCUT_SETTLE_MS }
