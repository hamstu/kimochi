/**
 * Where the game draws each character of a hooked line, from OCR's character boxes: the Text
 * Hooker card's glyphs go exactly there (overlay.js `hookCardView`).
 *
 * A line's box says where its ink starts and ends, which puts the card's first and last glyphs
 * near the game's, but not the ones between (a few percent of spacing is a character by the end of
 * a long row), nor a row the game starts further in (a quote's second row, under the first
 * character after 「). OCR engines that box each character (OneOCR) say where every glyph is. Each
 * row's characters are matched to the hooked text's (in order, skipping what OCR misread or left
 * out), and a straight line fitted through their centres, robustly (medians, so a misread or a box
 * stretched over two glyphs changes nothing):
 *
 * - `pitch`: how far apart the game's glyphs are, centre to centre (one value for the line: a game
 *   sets its dialogue in one size);
 * - each row's `start`: where the centre of its first character is (wherever that character inks:
 *   a 「 is placed by the row's other glyphs, not by its own ink, which sits at its em's right);
 * - each row's `middle`: the centre of its box from top to bottom.
 *
 * Brackets and punctuation take no part in the fit: their ink is off their em's centre, and not
 * where the card's font puts it. Everything is in the reading's pixels.
 *
 * Checked on Senren＊Banka against the game's own white ink (pixels, not another engine): Screen
 * AI's character boxes and Google Lens's word boxes (split evenly here) are centred on the ink to a
 * pixel or two; OneOCR boxes each character a little left of its ink and narrower than it, its
 * centre about a fifth of a glyph short ([`CENTRE_BIAS`]).
 */

export interface GlyphPiece {
  /** One character, or a run of them (a word) the engine boxed together. */
  text: string
  /** [left, top, right, bottom] */
  box: number[]
}

export interface GlyphRow {
  /** The centre of the row's first character; null when OCR matched too little of the row. */
  start: number | null
  /** The vertical centre of the row's glyphs; null as `start`. */
  middle: number | null
  /** Characters the fit used. */
  used: number
  /**
   * How wide the game sets each character of the row, in cells (`pitch`s): 1 for kana and kanji,
   * and 1 or 0.5 for everything a game may set in half a cell (a ― or a bracket in half a cell, an
   * ASCII digit in a whole one), from where OCR found the glyphs around it ([`cellsOf`]). The
   * glyph after a narrow one is half a cell nearer, so its centre is at [`cellCentre`].
   */
  cells: number[]
  /** Each of those characters and the vertical centre of its box: the card's own glyphs' ink is
   * placed on them, glyph by glyph (an engine boxes a short kana lower, and the card's font draws
   * it lower too). */
  marks: { c: string; y: number }[]
}

export interface GlyphGeometry {
  pitch: number
  rows: GlyphRow[]
  /** The fit's typical error, in pixels: how far a matched glyph's centre is from the line. */
  error: number
}

/** Ink off its em's centre, or nothing to place: brackets, punctuation, spaces. */
const OFF_CENTRE = /[\s\p{P}\p{S}ー〜～]/u
/**
 * Punctuation whose ink is centred in its cell all the same: dashes, ellipses. Not ！ and ？, though
 * they are: OneOCR boxes ！？ as one "!?" wider than their ink, split evenly here, and either
 * centre put a half cell where the game has none (#323). The glyphs around them say how wide they
 * are (a proportional font draws ！ narrow: Muv-Luv's ＭＳ Ｐゴシック).
 */
const CENTRED = /[―—–‐…‥・]/u
/** Set a whole cell wide by every game: kana and kanji (the long vowel mark and small kana too). */
const WHOLE = /[\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Han}ー々〆〇]/u

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length >> 1
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function foldWidth(c: string): string {
  const code = c.codePointAt(0) ?? 0
  return code >= 0xff01 && code <= 0xff5e ? String.fromCodePoint(code - 0xfee0) : c
}

