/** Shared OCR result contract. Engines supply semantic blocks when available;
 * fragmented engines are grouped by geometry here, before rendering or publication.
 * All coordinates remain in capture pixels. No display/backing scale enters this module.
 */
import {
  getBoundingBox,
  visibleAnnotations,
  wordAnnotations,
  type Annotation,
  type GroupingSettings,
  type Surface
} from './annotations.js'
import { languageOf } from './languages.js'
import { hasLatinLookalike, restoreLatinLookalikes, writtenOnlyInLatin } from './latin-lookalikes.js'
import { joinBrokenWords, joiner } from './script-text.js'
export type Orientation = 'horizontal' | 'vertical'
/** A piece of a line (a word, or a character) with its own box, in capture pixels. */
export interface Segment {
  text: string
  bbox: [number, number, number, number]
}
export interface OcrGroup {
  id: string
  text: string
  bbox: [number, number, number, number] | null
  orientation: Orientation
  confidence?: number
  linePolygons?: number[][][]
  /** Per line of `linePolygons`, the words found on it with their boxes, when the engine gives them. */
  lineSegments?: Segment[][]
  /** What the group sits on, read from the scanned frame (src-tauri/src/surface.rs). */
  surface?: Surface
  /**
   * Per line of `linePolygons`, its text, when the engine read each line on its own (Manga OCR,
   * as mokuro does). The overlay sets each line's text on its line as it is.
   */
  lines?: string[]
  /**
   * Grouped here from the engine's words (`logicalGroups`), not supplied by the engine. A result
   * normalised again (a reloaded overlay redrawing the saved scan) groups its words afresh rather
   * than drawing these as the engine's blocks, which would merge every word of a group into one box.
   */
  inferred?: true
}

/**
 * How far outside the ink each engine draws its boxes, in ems of the glyph size: along the line
 * at its start and its end, and across it before and after (above and below a horizontal line,
 * right and left of a vertical column). The overlay fits its own text's ink inside these margins
 * (text-layout.js), so a box that runs past the ink, as Live Text's does below a line, sizes and
 * places nothing wrong. Measured on the overlay alignment corpus
 * (scripts/measure-overlay-alignment.mjs, medians, rounded); an engine not listed gets the
 * overlay's default of 0.05 all round.
 */
export const INK_MARGINS: Record<string, [number, number, number, number]> = {
  cloud: [0.05, 0.02, 0.05, 0.05],
  googlelens: [0.06, 0, 0.06, 0.03],
  livetext: [0.1, 0.18, 0.04, 0.15],
  meikiocr: [0.12, 0, 0.05, 0],
  mangaocr: [0.1, 0.15, 0.15, 0.15]
}

/**
 * The typeface the overlay sets an engine's text in, where it is not the overlay's own: Manga OCR
 * reads manga, and its text is drawn in a manga face (MANGA_FONT in render.js).
 */
export const TYPEFACES: Record<string, string> = {
  mangaocr: 'manga'
}

/**
 * Engines whose groups are separate passages the overlay must never merge: Manga OCR's speech
 * bubbles. Every other engine's groups (Live Text's lines, Google Lens's paragraphs) are only how
 * it happened to split the text, and "Group text into regions" clusters them by proximity.
 */
export const BUBBLE_ENGINES: ReadonlySet<string> = new Set(['mangaocr'])

/**
 * Annotations stamped with their engine's ink margins and typeface, where it has them, and its
 * blocks marked as bubbles where they are (`BUBBLE_ENGINES`).
 */
export function withInkMargins(annotations: Annotation[], engine: string): Annotation[] {
  const margin = INK_MARGINS[engine]
  const typeface = TYPEFACES[engine]
  const bubbles = BUBBLE_ENGINES.has(engine)
  if (!margin && !typeface && !bubbles) return annotations
  return annotations.map((a) => ({
    ...a,
    ...(margin ? { inkMargin: margin } : {}),
    ...(typeface ? { typeface } : {}),
    ...(bubbles && a.granularity === 'block' ? { bubble: true } : {})
  }))
}

