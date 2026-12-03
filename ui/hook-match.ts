/**
 * Placing a hooked line on the overlay: OCR says *where* the text is, the hook says *what* it is.
 *
 * The Text Hooker (src-tauri/src/text_hook) gives the exact text of the game's dialogue, but no
 * position. Auto OCR gives positions, with misreads, and reads everything on screen: nameplates,
 * menus, HUD strings. This finds the block of OCR text that is the hooked line and replaces its
 * text with the hooked text, keeping OCR's line boxes, so the overlay shows the right words in the
 * right place.
 *
 * - **Candidates**: each OCR group, runs of groups stacked under each other (OCR may split a
 *   dialogue box in two), and runs of lines within a group (OCR, or the scene reading lines close
 *   together as one passage, may join two paragraphs of a page of text into one).
 * - **Score**: the longest common subsequence of the candidate's text and the hooked line, after
 *   folding width and dropping whitespace and punctuation. *Recall* is how much of the hooked line
 *   the candidate holds, *precision* how much of the candidate is the hooked line. Both must be
 *   high: a nameplate or a menu shares a few characters with the line but holds little of it, and
 *   a box that also takes in the nameplate holds more than the line. A subsequence, not exact
 *   containment, because OCR misreads a character here and there.
 * - **Replace**: the matched groups become one group with the hooked text, split across OCR's
 *   lines where OCR's line breaks fall in the alignment.
 *
 * No match is a result too: the caller then shows the line in its fallback box.
 */
import type { OcrGroup, Segment } from './ocr-result.js'
import type { Annotation } from './geometry.js'

/** Characters that never decide a match (whitespace and punctuation, which OCR drops or misreads). */
const IGNORED = /[\s\p{P}\p{S}]/u

function foldWidth(c: string): string {
  const code = c.codePointAt(0) ?? 0
  if (code >= 0xff01 && code <= 0xff5e) return String.fromCodePoint(code - 0xfee0)
  return c
}

/** The characters compared, with each one's index in the original text. */
export function normalized(text: string): { chars: string[]; at: number[] } {
  const chars: string[] = []
  const at: number[] = []
  let index = 0
  for (const raw of text) {
    const c = foldWidth(raw)
    // The long-vowel mark is a letter, not punctuation, for matching.
    if (c === 'ー' || !IGNORED.test(c)) {
      chars.push(c.toLowerCase())
      at.push(index)
    }
    index += raw.length
  }
  return { chars, at }
}

/**
 * A hooked line's text with its line breaks taken out, for a row or a block of one line. In
 * Japanese a break is nothing (the game wrapped a word in two: 自転 / 車). In a language that
 * spaces its words (`spaces`) a break between two words is a space; one at the very start is
 * nothing, as before. Matching never sees the difference: `normalized` drops whitespace on both
 * sides.
 */
function unbroken(text: string, spaces = false): string {
  return spaces ? text.replace(/^\s*\n\s*/, '').replace(/\s*\n\s*/g, ' ') : text.replace(/\n/g, '')
}

/** LCS alignment: pairs (index in a, index in b), in order. */
function align(a: string[], b: string[]): [number, number][] {
  const n = a.length
  const m = b.length
  // Lines are short (a dialogue box is a few hundred characters at most); cap to stay cheap.
  if (n === 0 || m === 0 || n * m > 400_000) return []
  const width = m + 1
  const table = new Uint16Array((n + 1) * width)
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] =
        a[i] === b[j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
    }
  }
  const pairs: [number, number][] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      pairs.push([i, j])
      i++
      j++
    } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) i++
    else j++
  }
  return pairs
}

export interface HookPlacement {
  /** The groups to draw: the matched ones replaced by one group carrying the hooked text. */
  groups: OcrGroup[]
  /** The new group's id, or null when nothing on screen is the hooked line. */
  matched: string | null
  recall: number
  precision: number
}

/** Least share of the hooked line a block must hold, and of the block that must be the line. */
export const MIN_RECALL = 0.6
export const MIN_PRECISION = 0.55

/** The text of each line of a group, as OCR read it. */
function groupLines(group: OcrGroup): string[] {
  const count = group.linePolygons?.length ?? 0
  if (group.lines && group.lines.length === count && count > 0) return group.lines
  if (count > 1) {
    const split = group.text.split('\n')
    if (split.length === count) return split
  }
  if (group.lineSegments && group.lineSegments.length === count && count > 0)
    return group.lineSegments.map((segments) => segments.map((s) => s.text).join(''))
  return [group.text]
}

function stacked(above: OcrGroup, below: OcrGroup): boolean {
  if (!above.bbox || !below.bbox || above.orientation !== below.orientation) return false
  const [ax0, ay0, ax1, ay1] = above.bbox
  const [bx0, by0, bx1, by1] = below.bbox
  if (above.orientation === 'vertical') {
    // Columns run right to left; the next one sits to the left, overlapping vertically.
    const gap = ax0 - bx1
    const size = Math.max(ax1 - ax0, bx1 - bx0)
    return gap > -size * 0.5 && gap < size * 1.5 && by0 < ay1 && by1 > ay0
  }
  const gap = by0 - ay1
  const size = Math.max((ay1 - ay0) / Math.max(1, above.linePolygons?.length ?? 1), 1)
  return gap > -size * 0.5 && gap < size * 1.6 && bx0 < ax1 && bx1 > ax0
}

/**
 * The runs of consecutive lines within a group of several, each as a group of its own (`#i-j`):
 * a block OCR (or the scene, which reads lines close together as one passage) made of two
 * paragraphs holds the line as only some of its lines.
 */
