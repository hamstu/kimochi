/**
 * The Stats tab's Day range (frontend/main/stats/statsModel.ts): one reading day's reading, game
 * by game, with its total, for today or a day before it. Native gives each line its reading day
 * (`reading_day` in src-tauri/src/reading_history.rs, tested there with a session read across the
 * day's start); these are its sums, by reading day, session and hour.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const built = await build({
  entryPoints: [fileURLToPath(new URL('../frontend/main/stats/statsModel.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  alias: { '@texthooker': fileURLToPath(new URL('../frontend/texthooker', import.meta.url)) }
})
const { computeStats } = await import(
  `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`
)

const names = new Map([
  ['vn-a', 'Sakura no Uta'],
  ['vn-b', 'Subahibi']
])
const bucket = (
  day,
  session,
  hour,
  chars,
  ms,
  last = Date.parse(`${day}T${String(hour).padStart(2, '0')}:30:00Z`)
) => ({
  day,
  session,
  hour,
  chars,
  ms,
  lines: Math.max(1, Math.round(chars / 30)),
  last
})

// Two games on the 27th (one read twice, either side of the other), one the day before and after.
const buckets = [
  bucket('2026-11-26', 'vn-a', 21, 4_000, 2_400_000),
  bucket('2026-11-27', 'vn-a', 9, 3_000, 1_800_000),
  bucket('2026-11-27', 'vn-b', 14, 6_000, 3_000_000),
  bucket('2026-11-27', 'vn-a', 22, 2_000, 1_200_000),
  // After midnight, before the day's start: still the 27th's reading day, at hour 2.
  bucket('2026-11-27', 'vn-b', 2, 500, 300_000, Date.parse('2026-11-28T02:10:00Z')),
  bucket('2026-11-28', 'vn-b', 10, 1_000, 600_000)
]

test("a day's reading is split by game, most characters first, with the day's total", () => {
  const stats = computeStats(buckets, { range: 'day', today: '2026-11-28', day: '2026-11-27', names })
  assert.deepEqual(
    stats.sessions.map((s) => [s.name, s.chars, s.ms, s.lastDay]),
    [
      ['Subahibi', 6_500, 3_300_000, '2026-11-27'],
      ['Sakura no Uta', 5_000, 3_000_000, '2026-11-27']
    ]
  )
  assert.deepEqual({ chars: stats.range.chars, ms: stats.range.ms }, { chars: 11_500, ms: 6_300_000 })
  // Its hours are that day's only, the past-midnight stretch at 02:00.
  assert.equal(stats.hours[2].chars, 500)
  assert.equal(stats.hours[21].chars, 0, "the 26th's evening is not the 27th's")
  assert.equal(stats.hours[10].chars, 0, "the 28th's morning is not the 27th's")
  // The latest line of a game that day is its last read, past midnight included.
  assert.equal(stats.sessions[0].last, Date.parse('2026-11-28T02:10:00Z'))
})

test('a session read across the day start counts on each day by its lines', () => {
  const before = computeStats(buckets, { range: 'day', today: '2026-11-28', day: '2026-11-26', names })
  const after = computeStats(buckets, { range: 'day', today: '2026-11-28', day: '2026-11-27', names })
  assert.deepEqual(
    before.sessions.map((s) => [s.id, s.chars]),
    [['vn-a', 4_000]]
  )
  assert.equal(after.sessions.find((s) => s.id === 'vn-a').chars, 5_000)
})

test('the Day range opens on today, and the figures above it stay on today', () => {
  const stats = computeStats(buckets, { range: 'day', today: '2026-11-28', names })
  assert.deepEqual(
    stats.sessions.map((s) => [s.id, s.chars]),
    [['vn-b', 1_000]]
  )
  const past = computeStats(buckets, { range: 'day', today: '2026-11-28', day: '2026-11-27', names })
  assert.equal(past.today.chars, 1_000)
  assert.equal(past.week.chars, 16_500)
  assert.equal(past.series.length, 1)
  // A day after today is today.
  const future = computeStats(buckets, { range: 'day', today: '2026-11-28', day: '2026-12-01', names })
  assert.equal(future.range.chars, 1_000)
})

test('a day with nothing read is empty, not an error', () => {
  const stats = computeStats(buckets, { range: 'day', today: '2026-11-28', day: '2026-11-20', names })
  assert.deepEqual(stats.sessions, [])
  assert.deepEqual(stats.range, { chars: 0, ms: 0, lines: 0 })
  assert.ok(stats.hours.every((h) => h.chars === 0))
  assert.equal(stats.all.chars, 16_500, 'all time still counts every day')
  const none = computeStats([], { range: 'day', today: '2026-11-28', names })
  assert.deepEqual(none.sessions, [])
  assert.equal(none.range.chars, 0)
})

test('the other ranges still end today', () => {
  const week = computeStats(buckets, { range: 'week', today: '2026-11-28', day: '2026-11-20', names })
  assert.equal(week.range.chars, 16_500)
  assert.equal(week.series.length, 7)
})

test('a range counts its days read, out of the days it covers', () => {
  const day = computeStats(buckets, { range: 'day', today: '2026-11-28', day: '2026-11-27', names })
  assert.deepEqual([day.rangeDaysRead, day.rangeLength], [1, 1])
  const empty = computeStats(buckets, { range: 'day', today: '2026-11-28', day: '2026-11-20', names })
  assert.deepEqual([empty.rangeDaysRead, empty.rangeLength], [0, 1])
  const week = computeStats(buckets, { range: 'week', today: '2026-11-28', names })
  assert.deepEqual([week.rangeDaysRead, week.rangeLength], [3, 7])
})

test('a custom range covers the days chosen, ending today at the latest', () => {
  const span = computeStats(buckets, {
    range: 'custom',
    today: '2026-11-28',
    chosen: { from: '2026-11-26', to: '2026-11-27' },
    names
  })
  assert.deepEqual(
    [span.start, span.end, span.range.chars, span.rangeDaysRead, span.rangeLength],
    ['2026-11-26', '2026-11-27', 15_500, 2, 2]
  )
  assert.equal(span.series.length, 2)
  assert.equal(span.today.chars, 1_000, 'the figures for today stay on today')
  const late = computeStats(buckets, {
    range: 'custom',
    today: '2026-11-28',
    chosen: { from: '2026-11-27', to: '2026-12-05' },
    names
  })
  assert.deepEqual([late.start, late.end, late.range.chars], ['2026-11-27', '2026-11-28', 12_500])
})