const box = (b: { minX: number; minY: number; maxX: number; maxY: number }): [number, number, number, number] => [
  b.minX,
  b.minY,
  b.maxX,
  b.maxY
]

/** Segments in reading order: down a column, along a line. */
const ordered = (segments: Segment[], vertical: boolean): Segment[] =>
  [...segments].sort((a, b) => (vertical ? a.bbox[1] - b.bbox[1] : a.bbox[0] - b.bbox[0]))

/**
 * Where an engine puts the words of a line, as segments: OneOCR returns its lines as groups and
 * their words as fragments with the group's id; each fragment goes to the line it lies in.
 */
function fragmentSegments(group: OcrGroup, words: Annotation[]): Segment[][] | undefined {
  const lines = group.linePolygons ?? []
  if (!lines.length || !words.length) return undefined
  const bounds = lines.map((polygon) => [
    Math.min(...polygon.map((p) => p[0])),
    Math.min(...polygon.map((p) => p[1])),
    Math.max(...polygon.map((p) => p[0])),
    Math.max(...polygon.map((p) => p[1]))
  ])
  const segments: Segment[][] = lines.map(() => [])
  for (const word of words) {
    const b = getBoundingBox(word)
    const line = bounds.findIndex(
      ([x1, y1, x2, y2]) => b.centerX >= x1 && b.centerX <= x2 && b.centerY >= y1 && b.centerY <= y2
    )
    if (line >= 0) segments[line].push({ text: word.description, bbox: box(b) })
  }
  return segments.map((line) => ordered(line, group.orientation === 'vertical'))
}

const isSegment = (s: unknown): s is Segment =>
  typeof (s as Segment)?.text === 'string' &&
  Array.isArray((s as Segment).bbox) &&
  (s as Segment).bbox.length === 4 &&
  (s as Segment).bbox.every(Number.isFinite)

/**
 * A block's `lineSegments`: the engine's own (Google Lens), else its word fragments placed on its
 * lines (OneOCR), one list per line polygon; nothing when neither is there or they do not fit.
 */
function lineSegmentsOf(
  group: OcrGroup,
  fragments: ReadonlyMap<string | undefined, Annotation[]>
): { lineSegments?: Segment[][] } {
  const lines = group.linePolygons?.length ?? 0
  if (!lines) return {}
  const own = group.lineSegments
  const segments =
    Array.isArray(own) && own.length === lines
      ? own.map((line) => (Array.isArray(line) ? line.filter(isSegment) : []))
      : fragmentSegments(group, fragments.get(group.id) ?? [])
  return segments?.some((line) => line.length) ? { lineSegments: segments } : {}
}

/** A block's `lines`, as `lineTexts`, when there is one string for each of its line polygons. */
function lineTextsOf(group: OcrGroup): { lineTexts?: string[] } {
  const lines = group.lines
  return Array.isArray(lines) &&
    lines.length > 0 &&
    lines.length === group.linePolygons?.length &&
    lines.every((line) => typeof line === 'string')
    ? { lineTexts: lines }
    : {}
}

/** MeikiOCR's per-character boxes, as segments of its line. */
function characterSegments(a: Annotation): Segment[] | undefined {
  const characters = (a as { characters?: { character?: unknown; bbox?: unknown }[] }).characters
  if (!Array.isArray(characters) || !characters.length) return undefined
  const segments = characters.flatMap((c) =>
    typeof c?.character === 'string' && Array.isArray(c.bbox) && c.bbox.length === 4 && c.bbox.every(Number.isFinite)
      ? [{ text: c.character, bbox: c.bbox as [number, number, number, number] }]
      : []
  )
  return segments.length === characters.length ? segments : undefined
}
export interface OcrResult {
  schemaVersion: 1
  engine: string
  fullText: string
  textAnnotations: Annotation[]
  groups: OcrGroup[]
  geometry: boolean
}
function explicit(a: Annotation): Orientation | null {
  if (a.orientation === 'vertical' || a.orientation === 'horizontal') return a.orientation
  if (typeof a.isVertical === 'boolean') return a.isVertical ? 'vertical' : 'horizontal'
  return null
}
/** Honor model metadata first. Tall multi-character runs are strong evidence;
 * square glyphs require aligned neighbors, so one punctuation mark cannot flip a page.
 *
 * Only in a language that is set vertically (`language`, absent: Japanese). Elsewhere text is
 * horizontal unless the engine says otherwise: a column of short items (menu numbers, A / B / C,
 * a word per line) would be voted vertical and drawn on its side.
 */
