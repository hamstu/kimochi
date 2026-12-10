/**
 * What's new, the tour: one release's slides (ui/whats-new.ts) as a banner carousel. Each slide is a
 * 16:9 picture or looping video front and centre with a tag, title and a few lines under it; arrows
 * appear over the banner on hover, and dots in the dialog's footer (WhatsNewDots) show where you are.
 * Every slide is the same size, so moving between them never makes the dialog jump. The text is
 * bundled, the media loads from the docs site: until it arrives the banner shimmers, and if it cannot
 * (offline) a quiet placeholder stands in and the text still reads. Used by WhatsNewDialog.tsx.
 *
 * Videos are muted, chromeless and loop; they start once they can play through, over their still,
 * and never play when the system asks for reduced motion (the still shows instead).
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type JSX, type MouseEvent } from 'react'
import { marked } from 'marked'
import { ArrowUpRight, ChevronLeft, ChevronRight, ImageOff, Sparkles } from 'lucide-react'
import { open as openUrl } from '@tauri-apps/plugin-shell'
import { cn } from '@kit'
import { displayHtml } from '@texthooker/lib/html'
import {
  PLATFORM_LABELS,
  imageSrcSet,
  imageVariant,
  layoutFile,
  mediaUrl,
  widthFor,
  type WhatsNewLayout,
  type WhatsNewRelease,
  type WhatsNewSlide
} from '@ui/whats-new'
import { WHATS_NEW_MEDIA_BASE } from '../bridge/whatsNew'
import './whats-new-tour.css'

const html = (markdown: string): string => displayHtml(marked.parse(markdown, { async: false, gfm: true }))
const inlineHtml = (markdown: string): string => displayHtml(marked.parseInline(markdown, { async: false, gfm: true }))

/** A link in the text opens in the browser; following it would navigate this window away. */
function openLinksOutside(event: MouseEvent<HTMLElement>): void {
  const link = (event.target as HTMLElement).closest('a[href]')
  if (!link) return
  event.preventDefault()
  const href = link.getAttribute('href') ?? ''
  if (/^https?:\/\//i.test(href)) void openUrl(href).catch(() => undefined)
}

/**
 * The browser preview's stand-ins for a slow or absent network (`?wnmedia=slow|offline`), so the
 * studio can show the loading and offline states. Never set in the app.
 */
const PREVIEW_MEDIA = new URLSearchParams(location.search).get('wnmedia')

const reducedMotion = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches

type MediaState = 'loading' | 'ready' | 'failed'

/**
 * A still: its full-size URL, its srcset and the width it is drawn at, so the browser picks a file
 * near that size (scaling 1920 pixels down to a dialog's width reads as jagged).
 */
interface Still {
  src: string
  srcSet: string
  sizes: string
}
const SIZES = '(min-width: 72rem) 58rem, 80vw'

function stillOf(slide: WhatsNewSlide | undefined, release: WhatsNewRelease): Still | null {
  if (!slide?.image || PREVIEW_MEDIA === 'offline') return null
  return {
    src: mediaUrl(slide.image, release.slug, WHATS_NEW_MEDIA_BASE),
    srcSet: imageSrcSet(slide.image, release.slug, WHATS_NEW_MEDIA_BASE),
    sizes: SIZES
  }
}

/** Loads a still the way the <img> will (same srcset and sizes, so the same file). */
function loadStill(still: Still): HTMLImageElement {
  const img = new Image()
  img.decoding = 'async'
  if (still.srcSet) {
    img.sizes = still.sizes
    img.srcset = still.srcSet
  }
  img.src = still.src
  return img
}

function useImage(still: Still | null): MediaState {
  // Keyed by URL, so a new picture reads as loading without an effect resetting state.
  const src = still?.src ?? null
  const srcSet = still?.srcSet ?? ''
  const [result, setResult] = useState<{ src: string | null; state: MediaState }>({ src: null, state: 'loading' })
  useEffect(() => {
    if (!src) return
    let live = true
    const settle = (state: MediaState): void => {
      const apply = (): void => {
        if (live) setResult({ src, state })
      }
      if (PREVIEW_MEDIA === 'slow') setTimeout(apply, 2500)
      else apply()
    }
    const img = loadStill({ src, srcSet, sizes: SIZES })
    img.onload = () => settle('ready')
    img.onerror = () => settle('failed')
    return () => {
      live = false
    }
  }, [src, srcSet])
  if (!src) return 'failed'
  return result.src === src ? result.state : 'loading'
}

/** Warms the browser's cache with the pictures of the slides either side of the current one. */
function usePreload(stills: (Still | null)[]): void {
  const key = stills.map((s) => (s ? `${s.src} ${s.srcSet}` : '')).join('|')
  useEffect(() => {
    for (const entry of key.split('|')) {
      const [src, ...set] = entry.split(' ')
      if (src) loadStill({ src, srcSet: set.join(' '), sizes: SIZES })
    }
  }, [key])
}

/** The arrows over the banner: shown on hover (and to the keyboard), each only where there is more. */
function Arrows({ index, count, go }: { index: number; count: number; go: (i: number) => void }): JSX.Element {
  return (
    <>
      {index > 0 && (
        <button type="button" className="wn-arrow wn-arrow-prev" aria-label="Previous" onClick={() => go(index - 1)}>
          <ChevronLeft />
        </button>
      )}
      {index < count - 1 && (
        <button type="button" className="wn-arrow wn-arrow-next" aria-label="Next" onClick={() => go(index + 1)}>
          <ChevronRight />
        </button>
      )}
    </>
  )
}

/** The banner's size, as it changes (the dialog follows the window). */
function useSize(): [(el: HTMLDivElement | null) => void, { w: number; h: number } | null] {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  const observer = useRef<ResizeObserver | null>(null)
  const ref = useCallback((el: HTMLDivElement | null) => {
    observer.current?.disconnect()
    observer.current = null
    if (!el) return
    const measure = (): void => {
      const r = el.getBoundingClientRect()
      setSize((s) => (s && s.w === r.width && s.h === r.height ? s : { w: r.width, h: r.height }))
    }
    measure()
    observer.current = new ResizeObserver(measure)
    observer.current.observe(el)
  }, [])
  return [ref, size]
}

/** A slide's notes and focus (<id>.json beside its picture, if the slide has one), fetched once per file. */
const layouts = new Map<string, Promise<WhatsNewLayout | null>>()
function useLayout(slide: WhatsNewSlide, release: WhatsNewRelease): WhatsNewLayout | null | undefined {
  const file = slide.image ? layoutFile(slide.image) : null
  const url = file && PREVIEW_MEDIA !== 'offline' ? mediaUrl(file, release.slug, WHATS_NEW_MEDIA_BASE) : null
  const [result, setResult] = useState<{ url: string; layout: WhatsNewLayout | null } | null>(null)
  useEffect(() => {
    if (!url) return
    let live = true
    let pending = layouts.get(url)
    if (!pending) {
      pending = fetch(url)
        .then((r) => (r.ok ? (r.json() as Promise<WhatsNewLayout>) : null))
        .catch(() => null)
      layouts.set(url, pending)
    }
    void pending.then((layout) => {
      if (live) setResult({ url, layout })
    })
    return () => {
      live = false
    }
  }, [url])
  if (!url) return null
  return result?.url === url ? result.layout : undefined
}

/**
 * A video's notes, shown as it plays: each from its `from` to its `to` second. Until it plays, the
 * still stands in, so the notes are the poster's moment's. Re-renders only when the set changes.
 */
function useTimedNotes(layout: WhatsNewLayout | null, video: HTMLVideoElement | null): boolean[] | null {
  const timed = layout?.notes.some((n) => n.from != null) ?? false
  const at = useCallback(
    (t: number): boolean[] => layout?.notes.map((n) => t >= (n.from ?? 0) && t < (n.to ?? Infinity)) ?? [],
    [layout]
  )
  const [now, setNow] = useState<{ key: string; shown: boolean[] } | null>(null)
  useEffect(() => {
    if (!timed || !video) return
    let frame = 0
    const tick = (): void => {
      const shown = at(video.currentTime)
      const key = shown.map(Number).join('')
      setNow((prev) => (prev?.key === key ? prev : { key, shown }))
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [timed, video, at])
  if (!timed) return null
  if (!video || !now) return at(layout?.poster ?? 0)
  return now.shown
}

interface Box {
  left: number
  top: number
  width: number
  height: number
}
/** Room kept beside the picture for the notes' labels, which do not shrink with it. */
const LABEL_ROOM = { x: 150, y: 34 }
const MARGIN = 14
/** How far a small banner may zoom in past the whole picture to keep what matters readable. */
const MAX_ZOOM = 1.8

/**
 * Where the picture goes in a banner of `w`×`h`: the whole 16:9 picture when there is room (always,
 * with `zoom` off), else
 * zoomed in on its focus (the window, the notes' ends) with room beside it for the labels, but never
 * so far that the picture stops filling a side it filled before.
 */
function placePicture(w: number, h: number, layout: WhatsNewLayout | null, zoom = true): { box: Box; k: number } {
  const fit = Math.min(w / 16, h / 9)
  const width = 16 * fit
  const height = 9 * fit
  if (!layout || !zoom) return { box: { left: (w - width) / 2, top: (h - height) / 2, width, height }, k: 1 }
  const [cw, ch] = layout.canvas
  const k0 = width / cw
  // The focus, stretched to take in every note's dot and the end of its leader.
  let { x: x0, y: y0 } = layout.focus
  let x1 = x0 + layout.focus.width
  let y1 = y0 + layout.focus.height
  let roomX = 0
  let roomY = 0
  for (const n of layout.notes) {
    x0 = Math.min(x0, n.ax, n.lx)
    y0 = Math.min(y0, n.ay, n.ly)
    x1 = Math.max(x1, n.ax, n.lx)
    y1 = Math.max(y1, n.ay, n.ly)
    if (n.side === 'left' || n.side === 'right') roomX = LABEL_ROOM.x
    else roomY = LABEL_ROOM.y
  }
  const fitFocus = Math.min((w - 2 * MARGIN - roomX) / (x1 - x0), (h - 2 * MARGIN - roomY) / (y1 - y0))
  const k = Math.max(k0, Math.min(fitFocus, k0 * MAX_ZOOM))
  const pw = cw * k
  const ph = ch * k
  // The focus centred, shifted off the side the labels take; then the picture kept over the banner
  // (or inside it, where it is the smaller).
  const right = layout.notes.some((n) => n.side === 'right') ? roomX : 0
  const left = layout.notes.some((n) => n.side === 'left') ? roomX : 0
  let x = (w - right + left) / 2 - ((x0 + x1) / 2) * k
  let y = h / 2 - ((y0 + y1) / 2) * k
  const keep = (v: number, size: number, room: number): number =>
    size >= room ? Math.min(0, Math.max(room - size, v)) : Math.max(0, Math.min(room - size, v))
  x = keep(x, pw, w)
  y = keep(y, ph, h)
  return { box: { left: x, top: y, width: pw, height: ph }, k: k / k0 }
}

/**
 * The notes over the picture: a dot on each thing named, a dashed leader that stretches with the
 * picture, and a label whose text stays one size (it wraps before it would leave the banner).
 */
function Notes({
  layout,
  box,
  banner,
  shown
}: {
  layout: WhatsNewLayout
  box: Box
  banner: { w: number }
  /** Which notes show now (a video's come and go with it); null: all, as for a still. */
  shown: boolean[] | null
}): JSX.Element {
  const k = box.width / layout.canvas[0]
  const at = (x: number, y: number): [number, number] => [box.left + x * k, box.top + y * k]
  return (
    <div className="wn-notes" aria-hidden="true" data-timed={shown ? '' : undefined}>
      <svg className="wn-leaders">
        {layout.notes.map((n, i) => {
          const [ax, ay] = at(n.ax, n.ay)
          const [lx, ly] = at(n.lx, n.ly)
          return (
            <line
              key={i}
              x1={ax}
              y1={ay}
              x2={lx}
              y2={ly}
              data-shown={!shown || shown[i] ? '' : undefined}
              style={{ animationDelay: `${120 + i * 90}ms` }}
            />
          )
        })}
      </svg>
      {layout.notes.map((n, i) => {
        const [ax, ay] = at(n.ax, n.ay)
        const [lx, ly] = at(n.lx, n.ly)
        const delay = { animationDelay: `${120 + i * 90}ms` }
        const room =
          n.side === 'right' ? banner.w - lx - 8 : n.side === 'left' ? lx - 8 : Math.min(lx, banner.w - lx) * 2 - 16
        return (
          <Fragment key={i}>
            <span
              className="wn-note-dot"
              data-shown={!shown || shown[i] ? '' : undefined}
              style={{ left: ax, top: ay, ...delay }}
            />
            <span
              className="wn-note"
              data-side={n.side}
              data-shown={!shown || shown[i] ? '' : undefined}
              style={{
                left: n.side === 'left' ? undefined : lx,
                right: n.side === 'left' ? banner.w - lx : undefined,
                top: ly,
                maxWidth: Math.max(80, room),
                ...delay
              }}
            >
              {n.text}
            </span>
          </Fragment>
        )
      })}
    </div>
  )
}

function Banner({ slide, release }: { slide: WhatsNewSlide; release: WhatsNewRelease }): JSX.Element {
  const [ref, size] = useSize()
  const layout = useLayout(slide, release)
  // A video's own camera already moves in on what matters, so it is never zoomed again here (a fixed
  // crop would cut whichever window it has moved to); its notes still keep their size.
  const placed = size && layout !== undefined ? placePicture(size.w, size.h, layout, slide.video.length === 0) : null
  // The narrowest file that still covers the picture's device pixels, so it is scaled down here by
  // little (the browser's scaling of a far bigger one draws text jagged). A video keeps the width it
  // started with; changing its file would restart it.
  const pixels = placed ? placed.box.width * (window.devicePixelRatio || 1) : 0
  const [videoWidth, setVideoWidth] = useState<{ id: string; width: number } | null>(null)
  // Set while rendering (React's pattern for state that follows a prop), once per slide.
  if (pixels > 0 && videoWidth?.id !== slide.id) setVideoWidth({ id: slide.id, width: widthFor(pixels) })
  const shownWidth = placed ? Math.round(placed.box.width) : null
  const still = useMemo(() => {
    const s = stillOf(slide, release)
    return s && shownWidth ? { ...s, sizes: `${shownWidth}px` } : s
  }, [slide, release, shownWidth])
  const width = videoWidth?.id === slide.id ? videoWidth.width : null
  const videos = useMemo(
    () =>
      PREVIEW_MEDIA === 'offline' || width === null
        ? []
        : slide.video.map((file) => mediaUrl(imageVariant(file, width), release.slug, WHATS_NEW_MEDIA_BASE)),
    [slide.video, release.slug, width]
  )
  const imageState = useImage(still)
  const [playing, setPlaying] = useState(false)
  const [video, setVideo] = useState<HTMLVideoElement | null>(null)
  // Every source failed (WebKitGTK without the codec, or offline): the still stays.
  const [videoFailed, setVideoFailed] = useState(false)
  const playVideo = videos.length > 0 && !videoFailed && !reducedMotion() && PREVIEW_MEDIA !== 'slow'
  const hasVideo = slide.video.length > 0 && !videoFailed && !reducedMotion() && PREVIEW_MEDIA !== 'slow'

  const state: MediaState = playing ? 'ready' : imageState === 'failed' && hasVideo ? 'loading' : imageState
  const boxStyle = placed?.box
  const shown = useTimedNotes(layout ?? null, playing ? video : null)

  return (
    <div className="wn-banner" data-state={state} ref={ref}>
      <div className="wn-banner-skeleton" aria-hidden="true" />
      {still && imageState === 'ready' && boxStyle && (
        <img
          className="wn-banner-image"
          style={boxStyle}
          src={still.src}
          srcSet={still.srcSet || undefined}
          sizes={still.sizes}
          alt={slide.alt}
          draggable={false}
        />
      )}
      {playVideo && boxStyle && (
        <video
          key={`${slide.id}-${width}`}
          ref={setVideo}
          className={cn('wn-banner-video', playing && 'wn-playing')}
          style={boxStyle}
          muted
          loop
          autoPlay
          playsInline
          preload="auto"
          disablePictureInPicture
          disableRemotePlayback
          aria-label={slide.alt || undefined}
          onPlaying={() => setPlaying(true)}
        >
          {videos.map((url, i) => (
            <source
              key={url}
              src={url}
              type={url.endsWith('.webm') ? 'video/webm' : 'video/mp4'}
              // The element moves on to the next source by itself; only the last one's failure ends it.
              onError={i === videos.length - 1 ? () => setVideoFailed(true) : undefined}
            />
          ))}
        </video>
      )}
      {layout && placed && size && (imageState === 'ready' || playing) && layout.notes.length > 0 && (
        <Notes layout={layout} box={placed.box} banner={size} shown={shown} />
      )}
      {state === 'failed' && (
        <div className="wn-banner-fallback">
          <ImageOff />
          <span>The picture shows when you’re online</span>
        </div>
      )}
    </div>
  )
}

function Platforms({ slide }: { slide: WhatsNewSlide }): JSX.Element | null {
  // Every platform says nothing; nor does one the tag already names ("Linux" under LINUX).
  const shown = slide.platforms.filter((p) => PLATFORM_LABELS[p].toLowerCase() !== (slide.tag ?? '').toLowerCase())
  if (shown.length === 0 || slide.platforms.length === 3) return null
  return (
    <span className="wn-platforms">
      {shown.map((p) => (
        <span key={p} className="wn-platform">
          {PLATFORM_LABELS[p]}
        </span>
      ))}
    </span>
  )
}

function SlideText({ slide }: { slide: WhatsNewSlide }): JSX.Element {
  const body = useMemo(() => html(slide.body), [slide.body])
  return (
    <div className="wn-text" onClick={openLinksOutside}>
      <div className="wn-kicker">
        {slide.tag && <span className="wn-tag">{slide.tag}</span>}
        <Platforms slide={slide} />
      </div>
      <h3 className="wn-title" dangerouslySetInnerHTML={{ __html: inlineHtml(slide.title) }} />
      <div
        className={cn('wn-body', slide.kind === 'more' && 'wn-body-more')}
        dangerouslySetInnerHTML={{ __html: body }}
      />
      {slide.link && (
        <a className="wn-link" href={slide.link}>
          Learn more
          <ArrowUpRight />
        </a>
      )}
    </div>
  )
}

/** The dots in the dialog's footer: one per slide, the current one lit; each goes to its slide. */
export function WhatsNewDots({
  release,
  index,
  onIndex
}: {
  release: WhatsNewRelease
  index: number
  onIndex: (index: number) => void
}): JSX.Element | null {
  if (release.slides.length < 2) return null
  return (
    <nav className="wn-dots" aria-label="Slides">
      {release.slides.map((slide, i) => (
        <button
          key={slide.id}
          type="button"
          className="wn-dot"
          data-active={i === index || undefined}
          aria-current={i === index ? 'step' : undefined}
          aria-label={slide.title.replace(/[*_`]/g, '')}
          title={slide.title.replace(/[*_`]/g, '')}
          onClick={() => onIndex(i)}
        />
      ))}
    </nav>
  )
}

/**
 * The tour's body: the current slide, with the arrows over its banner. The dialog owns the footer
 * (dots, Next), so it passes the index in; arrow keys move between slides too.
 */
export function WhatsNewTour({
  release,
  index,
  onIndex
}: {
  release: WhatsNewRelease
  index: number
  onIndex: (index: number) => void
}): JSX.Element {
  const slides = release.slides
  const slide = slides[Math.min(index, slides.length - 1)]
  const go = useCallback(
    (next: number) => onIndex(Math.max(0, Math.min(slides.length - 1, next))),
    [onIndex, slides.length]
  )
  usePreload([stillOf(slides[index - 1], release), stillOf(slides[index + 1], release)])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, [contenteditable]')) return
      if (event.key === 'ArrowRight') go(index + 1)
      else if (event.key === 'ArrowLeft') go(index - 1)
      else return
      event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [go, index])

  const more = slide.kind === 'more' && !slide.image
  return (
    <div className="wn-tour">
      <div className="wn-stage" key={slide.id} data-kind={more ? 'more' : 'feature'}>
        <div className="wn-media">
          {more ? (
            <div className="wn-more-hero">
              <Sparkles aria-hidden="true" />
              {slide.headline && (
                <p className="wn-headline" dangerouslySetInnerHTML={{ __html: inlineHtml(slide.headline) }} />
              )}
            </div>
          ) : (
            <Banner slide={slide} release={release} />
          )}
          <Arrows index={index} count={slides.length} go={go} />
        </div>
        <SlideText slide={slide} />
      </div>
    </div>
  )
}