function lineRuns(group: OcrGroup): OcrGroup[] {
  const polygons = group.linePolygons ?? []
  const lines = groupLines(group)
  if (polygons.length < 2 || lines.length !== polygons.length || polygons.length > 16) return []
  const runs: OcrGroup[] = []
  for (let from = 0; from < lines.length; from++) {
    for (let to = from; to < lines.length; to++) {
      if (from === 0 && to === lines.length - 1) continue
      const points = polygons.slice(from, to + 1).flat()
      const xs = points.map(([x]) => x)
      const ys = points.map(([, y]) => y)
      runs.push({
        ...group,
        id: `${group.id}#${from}-${to}`,
        text: lines.slice(from, to + 1).join('\n'),
        bbox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
        linePolygons: polygons.slice(from, to + 1),
        lines: lines.slice(from, to + 1),
        lineSegments: group.lineSegments?.length === lines.length ? group.lineSegments.slice(from, to + 1) : undefined
      })
    }
  }
  return runs
}

/** Runs of up to four groups read in order, each stacked on the one before; and runs of lines. */
/** A row OCR split in two at a gap, joined back up ([`sideBySide`]): the groups it was made of. */
type Joined = OcrGroup & { parts?: string[] }

/** The widest gap along a row two blocks may have and be one line, in the row's heights. */
const ROW_GAP = 2.5

/**
 * Rows OCR split in two where the game left a gap (`「どうして？` and a U+3000 before `何が…`:
 * OneOCR read `「どうして?` and `何が…!?」` as two blocks at the full-width space), joined back up: each run of one-line
 * horizontal groups side by side on one row, the same height and at most [`ROW_GAP`] rows'
 * heights apart, as one group. Only the joins: the groups themselves stay candidates as they are
 * (a nameplate beside the dialogue is not part of it).
 */
/** Whether box `b` carries on the row box `a` is on, to its right ([`ROW_GAP`] heights at most). */
function rowBesides(a: number[], b: number[]): boolean {
  const [ax0, ay0, ax1, ay1] = a
  const [bx0, by0, , by1] = b
  const height = Math.min(ay1 - ay0, by1 - by0)
  const overlap = Math.min(ay1, by1) - Math.max(ay0, by0)
  return (
    height > 0 &&
    overlap > 0.6 * height &&
    Math.max(ay1 - ay0, by1 - by0) < 1.4 * height &&
    bx0 > ax0 &&
    bx0 - ax1 > -0.3 * height &&
    bx0 - ax1 < ROW_GAP * height
  )
}

/** A line polygon's box. */
function polygonBox(points: number[][]): [number, number, number, number] {
  return [
    Math.min(...points.map(([x]) => x)),
    Math.min(...points.map(([, y]) => y)),
    Math.max(...points.map(([x]) => x)),
    Math.max(...points.map(([, y]) => y))
  ]
}

/**
 * A row OCR split where a block of several rows ends or starts (ATRI's `「いい天気ね。` /
 * `絶好の潜水日和だわ。` as one block and `早速始める?」` beside its last row as another, at the gap
 * after 。), joined back up: the block with the one-row group carrying on its last row, or leading
 * its first. Only the joins, as `sideBySide`.
 */
function rowContinued(groups: OcrGroup[], spaces: boolean): Joined[] {
  const single = groups.filter(
    (g) => g.bbox && g.text.trim() && g.orientation !== 'vertical' && (g.linePolygons?.length ?? 1) <= 1
  )
  const out: Joined[] = []
  for (const block of groups) {
    const polygons = block.linePolygons ?? []
    const lines = groupLines(block)
    if (!block.bbox || block.orientation === 'vertical' || polygons.length < 2 || lines.length !== polygons.length)
      continue
    const last = polygons.length - 1
    for (const part of single) {
      if (part === block) continue
      const text = part.text.trim()
      const after = rowBesides(polygonBox(polygons[last]), part.bbox!)
      const before = !after && rowBesides(part.bbox!, polygonBox(polygons[0]))
      if (!after && !before) continue
      const row = after ? last : 0
      const joinedRow = after ? lines[row] + (spaces ? ' ' : '') + text : text + (spaces ? ' ' : '') + lines[row]
      const rowBox = polygonBox([...polygons[row], ...polygon(part.bbox!)])
      const rows = lines.map((line, i) => (i === row ? joinedRow : line))
      const b = block.bbox
      const p = part.bbox!
      out.push({
        id: after ? `${block.id}+${part.id}` : `${part.id}+${block.id}`,
        text: rows.join('\n'),
        bbox: [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[2]), Math.max(b[3], p[3])],
        orientation: 'horizontal',
        linePolygons: polygons.map((points, i) => (i === row ? polygon(rowBox) : points)),
        lines: rows,
        parts: after ? [block.id, part.id] : [part.id, block.id]
      })
    }
  }
  return out
}

function sideBySide(groups: OcrGroup[], spaces: boolean): Joined[] {
  const single = groups
    .filter((g) => g.bbox && g.text.trim() && g.orientation !== 'vertical' && (g.linePolygons?.length ?? 1) <= 1)
    .sort((a, b) => a.bbox![0] - b.bbox![0])
  const besides = (a: OcrGroup, b: OcrGroup): boolean => rowBesides(a.bbox!, b.bbox!)
  const out: Joined[] = []
  const taken = new Set<OcrGroup>()
  for (const first of single) {
    if (taken.has(first)) continue
    const run = [first]
    for (const next of single) {
      if (!taken.has(next) && !run.includes(next) && besides(run[run.length - 1], next)) run.push(next)
    }
    if (run.length < 2) continue
    for (const g of run) taken.add(g)
    const boxes = run.map((g) => g.bbox!)
    const bbox: [number, number, number, number] = [
      Math.min(...boxes.map((b) => b[0])),
      Math.min(...boxes.map((b) => b[1])),
      Math.max(...boxes.map((b) => b[2])),
      Math.max(...boxes.map((b) => b[3]))
    ]
    const text = run.map((g) => g.text.trim()).join(spaces ? ' ' : '')
    out.push({
      id: run.map((g) => g.id).join('+'),
      text,
      bbox,
      orientation: 'horizontal',
      linePolygons: [polygon(bbox)],
      lines: [text],
      parts: run.map((g) => g.id)
    })
  }
  return out
}