export function inferOrientations(annotations: Annotation[], language?: string): Annotation[] {
  const boxed = annotations.map((a) => ({ a, b: getBoundingBox(a) }))
  const vertical = languageOf(language).vertical
  return boxed.map(({ a, b }) => {
    let orientation = explicit(a)
    if (!orientation && !vertical) orientation = 'horizontal'
    if (!orientation && [...a.description].length > 1) {
      if (b.height > b.width * 1.5) orientation = 'vertical'
      else if (b.width > b.height * 1.5) orientation = 'horizontal'
    }
    if (!orientation) {
      let vertical = 0,
        horizontal = 0
      for (const other of boxed) {
        if (other.a === a) continue
        const c = other.b
        const dx = Math.abs(c.centerX - b.centerX),
          dy = Math.abs(c.centerY - b.centerY)
        if (
          explicit(other.a) !== 'horizontal' &&
          dx < Math.min(c.width, b.width) * 0.65 &&
          dy > 0 &&
          dy < Math.max(c.height, b.height) * 2.5
        )
          vertical++
        if (
          explicit(other.a) !== 'vertical' &&
          dy < Math.min(c.height, b.height) * 0.65 &&
          dx > 0 &&
          dx < Math.max(c.width, b.width) * 2.5
        )
          horizontal++
      }
      orientation = vertical > horizontal ? 'vertical' : 'horizontal'
    }
    return { ...a, orientation, isVertical: orientation === 'vertical' }
  })
}
/** Paragraph grouping uses glyph-relative distances, not a page-wide fixed radius.
 * Explicit group IDs are authoritative and never merge with a different group.
 */
