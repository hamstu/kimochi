/** The Stats tab's CSV export (frontend/main/stats/statsCsv.ts): a row per reading day and session. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const built = await build({
  entryPoints: [fileURLToPath(new URL('../frontend/main/stats/statsCsv.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node'
})
const { statsCsv } = await import(
  `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`
)

const names = new Map([
  ['vn-a', 'Sakura, no "Uta"'],
  ['vn-b', 'Subahibi']
])
const bucket = (day, session, hour, chars, ms, lines) => ({ day, session, hour, chars, ms, lines, last: 0 })

test("the range's reading, a row per day and session, hours summed, quoted where needed", () => {
  const csv = statsCsv(
    [
      bucket('2026-11-26', 'vn-a', 21, 4_000, 2_400_000, 100),
      bucket('2026-11-27', 'vn-a', 9, 3_000, 1_800_000, 90),
      bucket('2026-11-27', 'vn-b', 14, 6_000, 3_000_000, 200),
      bucket('2026-11-27', 'vn-a', 22, 2_000, 1_230_000, 60),
      bucket('2026-11-28', 'vn-b', 10, 1_000, 600_000, 30),
      bucket('2026-11-27', 'gone', 3, 10, 6_000, 1)
    ],
    { start: '2026-11-27', end: '2026-11-27', names }
  )
  assert.equal(
    csv,
    [
      'date,session,characters,reading_minutes,lines',
      '2026-11-27,Subahibi,6000,50,200',
      '2026-11-27,"Sakura, no ""Uta""",5000,50.5,150',
      '2026-11-27,Untitled,10,0.1,1',
      ''
    ].join('\r\n')
  )
})

test('a range with nothing read is the header alone', () => {
  assert.equal(
    statsCsv([], { start: '2026-11-01', end: '2026-11-30', names }),
    'date,session,characters,reading_minutes,lines\r\n'
  )
})