/** The longest common subsequence's pairs of indices. */
function align(a: string[], b: string[]): [number, number][] {
  const n = a.length
  const m = b.length
  if (n === 0 || m === 0 || n * m > 200_000) return []
  const width = m + 1
  const table = new Uint16Array((n + 1) * width)
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      table[i * width + j] =
        a[i] === b[j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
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

/** The widths a character may take, in cells: one, for kana and kanji; else a half or a whole one. */
const widthsOf = (c: string, whole: RegExp): number[] =>
  whole.test(c) ? [1] : /^[ \t]$/u.test(c) ? [1, 0.5, 0] : [1, 0.5]
/** Every character a whole cell: a row with too few kana and kanji to measure the rest against. */
const EVERY = /[^]/u
/** A width other than a whole cell is taken only where OCR shows it: the least it costs. */
const NARROW_COST = 1e-3
/** A box further than this from where the cells put it, in cells, is a misread: it costs no more. */
const OUTLIER = 0.5

/** Cells before each character of a row: the sum of the widths of those before it. */
export function cellsBefore(cells: number[]): number[] {
  const out: number[] = []
  let at = 0
  for (const w of cells) {
    out.push(at)
    at += w
  }
  return out
}

/**
 * Where the game draws character `i` of row `r`, its centre in the reading's pixels: the row's
 * `start` (the centre of its first character, were it a whole cell) and the cells before it.
 */
export function cellCentre(geometry: GlyphGeometry, r: number, i: number): number {
  const row = geometry.rows[r]
  const before = cellsBefore(row.cells)
  return (row.start ?? 0) + (before[i] + (row.cells[i] - 1) / 2) * geometry.pitch
}

/**
 * How wide the game sets each character of `text`, in cells, from where OCR found some of them
 * (`found`: [index, centre x], in order). A kana or kanji is a whole cell; anything else (a dash,
 * a bracket, a digit, a space) a half or a whole one, whichever puts the found glyphs where they
 * are, by the distance from each found glyph to the next: a ― in half a cell brings the glyph after
 * it half a cell nearer. Chosen together, by dynamic programming over the row (the state: half
 * cells from the last found glyph's centre), so a pair of glyphs in one and a half cells has one
 * half among them. Where nothing says (before the first found glyph, after the last), and between
 * two found glyphs as far apart as whole cells put them, every character is a whole cell, as
 * before. A box well off where any widths put it (a misread) costs only so much.
 */
export function cellsOf(text: string[], found: [number, number][], pitch: number, whole = WHOLE): number[] {
  const at = new Map(found.map(([i, x]) => [i, x]))
  // State: half cells from the last found glyph's centre to this character's start (-1: none yet).
  type Step = { cost: number; from: number; width: number }
  let states = new Map<number, Step>([[-1, { cost: 0, from: -1, width: 0 }]])
  const trail: Map<number, Step>[] = []
  let lastX = 0
  text.forEach((c, k) => {
    const next = new Map<number, Step>()
    const x = at.get(k)
    for (const [state, { cost }] of states)
      for (const width of widthsOf(c, whole)) {
        let added = width === 1 ? 0 : NARROW_COST
        let to: number
        if (x === undefined) to = state < 0 ? -1 : state + width * 2
        else {
          if (state >= 0) {
            const off = (x - lastX) / pitch - (state + width) / 2
            added += Math.min(off * off, OUTLIER * OUTLIER)
          }
          to = width
        }
        const total = cost + added
        const known = next.get(to)
        if (!known || total < known.cost) next.set(to, { cost: total, from: state, width })
      }
    if (x !== undefined) lastX = x
    trail.push(next)
    states = next
  })
  // Back from the cheapest end.
  let state = [...states].reduce((a, b) => (b[1].cost < a[1].cost ? b : a))[0]
  const cells = new Array<number>(text.length)
  for (let k = text.length - 1; k >= 0; k--) {
    const step = trail[k].get(state)!
    cells[k] = step.width
    state = step.from
  }
  return cells
}

/**
 * The margin, in px, the card gives each glyph of a row so it takes the game's cells (`cells`, of
 * `pitch` each): the card spaces its glyphs a pitch less an em apart, so a glyph its font draws an
 * em wide (`natural`, in px) in a whole cell needs none; a ― in half a cell, or an ASCII digit in a
 * whole one, takes the difference (negative: drawn into its neighbours' room, as the game draws
 * it). Half a pixel and less is none.
 */
export function cellMargins(cells: number[], natural: number[], pitch: number, fontPx: number): number[] {
  const spacing = pitch - fontPx
  return cells.map((w, i) => {
    const margin = w * pitch - (natural[i] ?? fontPx) - spacing
    return Math.abs(margin) <= 0.5 ? 0 : margin
  })
}

/** OCR's characters, each with its box: a piece of several characters is split evenly across. */
function characters(pieces: GlyphPiece[]): { c: string; x: number; y: number }[] {
  const out: { c: string; x: number; y: number }[] = []
  for (const piece of pieces) {
    const chars = [...piece.text].filter((c) => !/\s/u.test(c))
    if (!chars.length) continue
    const [x0, y0, x1, y1] = piece.box
    const w = (x1 - x0) / chars.length
    chars.forEach((c, i) => out.push({ c: foldWidth(c), x: x0 + (i + 0.5) * w, y: (y0 + y1) / 2 }))
  }
  return out
}

/**
 * The geometry of `rows` (the hooked line as the game breaks it, one string per row) from OCR's
 * `pieces` and each row's box (`rowBoxes`, [left, top, right, bottom], top row first). Null when
 * OCR's characters say too little: fewer than `MIN_GLYPHS` placed, or a fit too loose to trust.
 */
export function glyphGeometry(
  rows: string[],
  rowBoxes: number[][],
  pieces: GlyphPiece[],
  known: number | null = null,
  engine = ''
): GlyphGeometry | null {
  if (!rows.length || rows.length !== rowBoxes.length) return null
  // Each piece goes to the row whose box its centre is in, top to bottom.
  const byRow: GlyphPiece[][] = rows.map(() => [])
  for (const piece of pieces) {
    const cy = (piece.box[1] + piece.box[3]) / 2
    const cx = (piece.box[0] + piece.box[2]) / 2
    const r = rowBoxes.findIndex(
      ([x0, y0, x1, y1]) => cy >= y0 && cy <= y1 && cx >= x0 - (y1 - y0) && cx <= x1 + (y1 - y0)
    )
    if (r >= 0) byRow[r].push(piece)
  }
  // Each row's matched glyphs: [index in the row's text, centre x, centre y], those whose ink is
  // centred in their cell (not a bracket, a pause or a space, whose ink is off it).
  const texts = rows.map((row) => [...row])
  const matched = rows.map((row, r) => {
    const text = texts[r].map(foldWidth)
    const read = characters(byRow[r]).sort((a, b) => a.x - b.x)
    return align(
      text,
      read.map((g) => g.c)
    )
      .filter(([i]) => !OFF_CENTRE.test(text[i]) || CENTRED.test(text[i]))
      .map(([i, j]) => [i, read[j].x, read[j].y] as [number, number, number])
  })
  // Kana and kanji: a game sets them a whole cell each. They alone measure the pitch and place the
  // rows; the rest is measured against them.
  // A line with too few of them (a game in another script) is measured as it always was: every
  // character a cell, the pitch and the rows from every glyph whose ink is centred.
  const wholeCount = matched.reduce((n, glyphs, r) => n + glyphs.filter(([i]) => WHOLE.test(texts[r][i])).length, 0)
  const whole = wholeCount >= MIN_GLYPHS ? WHOLE : EVERY
  const anchors = matched.map((glyphs, r) =>
    glyphs.filter(([i]) => whole.test(texts[r][i]) && (whole === WHOLE || !OFF_CENTRE.test(texts[r][i])))
  )
  // The pitch: the median slope between glyphs of a row at least two apart, with only whole cells
  // between them where there are enough such pairs (a ― in half a cell between two glyphs would
  // make them look closer), else any.
  const slopes = (even: boolean): number[] => {
    const out: number[] = []
    anchors.forEach((glyphs, r) => {
      for (let a = 0; a < glyphs.length; a++)
        for (let b = a + 1; b < glyphs.length; b++) {
          const [ia, xa] = glyphs[a]
          const [ib, xb] = glyphs[b]
          if (ib - ia < 2) continue
          if (even && !texts[r].slice(ia, ib).every((c) => whole.test(c))) continue
          out.push((xb - xa) / (ib - ia))
        }
    })
    return out
  }
  const total = anchors.reduce((n, g) => n + g.length, 0)
  const even = slopes(true)
  const all = even.length >= 3 ? even : slopes(false)
  if (total < MIN_GLYPHS || all.length < 3) return null
  // A short line says little about the pitch (a few slopes, each off by OCR's pixel or two over a
  // short run): the pitch the game's long lines had (`known`), when there is one, is better.
  const pitch = known && total < OWN_PITCH_GLYPHS ? known : median(all)
  if (!(pitch > 0)) return null
  const bias = (CENTRE_BIAS[engine] ?? 0) * pitch
  // The glyphs that place the row: in a line measured as it always was, the anchors alone.
  const placing = whole === WHOLE ? matched : anchors
  const fitted = placing.map((glyphs, r) => {
    const cells = cellsOf(
      texts[r],
      glyphs.map(([i, x]) => [i, x - bias]),
      pitch,
      whole
    )
    const before = cellsBefore(cells)
    const own = anchors[r]
    // One glyph places a row, the pitch known from the others (a quote's last row, `よ」`).
    if (!own.length) return { start: null, middle: null, used: 0, marks: [], cells }
    return {
      // Where the first character's centre is, were it a whole cell: each glyph is that plus the
      // cells before it, and half its own less half a whole one (`cellCentre`).
      start: median(own.map(([i, x]) => x - (before[i] + (cells[i] - 1) / 2) * pitch)) - bias,
      // The row's box, not its glyphs': engines box a short kana (い, ら) lower than a kanji, so a
      // row of mostly kana would look lower than it is.
      middle: (rowBoxes[r][1] + rowBoxes[r][3]) / 2,
      used: glyphs.length,
      marks: glyphs.map(([i, , y]) => ({ c: texts[r][i], y })),
      cells
    }
  })
  if (fitted[0].start === null) return null
  const geometry = { pitch, rows: fitted, error: 0 }
  const residuals = placing.flatMap((glyphs, r) =>
    fitted[r].start === null ? [] : glyphs.map(([i, x]) => Math.abs(x - bias - cellCentre(geometry, r, i)))
  )
  const error = median(residuals)
  // Loose: OCR's characters were not where one straight row of glyphs would put them.
  if (error > pitch * MAX_ERROR) return null
  return { ...geometry, error }
}

/**
 * How far right of a glyph's ink an engine centres its box, in pitches (negative: to the left).
 * OneOCR's ヘ in Senren＊Banka: boxed 505–530 px, its ink 509–547 (a 39 px pitch).
 */
export const CENTRE_BIAS: Record<string, number> = { oneocr: -0.18 }

/** The fewest glyphs that measure a line's own pitch, when the game's is `known`. */
export const OWN_PITCH_GLYPHS = 14

/** The fewest glyphs a fit takes. */
const MIN_GLYPHS = 5
/** The loosest typical error a fit may have, in pitches. */
const MAX_ERROR = 0.2

/**
 * How far right of the card's first row each row of a wrapped line starts (a margin before the
 * row, hook-card.js), so each row's ink starts where OCR found the game's: a row the game indents
 * (現実的な… a full-width space in, under a full first row) is indented on the card too, by as
 * much. For an engine that boxes only lines, not characters (the glyphs then place the rows,
 * `glyphGeometry`).
 *
 * OCR's geometry decides, not the hooked text's whitespace, which varies by game: a row whose text
 * starts with the indent (a full-width space U+3000, spaces) already inks that far in on the card,
 * and is moved only by what the game's indent differs from it; a row whose text has none is moved
 * by all of it.
 *
 * - `rowLefts`: where the game's ink of each row starts (OCR's row boxes' left edges), in pixels;
 * - `inkLefts`: where the card's own ink of each row starts in its row at no letter-spacing (a
 *   leading U+3000, or the ink of a 「 well inside its em);
 * - `leads`: the whitespace characters each row starts with, each one a letter-spacing further in;
 * - `spacing`: the card's letter-spacing; `fontPx`: its size. A difference of less than
 *   [`ROW_INDENT_SNAP`] of an em is OCR's few pixels of give, not an indent: none.
 */
export function rowIndents(
  rowLefts: number[],
  inkLefts: number[],
  leads: number[],
  spacing: number,
  fontPx: number
): number[] {
  const n = rowLefts.length
  if (!n || inkLefts.length !== n || leads.length !== n) return rowLefts.map(() => 0)
  const ink = (i: number): number => inkLefts[i] + leads[i] * spacing
  return rowLefts.map((left, i) => {
    if (i === 0) return 0
    const indent = left - rowLefts[0] - (ink(i) - ink(0))
    return Math.abs(indent) < ROW_INDENT_SNAP * fontPx ? 0 : indent
  })
}

/** The whitespace a row starts with, in characters (U+3000, ASCII spaces, tabs). */
export const leadingSpaces = (row: string): number => [...(/^\s*/u.exec(row)?.[0] ?? '')].length

/** The least difference between two rows' starts that is an indent, in ems ([`rowIndents`]). */
export const ROW_INDENT_SNAP = 0.2

/**
 * How far the card's glyphs are from where they belong, and what puts them there (hook-card.js
 * `trueGlyphs`). The card spaces its glyphs on the assumption that its font draws each full-width
 * one exactly an em wide at exactly the size it asked for; WebKitGTK rounds a glyph's advance to a
 * whole pixel, a fallback font draws its own widths, and a row that would wrap shrinks the font
 * with the spacing left as it was. Each puts glyphs further and further off along the row: the card
 * drifts off the game's text.
 *
 * Measured where the card drew each glyph (`measured`: each row's glyphs' left edges from the text
 * box's left) against where it was meant to (`targets`, likewise; null where a row has none):
 * - `spacing`: the drift every glyph adds (px per glyph, to the letter-spacing): the median of the
 *   rows' steps two glyphs apart, so a single glyph drawn wider (every glyph after it a few pixels
 *   on) moves it not at all, and advances rounded alternately up and down still average out;
 * - `shifts`: where each row starts, the rest taken away (px, to its indent);
 * - `nudges`: what is left, a jump at one glyph (px before it, per row and glyph; 0 for none): the
 *   glyph a font draws wider or narrower than an em. Under [`NUDGE_MIN`] is none.
 * `worst` is the furthest any glyph was off. A row that wrapped (its lefts not increasing) is left
 * alone.
 */
export function glyphDrift(
  targets: (number[] | null)[],
  measured: (number[] | null)[]
): { spacing: number; shifts: number[]; nudges: number[][]; worst: number; rows: number } | null {
  const off = targets.map((row, r) => {
    const at = measured[r]
    if (!row || !at || at.length !== row.length || row.length < 2) return null
    if (at.some((x, i) => i > 0 && !(x > at[i - 1]))) return null
    return row.map((t, i) => t - at[i])
  })
  const used = off.filter(Boolean).length
  if (!used) return null
  const steps: number[] = []
  for (const d of off) if (d) for (let i = 0; i + 2 < d.length; i++) steps.push((d[i + 2] - d[i]) / 2)
  const spacing = steps.length ? median(steps) : 0
  const shifts = off.map((d) => (d ? median(d.map((x, i) => x - spacing * i)) : 0))
  const nudges = off.map((d, r) => {
    if (!d) return targets[r]?.map(() => 0) ?? []
    const rest = d.map((x, i) => x - spacing * i - shifts[r])
    // Each glyph's jump from the one before; the first's is the row's own (its shift).
    return rest.map((x, i) => {
      if (i === 0) return 0
      const jump = x - rest[i - 1]
      // A jump counts once the glyphs after it agree it is there: the next glyph is as far off.
      const next = rest[i + 1]
      const lasting = next === undefined || Math.abs(next - x) < NUDGE_MIN
      if (Math.abs(jump) < NUDGE_MIN || !lasting) return 0
      return jump
    })
  })
  const worst = Math.max(...off.flatMap((d) => (d ? d.map(Math.abs) : [0])))
  return { spacing, shifts, nudges, worst, rows: used }
}

/** The least jump at one glyph worth a margin of its own, in px. */
export const NUDGE_MIN = 1.5