function candidates(groups: OcrGroup[], spaces = false): Joined[][] {
  const order = [...groups, ...sideBySide(groups, spaces), ...rowContinued(groups, spaces)]
    .filter((g) => g.bbox && g.text.trim())
    .sort((a, b) =>
      a.orientation === 'vertical' && b.orientation === 'vertical'
        ? b.bbox![0] - a.bbox![0]
        : a.bbox![1] - b.bbox![1] || a.bbox![0] - b.bbox![0]
    )
  const runs: Joined[][] = []
  for (let start = 0; start < order.length; start++) {
    const run = [order[start]]
    runs.push([...run])
    for (let next = start + 1; next < order.length && run.length < 4; next++) {
      if (!stacked(run[run.length - 1], order[next])) continue
      run.push(order[next])
      runs.push([...run])
    }
  }
  for (const group of order) for (const lines of lineRuns(group)) runs.push([lines])
  return runs
}

/**
 * Splits `hooked` across lines whose OCR texts are `ocrLines`, cutting where OCR's line breaks
 * fall in the alignment. Punctuation between two lines stays with the earlier one.
 */
export function splitAcrossLines(hooked: string, ocrLines: string[], spaces = false): string[] {
  if (ocrLines.length <= 1) return [hooked]
  // The game's own line breaks, when there are as many lines as OCR saw, are where it wrapped.
  const own = hooked.split('\n')
  if (own.length === ocrLines.length) return own
  const target = normalized(hooked)
  const pieces = ocrLines.map((line) => normalized(line).chars)
  const joined = pieces.flat()
  const pairs = align(joined, target.chars)
  const cuts: number[] = []
  let end = 0
  for (const piece of pieces.slice(0, -1)) {
    end += piece.length
    // The hooked character after the last one matched inside this line starts the next line.
    let next = cuts.at(-1) ?? 0
    for (const [i, j] of pairs) if (i < end) next = Math.max(next, j + 1)
    cuts.push(next)
  }
  const offset = (normIndex: number): number => (normIndex >= target.at.length ? hooked.length : target.at[normIndex])
  const out: string[] = []
  // In a language that spaces its words, the space where a line was cut is between two words,
  // not an indent: the next line starts on its word.
  const row = (piece: string): string =>
    spaces && out.length ? unbroken(piece, spaces).replace(/^\s+/, '') : unbroken(piece, spaces)
  let from = 0
  for (const cut of cuts) {
    let to = Math.max(from, offset(cut))
    // A line ends on its text: an indent (or a space) starts the next one.
    while (to > from && /\s/.test(hooked[to - 1])) to--
    out.push(row(hooked.slice(from, to)))
    from = to
  }
  out.push(row(hooked.slice(from)))
  return out
}

/** `[from, to)`: a stretch of a candidate's characters, as `normalized` counts them. */
type Span = [number, number]

/**
 * The stretch of `text` (a candidate's characters) the hooked line (`target`) spans, by their
 * alignment (`pairs`): from its first matched character to its last, and as many more at either
 * end as the line has there unmatched (a character OCR misread is still the line's). The first and
 * last matches go as far in as the same character allows: `した。たしかに` holds `たしかに` from
 * its second た, not its first.
 */
function spanOf(text: string[], target: string[], pairs: [number, number][]): Span | null {
  if (!pairs.length) return null
  let first = pairs[0][0]
  let last = pairs[pairs.length - 1][0]
  const j0 = pairs[0][1]
  const j1 = pairs[pairs.length - 1][1]
  if (pairs.length > 1) {
    for (let k = pairs[1][0] - 1; k > first; k--)
      if (text[k] === target[j0]) {
        first = k
        break
      }
    for (let k = pairs[pairs.length - 2][0] + 1; k < last; k++)
      if (text[k] === target[j1]) {
        last = k
        break
      }
  }
  return [Math.max(0, first - j0), Math.min(text.length, last + 1 + (target.length - 1 - j1))]
}

