/**
 * A Log line's reading (Settings → Translation & AI → Reading): furigana over its kanji, or the
 * whole line in hiragana or romaji on a line under it, from the dictionary's own parse of the line. Yomitan's scanning parser (`parseText`, or the
 * Yomitan API's `/tokenize`) splits the line into the words a lookup would match and gives each
 * one furigana segments, `{text, reading}`, where `reading` is empty for kana and for text it
 * found no word for. Kana stay as they are, kanji become their reading, and text with no reading
 * (punctuation, a name not in the dictionary) is kept as written.
 */

export type ReadingMode = 'off' | 'furigana' | 'hiragana' | 'romaji'

/** A piece of a word as the parser split it: `reading` is empty where it reads as written. */
export interface ReadingSegment {
  text: string
  reading: string
}

/** One word of the line: its segments' readings joined, and whether it is only punctuation. */
export interface ReadingWord {
  text: string
  reading: string
  punctuation: boolean
  segments: ReadingSegment[]
}

/** A run of the line's text, with the furigana over it if it has any. */
export interface FuriganaRun {
  text: string
  reading?: string
}

interface Segment {
  text?: unknown
  reading?: unknown
}

const PUNCTUATION = /^[\p{P}\p{S}\s]+$/u

/** The scanning parser's content out of a `parseText` / `/tokenize` answer, or null. */
export function scanningContent(results: unknown): unknown[] | null {
  if (!Array.isArray(results)) return null
  const scan = results.find((result) => (result as { source?: unknown })?.source === 'scanning-parser') as
    | { content?: unknown }
    | undefined
  return Array.isArray(scan?.content) ? scan.content : null
}

/** The line's words with their readings, in order. */
export function readingWords(content: unknown[]): ReadingWord[] {
  const words: ReadingWord[] = []
  for (const token of content) {
    if (!Array.isArray(token)) continue
    let text = ''
    let reading = ''
    const segments: ReadingSegment[] = []
    for (const segment of token as Segment[]) {
      const value = typeof segment?.text === 'string' ? segment.text : ''
      const read = typeof segment?.reading === 'string' && segment.reading ? segment.reading : value
      text += value
      reading += read
      if (value) segments.push({ text: value, reading: read === value ? '' : read })
    }
    if (text) words.push({ text, reading, punctuation: PUNCTUATION.test(text), segments })
  }
  return words
}

/**
 * The reading line. Hiragana runs the words together, as Japanese is written, keeping katakana
 * words in katakana; romaji puts a space between words but none before punctuation.
 * `romanize` turns kana into romaji (wanakana's `toRomaji`, passed in so this stays dependency-free).
 */
export function readingLine(
  words: ReadingWord[],
  mode: Exclude<ReadingMode, 'off' | 'furigana'>,
  romanize: (kana: string) => string
): string {
  if (mode === 'hiragana') return words.map((word) => word.reading).join('')
  let line = ''
  for (const word of words) {
    const value = romanize(word.reading).trim()
    if (!value) continue
    line += line && !word.punctuation ? ` ${value}` : value
  }
  return line
}

const KANJI = /[\p{Script=Han}\u3005\u3006\u30f6]/u

/**
 * The line as runs of text, each kanji run with its furigana and the text between merged into
 * plain runs. Only text with a kanji in it gets furigana (a kana word the dictionary spells
 * differently does not). Null when the parse does not spell out `text` exactly, so the ruby
 * never shows text other than the line's own.
 */
export function furiganaRuns(words: ReadingWord[], text: string): FuriganaRun[] | null {
  const runs: FuriganaRun[] = []
  let spelled = ''
  for (const word of words) {
    for (const segment of word.segments) {
      spelled += segment.text
      if (segment.reading && KANJI.test(segment.text)) {
        runs.push({ text: segment.text, reading: segment.reading })
        continue
      }
      const last = runs.at(-1)
      if (last && last.reading === undefined) last.text += segment.text
      else runs.push({ text: segment.text })
    }
  }
  return spelled === text ? runs : null
}

/**
 * The runs inside `[start, end)` of the line, for a part of it drawn on its own (the text between
 * notebook chips). A furigana run cut by an edge keeps its text and loses its furigana.
 */
export function sliceRuns(runs: FuriganaRun[], start: number, end: number): FuriganaRun[] {
  const out: FuriganaRun[] = []
  let at = 0
  for (const run of runs) {
    const from = at
    const to = at + run.text.length
    at = to
    if (to <= start || from >= end) continue
    const whole = from >= start && to <= end
    const piece = whole ? run.text : run.text.slice(Math.max(start, from) - from, Math.min(end, to) - from)
    const last = out.at(-1)
    if (whole && run.reading !== undefined) out.push({ text: piece, reading: run.reading })
    else if (last && last.reading === undefined) last.text += piece
    else out.push({ text: piece })
  }
  return out
}