export function logicalGroups(
  input: Annotation[],
  language?: string
): {
  groups: OcrGroup[]
  annotations: Annotation[]
} {
  const annotations = inferOrientations(input, language)
  // Pieces of one line are words apart in a language that spaces its words.
  const spaced = languageOf(language).spaces
  const boxes = annotations.map(getBoundingBox)
  const parent = annotations.map((_, i) => i)
  const root = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]]
      i = parent[i]
    }
    return i
  }
  // Group assigned annotations (`groupId`) in O(N) via a hash map; only run the pairwise spatial
  // proximity check across unassigned annotations.
  const firstByGroupId = new Map<string, number>()
  const unassigned: number[] = []
  for (let i = 0; i < annotations.length; i++) {
    const gid = annotations[i].groupId
    if (gid) {
      const first = firstByGroupId.get(gid)
      if (first === undefined) firstByGroupId.set(gid, i)
      else parent[root(i)] = root(first)
    } else {
      unassigned.push(i)
    }
  }
  for (let ui = 0; ui < unassigned.length; ui++) {
    const i = unassigned[ui]
    const a = annotations[i]
    const x = boxes[i]
    const vertical = a.orientation === 'vertical'
    for (let uj = ui + 1; uj < unassigned.length; uj++) {
      const j = unassigned[uj]
      const b = annotations[j]
      if (a.orientation !== b.orientation) continue
      const y = boxes[j]
      const em = Math.max(1, Math.min(vertical ? x.width : x.height, vertical ? y.width : y.height))
      const alongGap = vertical
        ? Math.max(0, Math.max(x.minY, y.minY) - Math.min(x.maxY, y.maxY))
        : Math.max(0, Math.max(x.minX, y.minX) - Math.min(x.maxX, y.maxX))
      const crossGap = vertical
        ? Math.max(0, Math.max(x.minX, y.minX) - Math.min(x.maxX, y.maxX))
        : Math.max(0, Math.max(x.minY, y.minY) - Math.min(x.maxY, y.maxY))
      const aligned = vertical ? Math.abs(x.centerX - y.centerX) < em * 0.7 : Math.abs(x.centerY - y.centerY) < em * 0.7
      const parallelOverlap = vertical
        ? Math.min(x.maxY, y.maxY) - Math.max(x.minY, y.minY)
        : Math.min(x.maxX, y.maxX) - Math.max(x.minX, y.minX)
      if ((aligned && alongGap < em * 1.8) || (parallelOverlap > em * 0.5 && crossGap < em * 0.8))
        parent[root(j)] = root(i)
    }
  }
  const members = new Map<number, number[]>()
  for (let i = 0; i < annotations.length; i++) {
    const r = root(i)
    let list = members.get(r)
    if (!list) {
      list = []
      members.set(r, list)
    }
    list.push(i)
  }
  const groups = [...members.values()].map((indices, index): OcrGroup => {
    const vertical = annotations[indices[0]].orientation === 'vertical'
    indices.sort((i, j) => {
      const a = boxes[i],
        b = boxes[j]
      if (vertical)
        return Math.abs(a.centerX - b.centerX) < Math.min(a.width, b.width) * 0.7
          ? a.minY - b.minY
          : b.centerX - a.centerX
      return Math.abs(a.centerY - b.centerY) < Math.min(a.height, b.height) * 0.7 ? a.minX - b.minX : a.minY - b.minY
    })
    const id = annotations[indices[0]].groupId ?? `group-${index}`
    let text = ''
    let previous: (typeof boxes)[number] | null = null
    for (const i of indices) {
      const b = boxes[i]
      if (previous) {
        const newLine = vertical
          ? Math.abs(previous.centerX - b.centerX) > Math.min(previous.width, b.width) * 0.7
          : Math.abs(previous.centerY - b.centerY) > Math.min(previous.height, b.height) * 0.7
        if (newLine) text += '\n'
        else if (spaced) text += joiner(text, annotations[i].description, language)
        else if (!vertical && b.minX - previous.maxX > Math.min(previous.height, b.height) * 1.5) text += '　'
      }
      text += annotations[i].description
      annotations[i] = { ...annotations[i], groupId: id }
      previous = b
    }
    const selected = indices.map((i) => boxes[i])
    return {
      id,
      text,
      orientation: vertical ? 'vertical' : 'horizontal',
      bbox: [
        Math.min(...selected.map((b) => b.minX)),
        Math.min(...selected.map((b) => b.minY)),
        Math.max(...selected.map((b) => b.maxX)),
        Math.max(...selected.map((b) => b.maxY))
      ]
    }
  })
  return { groups, annotations }
}
/**
 * The groups a scan is published and logged as: the engine's own blocks, or, for an engine that
 * reads words or lines (a geometry result with no `block` annotations), the visible ones (the
 * small-text filter applied, as `grouping` says) grouped here by `logicalGroups`. This is what
 * `publishOcrResult` (output.js) writes to the history, and so what the Log shows, one line per
 * group ("1 / 2", "2 / 2"); Read along's full-screen dictionary shows the same.
 */
export function logGroups(
  result: Pick<OcrResult, 'groups' | 'geometry' | 'textAnnotations'>,
  grouping: Partial<GroupingSettings> = {}
): OcrGroup[] {
  const groups =
    result.geometry && !(result.textAnnotations ?? []).some((a) => a.granularity === 'block')
      ? logicalGroups(visibleAnnotations(result.textAnnotations ?? [], grouping as GroupingSettings), grouping.language)
          .groups
      : (result.groups ?? [])
  // A word a line broke with a hyphen is one word in the Log and Read along (`joinBrokenWords`).
  return joinParagraphLines(groups).map((group) => {
    const text = joinBrokenWords(group.text, grouping.language)
    return text === group.text ? group : { ...group, text }
  })
}

