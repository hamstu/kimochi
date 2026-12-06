/** The Stats tab's export as text (`statsExport.ts` saves it): a row per reading day and session. */
import type { Bucket } from './statsModel'

const HEADER = ['date', 'session', 'characters', 'reading_minutes', 'lines']

/** A CSV field, quoted when it has to be. */
const field = (value: string | number): string => {
  const text = String(value)
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/**
 * The CSV of `buckets` from `start` to `end` (reading days, both included): a row per day and
 * session, oldest day first and the most read session first within it, reading time in minutes to
 * one decimal place.
 */
export function statsCsv(
  buckets: readonly Bucket[],
  { start, end, names }: { start: string; end: string; names: ReadonlyMap<string, string> }
): string {
  const rows = new Map<string, { day: string; session: string; chars: number; ms: number; lines: number }>()
  for (const b of buckets) {
    if (b.day < start || b.day > end) continue
    const key = `${b.day}\u0000${b.session}`
    const row = rows.get(key) ?? { day: b.day, session: b.session, chars: 0, ms: 0, lines: 0 }
    row.chars += b.chars
    row.ms += b.ms
    row.lines += b.lines
    rows.set(key, row)
  }
  const sorted = [...rows.values()].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : b.chars - a.chars))
  const lines = [HEADER.join(',')]
  for (const row of sorted) {
    lines.push(
      [
        row.day,
        field(names.get(row.session) ?? 'Untitled'),
        row.chars,
        Math.round(row.ms / 6_000) / 10,
        row.lines
      ].join(',')
    )
  }
  return `${lines.join('\r\n')}\r\n`
}
