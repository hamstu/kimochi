/**
 * Where a chosen window or screen's text comes from, kept per source (the sidebar's Text select,
 * ui/overlay.js), and what OCR does beside it.
 *
 * A window or screen is read one of four ways (`TextMode`): OCR reads its pixels; Hook reads the
 * game from inside (text_hook); Clipboard and WebSocket take lines another tool sends. The last
 * three are reliable text: the overlay shows each line in its card (hook-card.js) over the source,
 * and OCR only finds where it is (Auto align) and, with `otherText`, reads everything else on
 * screen (menus, names, the HUD) so it can be looked up too. That other text stays on the overlay
 * unless `otherTextInLog` puts it in the Log as well.
 *
 * Without a window or screen, Clipboard and WebSocket are "Text only": the Log takes their lines
 * and nothing is drawn (`superTexthooker.textOnly`).
 *
 * Each source keeps its own choice under the same key as its crop (`descriptor_key` in
 * src-tauri/src/state.rs): its app's name, else its title.
 */

export type TextMode = 'ocr' | 'hook' | 'clipboard' | 'websocket'

export const TEXT_MODES: readonly TextMode[] = ['ocr', 'hook', 'clipboard', 'websocket']

export interface SourceProfile {
  /** How the source's text is read; unset: as before profiles (OCR, or Hook for a hooked game). */
  text?: TextMode
  /** OCR also reads the rest of the screen beside the reliable text. */
  otherText?: boolean
  /** That OCR runs on its own as the screen changes, rather than on Scan. */
  otherTextAuto?: boolean
  /** That text goes in the Log too (deduplicated), not only on the overlay. */
  otherTextInLog?: boolean
}

export type SourceProfiles = Record<string, SourceProfile>

/** The other-text settings a source has until it is given its own. */
export const OTHER_TEXT_DEFAULTS: Required<Omit<SourceProfile, 'text'>> = {
  otherText: true,
  otherTextAuto: true,
  otherTextInLog: false
}

/** A described source: the fields the key is made from. */
export interface DescribedSource {
  type?: string | null
  kind?: string | null
  name?: string | null
  appName?: string | null
}

/** Whether a described source is a window (as opposed to a screen or display). */
const kindOf = (source: DescribedSource): 'window' | 'display' => {
  const kind = source.type ?? source.kind ?? 'window'
  return kind === 'screen' || kind === 'display' ? 'display' : 'window'
}

/** The source's key, as `descriptor_key` makes it in Rust: its app, else its title. */
export function sourceProfileKey(source: DescribedSource | null | undefined): string | null {
  if (!source) return null
  const app = source.appName?.trim()
  if (app) return app
  const name = source.name?.trim()
  if (name) return name
  return `${kindOf(source)}:unknown`
}

/** A profile with the defaults filled in. */
export function profileOf(
  profiles: SourceProfiles | null | undefined,
  key: string | null | undefined
): Required<Omit<SourceProfile, 'text'>> & Pick<SourceProfile, 'text'> {
  const stored = (key && profiles?.[key]) || {}
  return {
    ...OTHER_TEXT_DEFAULTS,
    ...Object.fromEntries(Object.entries(stored).filter(([, value]) => value !== undefined)),
    text: TEXT_MODES.includes(stored.text as TextMode) ? stored.text : undefined
  }
}

/** `profiles` with `key`'s profile changed. */
export function withProfile(
  profiles: SourceProfiles | null | undefined,
  key: string,
  change: Partial<SourceProfile>
): SourceProfiles {
  return { ...(profiles ?? {}), [key]: { ...(profiles?.[key] ?? {}), ...change } }
}

/** Clipboard or WebSocket: lines another tool sends. */
export const isExternalInput = (input: unknown): input is 'clipboard' | 'websocket' =>
  input === 'clipboard' || input === 'websocket'

/**
 * The text mode the Log's input means with a window or screen chosen: Clipboard and WebSocket
 * read alongside the window unless they are Text only.
 */
export function textModeOf(input: unknown, textOnly: boolean | undefined, hasSource: boolean): TextMode | null {
  if (input === 'ocr' || input === 'hook') return input
  if (isExternalInput(input)) return hasSource && textOnly === false ? input : null
  return null
}

/** Reliable text over a window: the card shows the line, and OCR only places it and reads the rest. */
export function reliableText(input: unknown, textOnly: boolean | undefined, hasSource: boolean): boolean {
  const mode = textModeOf(input, textOnly, hasSource)
  return mode !== null && mode !== 'ocr'
}

/**
 * The card's own settings (place, size, Auto align) for an external input over a source, kept
 * beside the hooked games' (`textHookerGames`) under this key. Settings → Text Hooker leaves them
 * out of its list of games.
 */
export const SOURCE_CARD_PREFIX = 'source:'
export const sourceCardKey = (profileKey: string): string => `${SOURCE_CARD_PREFIX}${profileKey}`.toLowerCase()
export const isSourceCardKey = (key: string): boolean => key.startsWith(SOURCE_CARD_PREFIX)

/** Normalised for comparing other text with the reliable line and with what the Log already has. */
export const comparable = (text: string): string => text.replace(/[\s　「」『』（）()、。，．,.!！?？…・:：]/gu, '')

/**
 * Other text for the Log: each passage once per source and session (a menu or the HUD stays on
 * screen through many readings), and never one that is the reliable line itself or part of it.
 */
export class OtherTextLog {
  private seen = new Set<string>()
  private key: string | null = null

  /** Starts over for another source or session. */
  reset(key: string | null): void {
    if (key === this.key) return
    this.key = key
    this.seen.clear()
  }

  /** Whether `text` is new other text, noting it as seen. */
  take(text: string, line: string | null): boolean {
    const plain = comparable(text)
    if (plain.length < 2) return false
    const reliable = line ? comparable(line) : ''
    if (reliable && (reliable.includes(plain) || plain.includes(reliable))) return false
    if (this.seen.has(plain)) return false
    if (this.seen.size > 2000) this.seen.clear()
    this.seen.add(plain)
    return true
  }
}

/** A box `[x0, y0, x1, y1]` from an annotation's polygon. */
function boxOfPoly(vertices: { x?: number; y?: number }[]): [number, number, number, number] | null {
  if (!vertices?.length) return null
  const xs = vertices.map((v) => v.x ?? 0)
  const ys = vertices.map((v) => v.y ?? 0)
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
}

/** How much of `a` lies inside `b`, 0 to 1. */
function coverage(a: [number, number, number, number], b: [number, number, number, number]): number {
  const w = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]))
  const h = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]))
  const area = Math.max(1, (a[2] - a[0]) * (a[3] - a[1]))
  return (w * h) / area
}

/**
 * What OCR read apart from the reliable line: every annotation not mostly inside `boxes` (the
 * line's place, and its speaker's name). The whole-text aggregate, when the engine gives one,
 * goes too: it is the line and everything else at once.
 */
export function otherAnnotations<
  A extends { granularity?: string; boundingPoly: { vertices: { x?: number; y?: number }[] } }
>(annotations: A[], boxes: ([number, number, number, number] | null | undefined)[]): A[] {
  const covered = boxes.filter((box): box is [number, number, number, number] => Array.isArray(box))
  return annotations.filter((annotation) => {
    if (annotation.granularity === 'aggregate') return false
    const box = boxOfPoly(annotation.boundingPoly?.vertices ?? [])
    if (!box) return false
    return !covered.some((c) => coverage(box, c) > 0.5)
  })
}