/** Where a bracket opens: it belongs with the text after it. */
const OPENING = /[「『（(【〈《〔［“‘]/u

/** How much of a row's length a character takes: a whole glyph, half for ASCII, none for a space. */
function advance(c: string): number {
  if (c === '\u3000') return 1
  if (/\s/u.test(c)) return 0
  return /[\x21-\x7e]/.test(c) ? 0.5 : 1
}

/**
 * Where each character of `line` is along it, from the pieces OCR boxed on the row (`segments`:
 * words, or single characters as OneOCR gives them), a piece's box shared evenly among its
 * characters: `[start, end]` by the UTF-16 offset of each character of `line` that is not
 * whitespace. Null when the pieces do not hold the row's characters, in order.
 */
function characterExtents(
  line: string,
  segments: Segment[] | null | undefined,
  vertical: boolean
): Map<number, [number, number]> | null {
  if (!segments?.length) return null
  const boxes: [number, number][] = []
  const read: string[] = []
  for (const seg of segments) {
    const chars = [...seg.text].filter((c) => !/\s/u.test(c))
    const [lo, hi] = vertical ? [seg.bbox[1], seg.bbox[3]] : [seg.bbox[0], seg.bbox[2]]
    const step = (hi - lo) / (chars.length || 1)
    chars.forEach((c, i) => {
      read.push(c)
      boxes.push([lo + i * step, lo + (i + 1) * step])
    })
  }
  const out = new Map<number, [number, number]>()
  let k = 0
  let offset = 0
  for (const c of line) {
    if (!/\s/u.test(c)) {
      if (read[k] !== c) return null
      out.set(offset, boxes[k++])
    }
    offset += c.length
  }
  return k === read.length ? out : null
}

/**
 * The rows of a candidate cut to the stretch the hooked line spans (`span`, in `normalized`
 * characters across all rows): rows wholly outside it go, and the first and last are cut where it
 * starts and ends. A row is cut at its characters' own boxes where OCR gave them (`segments`, one
 * list per row; OneOCR boxes each character), else in proportion to the characters OCR read on it
 * (a kana or a kanji is a whole glyph, an ASCII letter half one). A row's box is its ink's, so a
 * share drifts by up to a glyph towards the row's end (a short 「はい」 late in a row, #331).
 * Punctuation between two sentences stays with the one before (`た。`), an opening bracket with
 * the one after (`「星`). Null when nothing needs cutting.
 */
function cutRows(
  lines: string[],
  polygons: number[][][],
  [from, to]: Span,
  vertical: boolean,
  segments: (Segment[] | null)[] = []
): { lines: string[]; polygons: number[][][]; bbox: [number, number, number, number] } | null {
  const outLines: string[] = []
  const outPolygons: number[][][] = []
  let start = 0
  let changed = false
  lines.forEach((line, r) => {
    const { chars, at } = normalized(line)
    const end = start + chars.length
    const head = Math.max(0, from - start)
    const tail = Math.min(chars.length, to - start)
    start = end
    if (head >= tail) {
      if (chars.length) changed = true
      // A row of nothing but punctuation (a lone 」) between rows of the line stays.
      else if (outLines.length && end < to) {
        outLines.push(line)
        outPolygons.push(polygons[r])
      }
      return
    }
    let a = head > 0 ? at[head] : 0
    while (head > 0 && a > 0 && OPENING.test(line[a - 1])) a--
    let b = tail < chars.length ? at[tail] : line.length
    while (tail < chars.length && b > a && (OPENING.test(line[b - 1]) || /\s/u.test(line[b - 1]))) b--
    if (a === 0 && b === line.length) {
      outLines.push(line)
      outPolygons.push(polygons[r])
      return
    }
    changed = true
    // `a` and `b` are UTF-16 offsets; the weights are per code point.
    const upTo = (offset: number): number => {
      let sum = 0
      let i = 0
      for (const c of line) {
        if (i >= offset) break
        sum += advance(c)
        i += c.length
      }
      return sum
    }
    const total = upTo(line.length) || 1
    const xs = polygons[r].map(([x]) => x)
    const ys = polygons[r].map(([, y]) => y)
    let [x0, y0, x1, y1] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
    const [lo, hi] = vertical ? [y0, y1] : [x0, x1]
    // The first and last characters kept, by their own boxes where OCR gave them.
    const extents = characterExtents(line, segments[r], vertical)
    let first = a
    while (first < b && /\s/u.test(line[first])) first++
    let last = b - 1
    while (last > first && (/\s/u.test(line[last]) || (line.charCodeAt(last) & 0xfc00) === 0xdc00)) last--
    const startBox = a > 0 ? extents?.get(first) : undefined
    const endBox = b < line.length ? extents?.get(last) : undefined
    const cutLo = startBox?.[0] ?? lo + ((hi - lo) * upTo(a)) / total
    const cutHi = endBox?.[1] ?? lo + ((hi - lo) * upTo(b)) / total
    if (vertical) [y0, y1] = [cutLo, cutHi]
    else [x0, x1] = [cutLo, cutHi]
    outLines.push(line.slice(a, b))
    outPolygons.push(polygon([x0, y0, x1, y1]))
  })
  if (!changed || !outPolygons.length) return null
  const points = outPolygons.flat()
  return {
    lines: outLines,
    polygons: outPolygons,
    bbox: [
      Math.min(...points.map(([x]) => x)),
      Math.min(...points.map(([, y]) => y)),
      Math.max(...points.map(([x]) => x)),
      Math.max(...points.map(([, y]) => y))
    ]
  }
}

/**
 * Places `hooked` on the OCR groups: see the module comment. `spaces`: the language puts spaces
 * between words, so the hooked line's breaks become spaces in the placed text (`unbroken`).
 */
export function placeHookedLine(groups: OcrGroup[], hooked: string, spaces = false): HookPlacement {
  const target = normalized(hooked).chars
  const none: HookPlacement = { groups, matched: null, recall: 0, precision: 0 }
  if (target.length < 2) return none
  let best: {
    run: Joined[]
    recall: number
    precision: number
    score: number
    span: Span | null
    outside: number
  } | null = null
  for (const run of candidates(groups, spaces)) {
    const rowTexts = run.flatMap(groupLines)
    const polygonCount = run.reduce((n, g) => n + (g.linePolygons?.length ?? 0), 0)
    const rowChars = rowTexts.map((line) => normalized(line).chars)
    const text = run.flatMap((g) => normalized(g.text).chars)
    if (text.length === 0) continue
    const pairs = align(text, target)
    const common = pairs.length
    // Where the line is in the candidate: a page of text (a novel's, NVL) carries one sentence
    // on where the last left off, partway along a row, so the rows OCR boxed hold the sentences
    // before and after it too. Only the stretch the line spans counts against it, and its first
    // and last rows are cut to it below, where OCR's rows say where each character is.
    const rowsKnown =
      polygonCount === rowTexts.length && rowChars.reduce((n, chars) => n + chars.length, 0) === text.length
    const span = rowsKnown ? spanOf(text, target, pairs) : null
    const recall = common / target.length
    const precision = common / (span ? span[1] - span[0] : text.length)
    // Short lines (a word or two) must be read almost exactly.
    const minRecall = target.length < 6 ? 0.85 : MIN_RECALL
    if (recall < minRecall || precision < MIN_PRECISION) continue
    const score = (2 * recall * precision) / (recall + precision)
    // Of two that hold the line as well, the one with less else in it: the rows the line is on,
    // not those and the nameplate above them, nor the whole page around them.
    const outside = text.length - (span ? span[1] - span[0] : text.length)
    if (!best || score > best.score || (score === best.score && outside < best.outside))
      best = { run, recall, precision, score, span, outside }
  }
  if (!best) return none
  const run = best.run
  let lines = run.flatMap(groupLines)
  let polygons = run.flatMap((g) => g.linePolygons ?? [])
  const boxes = run.map((g) => g.bbox!)
  let bbox: [number, number, number, number] = [
    Math.min(...boxes.map((b) => b[0])),
    Math.min(...boxes.map((b) => b[1])),
    Math.max(...boxes.map((b) => b[2])),
    Math.max(...boxes.map((b) => b[3]))
  ]
  if (best.span) {
    // Each row's pieces with their boxes, where the engine gave them for every row of a group.
    const segments = run.flatMap((g) => {
      const rows = groupLines(g)
      return g.lineSegments?.length === rows.length ? g.lineSegments : rows.map(() => null)
    })
    const cut = cutRows(lines, polygons, best.span, run[0].orientation === 'vertical', segments)
    if (cut) ({ lines, polygons, bbox } = cut)
  }
  let rows = polygons.length === lines.length ? splitAcrossLines(hooked, lines, spaces) : undefined
  if (rows) {
    // An OCR line at either end that holds none of the hooked line is not part of it (a small
    // line just above the text box that OCR took in with it): it goes, with its box, so the
    // line's rows and its box are the game's own.
    let first = 0
    let last = rows.length - 1
    while (first < last && !rows[first].trim()) first++
    while (last > first && !rows[last].trim()) last--
    if (first > 0 || last < rows.length - 1) {
      rows = rows.slice(first, last + 1)
      polygons = polygons.slice(first, last + 1)
      const points = polygons.flat()
      bbox = [
        Math.min(...points.map(([x]) => x)),
        Math.min(...points.map(([, y]) => y)),
        Math.max(...points.map(([x]) => x)),
        Math.max(...points.map(([, y]) => y))
      ]
    }
  }
  const id = `hook:${run.map((g) => g.id).join('+')}`
  const placed: OcrGroup = {
    ...run[0],
    id,
    text: unbroken(hooked, spaces),
    bbox,
    linePolygons: rows ? polygons : run[0].linePolygons,
    lines: rows,
    // OCR's word boxes belong to OCR's text, not the hooked text.
    lineSegments: undefined,
    inferred: undefined
  }
  // A run of a group's lines takes the group's place.
  const used = new Set(run.flatMap((g) => g.parts ?? [g.id]).map((id) => id.replace(/#.*$/, '')))
  const index = groups.findIndex((g) => used.has(g.id))
  const rest = groups.filter((g) => !used.has(g.id))
  rest.splice(Math.max(0, Math.min(index, rest.length)), 0, placed)
  return { groups: rest, matched: id, recall: best.recall, precision: best.precision }
}

// ---------------------------------------------------------------------------- the overlay's side

/** The overlay's drawn annotations (`state.annotations`): index 0 may be the whole-text aggregate. */
type Ann = Annotation

function boxOf(a: Annotation): [number, number, number, number] {
  const xs = a.boundingPoly.vertices.map((v) => v.x ?? 0)
  const ys = a.boundingPoly.vertices.map((v) => v.y ?? 0)
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
}

const polygon = ([x0, y0, x1, y1]: number[]): number[][] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1]
]

/**
 * The OCR groups the drawn annotations make: an engine's blocks as they are, and fragments
 * (words or lines) gathered by their `groupId` into rows.
 */
export function annotationGroups(annotations: Annotation[]): OcrGroup[] {
  const words =
    annotations.length > 1 && annotations[0].granularity === 'aggregate' ? annotations.slice(1) : annotations
  const groups: OcrGroup[] = []
  const pieces = new Map<string, Annotation[]>()
  words.forEach((a, index) => {
    if (a.granularity === 'block') {
      groups.push({
        id: a.groupId ?? `block-${index}`,
        text: a.description,
        bbox: boxOf(a),
        orientation: a.orientation === 'vertical' ? 'vertical' : 'horizontal',
        linePolygons: a.linePolygons?.length ? a.linePolygons : [polygon(boxOf(a))],
        lines: a.lineTexts?.length ? a.lineTexts : undefined,
        // Each line's pieces with their boxes (OneOCR's characters), for cutting a row partway.
        lineSegments:
          a.lineSegments?.length === (a.linePolygons?.length || 1)
            ? a.lineSegments.map((line) =>
                line.map(({ text, bbox: [x0, y0, x1, y1] }) => ({ text, bbox: [x0, y0, x1, y1] as Segment['bbox'] }))
              )
            : undefined
      })
      return
    }
    const id = a.groupId ?? `fragment-${index}`
    let list = pieces.get(id)
    if (!list) pieces.set(id, (list = []))
    list.push(a)
  })
  for (const [id, members] of pieces) {
    const vertical = members.every((m) => m.orientation === 'vertical' || m.isVertical)
    // Rows (or columns): members whose spans across the line overlap.
    const rows: Annotation[][] = []
    const across = (a: Annotation): [number, number] => {
      const b = boxOf(a)
      return vertical ? [b[0], b[2]] : [b[1], b[3]]
    }
    for (const member of [...members].sort((a, b) =>
      vertical ? boxOf(b)[0] - boxOf(a)[0] : boxOf(a)[1] - boxOf(b)[1]
    )) {
      const [s, e] = across(member)
      const row = rows.find((r) => {
        const [rs, re] = across(r[0])
        return Math.min(e, re) - Math.max(s, rs) > 0.4 * Math.min(e - s, re - rs)
      })
      if (row) row.push(member)
      else rows.push([member])
    }
    const along = (a: Annotation): number => (vertical ? boxOf(a)[1] : boxOf(a)[0])
    const rowBoxes = rows.map((row) => {
      const boxes = row.map(boxOf)
      return [
        Math.min(...boxes.map((b) => b[0])),
        Math.min(...boxes.map((b) => b[1])),
        Math.max(...boxes.map((b) => b[2])),
        Math.max(...boxes.map((b) => b[3]))
      ]
    })
    const lines = rows.map((row) =>
      [...row]
        .sort((a, b) => along(a) - along(b))
        .map((m) => m.description)
        .join('')
    )
    groups.push({
      id,
      text: lines.join('\n'),
      bbox: [
        Math.min(...rowBoxes.map((b) => b[0])),
        Math.min(...rowBoxes.map((b) => b[1])),
        Math.max(...rowBoxes.map((b) => b[2])),
        Math.max(...rowBoxes.map((b) => b[3]))
      ],
      orientation: vertical ? 'vertical' : 'horizontal',
      linePolygons: rowBoxes.map(polygon),
      lines
    })
  }
  return groups
}

// ------------------------------------------------------------------------------- speakers' names

/** A hooked line with its speaker's name, as visual novels send it: `アキ「……」`, or `「……」\nアキ`. */
export interface Speech {
  name: string
  body: string
  /**
   * The game sent the name after the quote, on a line of its own (`trailingSpeaker`): a name
   * for certain, so the quote is shown alone whether or not OCR finds the name on screen.
   */
  after?: true
}

const QUOTES: Record<string, string> = { '「': '」', '『': '』', '（': '）', '(': ')', '“': '”' }

/**
 * The speaker's name and what they say, when the line is a short name and then one quote and
 * nothing else: `アキ「……」`, `【アキ】「……」`, `アキ：「……」`, `？？？「……」`. A name holds no
 * sentence punctuation (、。) nor a quote of its own, so narration around a quote
 * (`彼は「はい」と言った。`) is not a speech. Some narration still looks like one (`そして「……」`):
 * the caller only takes a speech as one where OCR finds the name apart from the quote.
 */
export function splitSpeaker(text: string): Speech | null {
  const chars = [...text.trim()]
  const open = chars.findIndex((c) => c in QUOTES)
  if (open === 0) return trailingSpeaker(chars)
  if (open < 1) return null
  return speech(chars.slice(0, open).join(''), chars.slice(open).join(''))
}

/**
 * Some games send the name after the quote, on a line of its own: `（……）\n蒼`. The name must be
 * set apart (a line break or a space), so narration that carries on after a quote
 * (`「はい」と言った。`) is not taken for one.
 */
function trailingSpeaker(chars: string[]): Speech | null {
  const end = chars.lastIndexOf(QUOTES[chars[0]])
  if (end < 2 || end === chars.length - 1) return null
  const after = chars.slice(end + 1).join('')
  if (!/^\s/u.test(after)) return null
  const found = speech(after, chars.slice(0, end + 1).join(''))
  return found && { ...found, after: true }
}

/** A name and a quote, when the name reads as one and the quote is whole. */
function speech(rawName: string, rawBody: string): Speech | null {
  let name = rawName.trim().replace(/^[：:\s]+|[：:\s]+$/gu, '')
  const bracketed = /^【(.+)】$/u.exec(name)
  if (bracketed) name = bracketed[1].trim()
  const body = rawBody.trim()
  if (!name || [...name].length > 16 || /[、。，．「」『』（）()【】\n]/u.test(name)) return null
  if ([...body].length < 3 || !body.endsWith(QUOTES[body[0]])) return null
  return { name, body }
}

/** How far apart two boxes are across and down; 0 where they overlap. */
const boxGap = (a: number[], b: number[]): { x: number; y: number } => ({
  x: Math.max(0, Math.max(a[0], b[0]) - Math.min(a[2], b[2])),
  y: Math.max(0, Math.max(a[1], b[1]) - Math.min(a[3], b[3]))
})

/** Every single line OCR read, as a group of its own. */
function eachLine(groups: OcrGroup[]): OcrGroup[] {
  return groups.flatMap((group) => {
    if ((group.linePolygons?.length ?? 1) <= 1) return [group]
    return lineRuns(group).filter((run) => run.linePolygons?.length === 1)
  })
}

/**
 * The speaker's name on screen, apart from what they say (`body`, where the quote was found): a
 * line of its own that reads as the name, near the quote (above it, or before it on its row, as a
 * nameplate is), or where the game showed a name before (`near`). Null when there is none: the
 * game shows the name inline, or OCR missed it.
 */
function findName(
  groups: OcrGroup[],
  name: string,
  body: [number, number, number, number],
  bodyLines: number,
  near: [number, number, number, number] | null,
  trailing: boolean = false
): OcrGroup | null {
  const target = normalized(name).chars
  if (!target.length) return null
  const line = (body[3] - body[1]) / Math.max(1, bodyLines)
  let best: { group: OcrGroup; score: number } | null = null
  for (const group of eachLine(groups)) {
    const box = group.bbox
    if (!box) continue
    const text = normalized(group.text).chars
    if (!text.length) continue
    const common = align(text, target).length
    const recall = common / target.length
    const precision = common / text.length
    // A short name must be read whole; a longer one may have a character misread.
    if (recall < (target.length <= 3 ? 1 : 0.7) || precision < 0.6) continue
    // Not one of the quote's own lines.
    const apart = boxGap(box, body)
    if (apart.x === 0 && apart.y === 0) continue
    const above =
      box[3] <= body[1] + line * 0.3 && body[1] - box[3] < line * 3 && box[0] < body[2] && box[2] > body[0] - line * 8
    const before =
      box[2] <= body[0] + line * 0.3 && body[0] - box[2] < line * 8 && box[1] < body[1] + line && box[3] > body[1]
    const there = near !== null && boxGap(box, near).x < line * 2 && boxGap(box, near).y < line
    // A name the game sends after the quote may also be drawn under it, or after its last row.
    const below =
      trailing &&
      box[1] >= body[3] - line * 0.3 &&
      box[1] - body[3] < line * 3 &&
      box[0] < body[2] + line * 8 &&
      box[2] > body[0]
    const after =
      trailing &&
      box[0] >= body[2] - line * 0.3 &&
      box[0] - body[2] < line * 8 &&
      box[1] < body[3] &&
      box[3] > body[3] - line
    if (!above && !before && !below && !after && !there) continue
    const score = (2 * recall * precision) / (recall + precision) + (there ? 0.1 : 0)
    if (!best || score > best.score) best = { group, score }
  }
  return best?.group ?? null
}

/**
 * The speaker's name read as a line of its own with nothing of the quote to go by: where the game
 * showed a name before (`near`), or, without that, a line that is the name with a line of
 * punctuation just under it (`lineUnder`), as a nameplate over 「……」 is.
 */
function nameAlone(groups: OcrGroup[], name: string, near: [number, number, number, number] | null): OcrGroup | null {
  const target = normalized(name).chars
  if (!target.length) return null
  let best: { group: OcrGroup; score: number } | null = null
  for (const group of eachLine(groups)) {
    const box = group.bbox
    if (!box) continue
    const text = normalized(group.text).chars
    const common = align(text, target).length
    const recall = common / target.length
    const precision = text.length ? common / text.length : 0
    if (recall < (target.length <= 3 ? 1 : 0.7) || precision < 0.8) continue
    const line = box[3] - box[1]
    const there = near ? boxGap(box, near).x < line * 2 && boxGap(box, near).y < line : lineUnder(groups, box) !== null
    if (!there) continue
    const score = (2 * recall * precision) / (recall + precision)
    if (!best || score > best.score) best = { group, score }
  }
  return best?.group ?? null
}

/** The line just under `box` (a nameplate) that holds little but punctuation, as 「……」 is read. */
function lineUnder(groups: OcrGroup[], box: [number, number, number, number]): OcrGroup | null {
  const line = box[3] - box[1]
  let best: { group: OcrGroup; gap: number } | null = null
  for (const group of eachLine(groups)) {
    const under = group.bbox
    if (!under || !group.text.trim() || normalized(group.text).chars.length > 2) continue
    const gap = under[1] - box[3]
    if (gap < -line * 0.3 || gap > line * 2.5) continue
    if (under[0] > box[2] + line * 8 || under[2] < box[0] - line * 8) continue
    if (!best || gap < best.gap) best = { group, gap }
  }
  return best?.group ?? null
}

export interface HookedAnnotations {
  /** What to draw: only the hooked line's block when it was found, else nothing. */
  annotations: Ann[]
  /** Where the line is on screen, in capture pixels; null when it was not found. */
  box: [number, number, number, number] | null
  recall: number
  precision: number
  /** The text the card shows: the hooked line, or what its speaker says when the name is apart. */
  shown: string
  /** The speaker's name where the game shows it, as OCR text to draw (empty without one). */
  names: Ann[]
  /** Where that name is, in capture pixels; null without one. */
  nameBox: [number, number, number, number] | null
}

/** A group as one drawn block, with the look (ink margins, typeface, surface) of what it came from. */
function blockOf(group: OcrGroup, annotations: Annotation[]): Ann {
  const members = new Set(
    group.id
      .replace(/^(hook|name):/, '')
      .split('+')
      .map((id) => id.replace(/#.*$/, ''))
  )
  const source =
    annotations.find((a) => a.groupId !== undefined && members.has(a.groupId)) ??
    annotations.find((a) => a.granularity !== 'aggregate')
  return {
    description: group.text,
    granularity: 'block',
    groupId: group.id,
    orientation: group.orientation,
    isVertical: group.orientation === 'vertical',
    linePolygons: group.linePolygons,
    ...(group.lines ? { lineTexts: group.lines } : {}),
    ...(source?.inkMargin ? { inkMargin: source.inkMargin } : {}),
    ...(source?.typeface ? { typeface: source.typeface } : {}),
    ...(source?.surface ? { surface: source.surface } : {}),
    boundingPoly: { vertices: polygon(group.bbox!).map(([x, y]) => ({ x, y })) }
  }
}

/**
 * The speaker's name drawn on the game's nameplate where OCR did not read it this time (a lone
 * character, say, which OCR finds only now and then): at the plate's place (`nameAt`, learned
 * from a reading that did find a name), as wide as the name at the plate's height.
 */
function plateName(name: string, nameAt: [number, number, number, number] | null, annotations: Annotation[]): Ann[] {
  if (!nameAt) return []
  const height = nameAt[3] - nameAt[1]
  if (!(height > 0)) return []
  const box: [number, number, number, number] = [nameAt[0], nameAt[1], nameAt[0] + height * [...name].length, nameAt[3]]
  return [
    blockOf(
      {
        id: 'name:plate',
        text: name,
        lines: [name],
        bbox: box,
        orientation: 'horizontal',
        linePolygons: [polygon(box)]
      },
      annotations
    )
  ]
}

/**
 * Places the hooked line on what OCR read. On a match the result is the one block, carrying the
 * hooked text on OCR's lines; everything else OCR read (menus, misreads) is dropped, because the
 * hooked line is the only text known to be right. No match: nothing.
 *
 * A line its speaker's name leads (`splitSpeaker`) where the game shows the name apart (a
 * nameplate over the text box): the block is the quote alone, where the quote is, and the name is
 * drawn as OCR text where the nameplate is (`names`), carrying the hooked name. `nameAt` is where
 * the game showed a name before, in capture pixels; `apart`, that it shows names so, takes the
 * quote alone even where OCR did not read the name. With `speakers` off (the reader turned
 * speakers' names off), every line is placed whole.
 */
export function hookAnnotations(
  annotations: Annotation[],
  hooked: string,
  {
    nameAt = null,
    apart = false,
    speakers = true,
    spaces = false
  }: {
    nameAt?: [number, number, number, number] | null
    apart?: boolean
    speakers?: boolean
    /** The language puts spaces between words (`placeHookedLine`). */
    spaces?: boolean
  } = {}
): HookedAnnotations {
  const groups = annotationGroups(annotations)
  const speech = speakers ? splitSpeaker(hooked) : null
  // A quote with (almost) nothing but punctuation in it (「……」, 「っ！」) has nothing to match by:
  // the name says where it is, the line just under it (what OCR made of the dots, if anything).
  if (speech && normalized(speech.body).chars.length < 2) {
    const name = nameAlone(groups, speech.name, nameAt)
    if (name?.bbox) {
      const names = [blockOf({ ...name, id: `name:${name.id}`, text: speech.name, lines: [speech.name] }, annotations)]
      const under = lineUnder(groups, name.bbox)
      if (under?.bbox) {
        const quote = { ...under, id: `hook:${under.id}`, text: speech.body, lines: [speech.body] }
        return {
          annotations: [blockOf(quote, annotations)],
          box: under.bbox,
          recall: 1,
          precision: 1,
          shown: speech.body,
          names,
          nameBox: name.bbox
        }
      }
      return { annotations: [], box: null, recall: 0, precision: 0, shown: speech.body, names, nameBox: name.bbox }
    }
    // Matched whole, such a line would be its name alone: on the nameplate, not the text box.
    const shown = apart || speech.after ? speech.body : hooked
    const names = shown === hooked ? [] : plateName(speech.name, nameAt, annotations)
    return { annotations: [], box: null, recall: 0, precision: 0, shown, names, nameBox: null }
  }
  if (speech) {
    const body = placeHookedLine(groups, speech.body, spaces)
    const group = body.groups.find((g) => g.id === body.matched)
    if (group?.bbox && body.recall >= 0.9 && body.precision >= 0.8) {
      const name = findName(groups, speech.name, group.bbox, group.linePolygons?.length ?? 1, nameAt, speech.after)
      if (name?.bbox || apart || speech.after) {
        const drawn = name?.bbox
          ? [blockOf({ ...name, id: `name:${name.id}`, text: speech.name, lines: [speech.name] }, annotations)]
          : plateName(speech.name, nameAt, annotations)
        return {
          annotations: [blockOf(group, annotations)],
          box: group.bbox,
          recall: body.recall,
          precision: body.precision,
          shown: speech.body,
          names: drawn,
          nameBox: name?.bbox ?? null
        }
      }
    }
  }
  // A name sent after the quote is never part of the card, wherever the quote is.
  const line = speech?.after ? speech.body : hooked
  const placement = placeHookedLine(groups, line, spaces)
  const group = placement.groups.find((g) => g.id === placement.matched)
  const rest = { recall: placement.recall, precision: placement.precision, shown: line, names: [], nameBox: null }
  if (!group?.bbox) return { annotations: [], box: null, ...rest }
  return { annotations: [blockOf(group, annotations)], box: group.bbox, ...rest }
}

/**
 * Which characters of `row` (the hooked line as the card shows it on one row) OCR's box covers,
 * from what OCR read of it (`read`): `[first, end)`, character indices. OCR drops a 「, a ？ or a
 * … at a line's ends now and then, and its box then starts or stops short of the line. Anchored
 * on the first and last two characters OCR read (one, where a line is that short); null when they
 * are not found in the row as read. A full-width form is its ASCII twin: OneOCR reads ？！ as `?!`
 * (Muv-Luv's `──ミサイル？！`, its `──` not read at all).
 */
export function readSpan(row: string, read: string | null | undefined): [number, number] | null {
  const chars = [...row].map(foldWidth)
  const ocr = [...String(read ?? '').replace(/\s/g, '')].map(foldWidth)
  if (!chars.length || !ocr.length) return null
  const at = (from: number, part: string[]): boolean => part.every((char, i) => chars[from + i] === char)
  const head = ocr.slice(0, Math.min(2, ocr.length))
  const tail = ocr.slice(-Math.min(2, ocr.length))
  let first = -1
  for (let i = 0; i + head.length <= chars.length && first < 0; i++) if (at(i, head)) first = i
  let end = -1
  for (let i = chars.length - tail.length; i >= 0 && end < 0; i--) if (at(i, tail)) end = i + tail.length
  return first >= 0 && end > first ? [first, end] : null
}

/**
 * Whether every character of `text` is a full-width one, a whole em in the card (CJK, kana, fullwidth
 * forms, and the dashes, ellipses and box-drawing lines Japanese fonts draw an em wide: \u2015, \u2026, \u2025, \u2500).
 */
export function fullWidth(text: string): boolean {
  return [...text].every((char) =>
    /[\u2015\u2025\u2026\u2500-\u257f\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff01-\uff60\uffe0-\uffe6]/u.test(
      char
    )
  )
}