const CJK = /[\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/u

/**
 * How `next` carries on the paragraph whose last line is `line`, if it does: the same size of
 * text, and either the rest of the same line (`'same'`: just after it on its row or column) or the
 * next line of it (`'next'`: just below a horizontal line, or just left of a vertical column,
 * starting where it starts).
 * Measured in ems of the smaller line's glyph size; the tolerances take in Live Text's boxes,
 * which run past the ink below a line (`INK_MARGINS`) so a paragraph's lines overlap a little,
 * and which a line of low ink (dots, a closing bracket) leaves up to a third shorter. Smaller
 * text beside a line (a caption, a label at half the size) stays apart.
 */
function continuesParagraph(line: OcrGroup, next: OcrGroup): 'same' | 'next' | null {
  if (!line.bbox || !next.bbox || line.orientation !== next.orientation) return null
  const [ax1, ay1, ax2, ay2] = line.bbox
  const [bx1, by1, bx2, by2] = next.bbox
  const vertical = line.orientation === 'vertical'
  // Across the line (the glyph size) and along it, for each box.
  const across = (x1: number, y1: number, x2: number, y2: number): number => (vertical ? x2 - x1 : y2 - y1)
  const sizeA = across(ax1, ay1, ax2, ay2)
  const sizeB = across(bx1, by1, bx2, by2)
  if (sizeA <= 0 || sizeB <= 0 || Math.min(sizeA, sizeB) / Math.max(sizeA, sizeB) < 0.65) return null
  const em = Math.min(sizeA, sizeB)
  // Positions in the line's own frame: `along` runs with the text, `next` steps to the following line.
  const a = vertical
    ? { start: ay1, end: ay2, lineFrom: -ax2, lineTo: -ax1 }
    : { start: ax1, end: ax2, lineFrom: ay1, lineTo: ay2 }
  const b = vertical
    ? { start: by1, end: by2, lineFrom: -bx2, lineTo: -bx1 }
    : { start: bx1, end: bx2, lineFrom: by1, lineTo: by2 }
  const lineGap = b.lineFrom - a.lineTo
  const sameLine = Math.abs((a.lineFrom + a.lineTo) / 2 - (b.lineFrom + b.lineTo) / 2) < em * 0.5
  if (sameLine) return b.start - a.end > -em * 0.5 && b.start - a.end < em ? 'same' : null
  return lineGap > -em * 0.5 && lineGap < em * 0.5 && Math.abs(b.start - a.start) < em * 1.5 ? 'next' : null
}

/**
 * Lines of one paragraph as one group. An engine that reads by the line (Live Text, OneOCR) gives
 * each line of a text box a group of its own, which the overlay keeps (a lookup target per line);
 * the Log and Read along want the box's text as one line, so a sentence that wraps is read,
 * translated and mined whole. Groups are joined in the engine's order, each to the one before it
 * when it carries on its paragraph (`continuesParagraph`): Japanese runs straight on, other text
 * keeps a line break (`joinBrokenWords` then mends a hyphenated word) or, on one row, a space.
 */
export function joinParagraphLines(groups: OcrGroup[]): OcrGroup[] {
  const joined: OcrGroup[] = []
  let lastLine: OcrGroup | null = null
  for (const group of groups) {
    const paragraph = joined.at(-1)
    const step = paragraph && lastLine ? continuesParagraph(lastLine, group) : null
    if (paragraph && step) {
      const [bx1, by1, bx2, by2] = group.bbox!
      const cjk = CJK.test(paragraph.text.slice(-1)) || CJK.test(group.text[0] ?? '')
      const between = cjk ? '' : step === 'same' ? ' ' : '\n'
      const [px1, py1, px2, py2] = paragraph.bbox!
      const merged: OcrGroup = {
        ...paragraph,
        text: paragraph.text + between + group.text,
        bbox: [Math.min(px1, bx1), Math.min(py1, by1), Math.max(px2, bx2), Math.max(py2, by2)]
      }
      if (paragraph.confidence !== undefined || group.confidence !== undefined)
        merged.confidence = Math.min(paragraph.confidence ?? 1, group.confidence ?? 1)
      // Per-line detail, kept only while every line has it.
      if (paragraph.linePolygons && group.linePolygons)
        merged.linePolygons = [...paragraph.linePolygons, ...group.linePolygons]
      else delete merged.linePolygons
      if (paragraph.lineSegments && group.lineSegments)
        merged.lineSegments = [...paragraph.lineSegments, ...group.lineSegments]
      else delete merged.lineSegments
      if (paragraph.lines && group.lines) merged.lines = [...paragraph.lines, ...group.lines]
      else delete merged.lines
      joined[joined.length - 1] = merged
    } else {
      joined.push(group)
    }
    lastLine = group
  }
  return joined
}

/**
 * The groups the Log has for the scan drawn now (the overlay's annotations, as `normalizeOcrResult`
 * left them): an engine's blocks as they are, or the words and lines grouped as `logGroups` groups
 * them for the Log. Read along's full-screen dictionary reads its sections from these.
 */
export function scanGroups(annotations: Annotation[], grouping: Partial<GroupingSettings> = {}): OcrGroup[] {
  const blocks = annotations.filter((a) => a.granularity === 'block')
  return logGroups(
    {
      geometry: true,
      textAnnotations: annotations,
      groups: blocks.map((a, index) => ({
        id: a.groupId ?? `group-${index}`,
        text: a.description,
        bbox: null,
        orientation: a.orientation === 'vertical' ? 'vertical' : 'horizontal'
      }))
    },
    grouping
  )
}

type Pieces = { text: string }[]

/** Every text a result holds: the full text, the groups' and their lines' and pieces', and the
    annotations' and their pieces'. Each new text field of `OcrGroup` or `Annotation` belongs here. */
function* textsOf(result: OcrResult): Generator<string> {
  const pieces = function* (lists: (Pieces | undefined)[]) {
    for (const list of lists) for (const piece of list ?? []) yield piece.text
  }
  yield result.fullText
  for (const g of result.groups) {
    yield g.text
    yield* g.lines ?? []
    yield* pieces(g.lineSegments ?? [])
  }
  for (const a of result.textAnnotations) {
    yield a.description
    yield* a.lineTexts ?? []
    yield* pieces([a.segments, ...(a.lineSegments ?? [])])
  }
}

/** `result` with every text `textsOf` names passed through `fix`; boxes and the rest as they are. */
function mapTexts(result: OcrResult, fix: (text: string) => string): OcrResult {
  const pieces = <T extends Pieces>(list: T): T => list.map((piece) => ({ ...piece, text: fix(piece.text) })) as T
  return {
    ...result,
    fullText: fix(result.fullText),
    groups: result.groups.map((g) => ({
      ...g,
      text: fix(g.text),
      ...(g.lines && { lines: g.lines.map(fix) }),
      ...(g.lineSegments && { lineSegments: g.lineSegments.map(pieces) })
    })),
    textAnnotations: result.textAnnotations.map((a) => ({
      ...a,
      description: fix(a.description),
      ...(a.lineTexts && { lineTexts: a.lineTexts.map(fix) }),
      ...(a.segments && { segments: pieces(a.segments) }),
      ...(a.lineSegments && { lineSegments: a.lineSegments.map(pieces) })
    }))
  }
}

/**
 * `language` is the language being read (absent: Japanese): it decides whether a group or line
 * the engine left unoriented may be vertical, and what goes between words grouped here. In a
 * language written only in the Latin alphabet, a Cyrillic or Greek letter the engine read in
 * place of a Latin one it looks exactly like is put back (`estrellа` → `estrella`,
 * ui/latin-lookalikes.ts), so the word can be looked up. One letter for one, so it is done on the
 * finished result; a result with no lookalike in it (nearly every one) is returned as it is.
 */
export function normalizeOcrResult(raw: Partial<OcrResult>, engine: string, language?: string): OcrResult {
  const result = normalized(raw, engine, language)
  if (!writtenOnlyInLatin(language)) return result
  for (const text of textsOf(result)) if (hasLatinLookalike(text)) return mapTexts(result, restoreLatinLookalikes)
  return result
}

function normalized(raw: Partial<OcrResult>, engine: string, language?: string): OcrResult {
  const vertical = languageOf(language).vertical
  const supplied = Array.isArray(raw.groups) && raw.groups.some((g) => g && !g.inferred)
  const ids = new Set<string>()
  const groups: OcrGroup[] = supplied
    ? raw
        .groups!.filter((g) => g && typeof g.text === 'string' && g.text.trim())
        .map((g, i) => {
          const validBox =
            Array.isArray(g.bbox) &&
            g.bbox.length === 4 &&
            g.bbox.every(Number.isFinite) &&
            g.bbox[0] < g.bbox[2] &&
            g.bbox[1] < g.bbox[3]
          const bbox = validBox ? g.bbox : null
          let id = g.id || `group-${i}`
          while (ids.has(id)) id = `${id}-${i}`
          ids.add(id)
          const orientation =
            g.orientation === 'vertical' || g.orientation === 'horizontal'
              ? g.orientation
              : vertical && bbox && bbox[3] - bbox[1] > (bbox[2] - bbox[0]) * 1.5
                ? 'vertical'
                : 'horizontal'
          return { ...g, id, bbox, orientation }
        })
    : []
  const incoming = raw.textAnnotations ?? []
  const fragments = incoming.some((a) => a.granularity)
    ? incoming.filter((a) => a.granularity !== 'aggregate')
    : wordAnnotations(incoming)
  let annotations = fragments
    .filter(
      (a) =>
        a.description?.trim() &&
        a.boundingPoly?.vertices?.length &&
        a.boundingPoly.vertices.every((v) => Number.isFinite(v.x ?? 0) && Number.isFinite(v.y ?? 0))
    )
    .filter((a) => {
      const b = getBoundingBox(a)
      return b.width > 0 && b.height > 0
    })
  if (supplied) {
    // OneOCR can return hundreds of lines, each with several word fragments. Associate the
    // words once per result instead of filtering the entire page again for every line.
    const fragmentsByGroup = new Map<string | undefined, Annotation[]>()
    for (const fragment of fragments) {
      if (fragment.granularity !== 'fragment') continue
      const words = fragmentsByGroup.get(fragment.groupId)
      if (words) words.push(fragment)
      else fragmentsByGroup.set(fragment.groupId, [fragment])
    }
    annotations = groups
      .filter((g) => g.bbox)
      .map((g) => ({
        description: g.text,
        groupId: g.id,
        granularity: 'block',
        orientation: g.orientation,
        isVertical: g.orientation === 'vertical',
        // Where the engine found each line inside the block; grouped text is laid out on them.
        ...(Array.isArray(g.linePolygons) && g.linePolygons.length ? { linePolygons: g.linePolygons } : {}),
        // And the words on each line, which place the text past a gap OCR left out (a space).
        ...lineSegmentsOf(g, fragmentsByGroup),
        // And each line's own text, where the engine read the lines one by one.
        ...lineTextsOf(g),
        // And what it sits on, read from the frame (surface.rs), for Blend cards.
        ...(g.surface ? { surface: g.surface } : {}),
        boundingPoly: {
          vertices: [
            { x: g.bbox![0], y: g.bbox![1] },
            { x: g.bbox![2], y: g.bbox![1] },
            { x: g.bbox![2], y: g.bbox![3] },
            { x: g.bbox![0], y: g.bbox![3] }
          ]
        }
      }))
  } else if (annotations.length) {
    const inferred = logicalGroups(annotations, language)
    groups.push(...inferred.groups.map((g) => ({ ...g, inferred: true as const })))
    annotations = inferred.annotations.map((a) => {
      const segments = characterSegments(a)
      return segments ? { ...a, segments } : a
    })
  } else if (raw.fullText?.trim())
    groups.push({
      id: 'text-0',
      text: raw.fullText.trim(),
      bbox: null,
      orientation: 'horizontal'
    })
  annotations = withInkMargins(annotations, raw.engine || engine)
  const fullText = groups.map((g) => g.text).join('\n') || raw.fullText || ''
  // Preserve the existing aggregate-at-zero contract for downstream code.
  const aggregate = annotations.length
    ? {
        description: fullText,
        boundingPoly: annotations[0].boundingPoly,
        granularity: 'aggregate' as const
      }
    : null
  return {
    schemaVersion: 1,
    engine: raw.engine || engine,
    groups,
    fullText,
    textAnnotations: aggregate ? [aggregate, ...annotations] : [],
    geometry: raw.geometry !== false && annotations.length > 0
  }
}
