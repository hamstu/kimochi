import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load } from './load.mjs'

const { glyphGeometry, rowIndents, leadingSpaces, cellCentre, cellMargins } = await load('hook-glyphs.ts')

/** OCR's character boxes for `row` drawn from `start` (the first glyph's centre), `pitch` apart. */
function boxes(row, start, pitch, top, { ink = 0.7, skip = [], misread = {}, shift = 0 } = {}) {
  return [...row].flatMap((c, i) => {
    if (skip.includes(i)) return []
    const x = start + i * pitch + shift
    const half = (pitch * ink) / 2
    return [{ text: misread[i] ?? c, box: [x - half, top, x + half, top + pitch * 0.9] }]
  })
}
const near = (a, b, within = 0.5) => assert.ok(Math.abs(a - b) <= within, `${a} is not within ${within} of ${b}`)

test('a row of glyphs gives the pitch and where its first character is', () => {
  const row = 'そしてなにより、穂織の町は温泉が知られている。'
  const g = glyphGeometry([row], [[470, 900, 1400, 950]], boxes(row, 481.9, 38.9, 905))
  near(g.pitch, 38.9, 0.05)
  near(g.rows[0].start, 481.9)
  near(g.rows[0].middle, 925)
})

test("a quote's second row starts where the game starts it: under the first character after 「", () => {
  const rows = ['「あー……すみません。アタシはここいらに詳しくないんです', 'よ」']
  const pitch = 38.9
  const g = glyphGeometry(
    rows,
    [
      [470, 900, 1600, 950],
      [500, 952, 600, 1002]
    ],
    [...boxes(rows[0], 481.9, pitch, 905), ...boxes(rows[1], 481.9 + pitch, pitch, 957)]
  )
  near(g.rows[1].start - g.rows[0].start, pitch)
  near(g.rows[1].middle - g.rows[0].middle, 52)
})

test('misreads, missed characters and a box over two glyphs change nothing', () => {
  const row = '小京都とも呼ばれる、整備された街並みは、いい意味で'
  const g = glyphGeometry(
    [row],
    [[470, 900, 1600, 950]],
    [
      ...boxes(row, 481.9, 38.9, 905, { skip: [3, 4, 12], misread: { 6: '日', 9: '.' } }),
      // OCR merged two glyphs into one wide box.
      { text: 'され', box: [481.9 + 12 * 38.9 - 14, 905, 481.9 + 13 * 38.9 + 14, 940] }
    ]
  )
  near(g.pitch, 38.9, 0.1)
  near(g.rows[0].start, 481.9, 1)
})

test("a short line takes the pitch the game's long lines had", () => {
  const row = 'え、本当にそうかな？'
  // Few glyphs, and OCR a pixel or two off on each: their own slope would be off.
  const pieces = boxes(row, 500, 38.9, 905).map((p, i) => ({
    ...p,
    box: [p.box[0] + (i % 2 ? 2 : -2), p.box[1], p.box[2] + (i % 2 ? 2 : -2), p.box[3]]
  }))
  const g = glyphGeometry([row], [[480, 900, 900, 950]], pieces, 38.9)
  near(g.pitch, 38.9, 0.001)
})

test('too little or too loose a reading is no geometry', () => {
  assert.equal(glyphGeometry(['あい'], [[0, 0, 100, 40]], boxes('あい', 20, 40, 0)), null)
  const row = 'そしてなにより穂織の町は'
  const scattered = boxes(row, 100, 40, 0).map((p, i) => ({
    ...p,
    box: p.box.map((v, k) => (k % 2 ? v : v + (i % 2 ? 15 : -15)))
  }))
  assert.equal(glyphGeometry([row], [[0, 0, 600, 40]], scattered), null)
  assert.equal(glyphGeometry(['a', 'b'], [[0, 0, 1, 1]], []), null)
})

// Rows placed by OCR's row boxes (`rowIndents`): Muv-Luv Alternative's 決起の目的を… over 現実的な…
// (Ice's report), its second row a full-width space in. The game's ink of each row starts where
// OCR's row box does; the card's ink of each row starts `inkLefts` into its row.
const FONT = 30
const ROWS = ['決起の目的を達成するためには、オレ達を騙すっていう', '現実的な選択をしてもおかしくないはずだろう。']
const GAME = [100, 100 + FONT] // the second row a whole em in, as the game draws it

test('a row the game indents is indented on the card when the hooked text has no indent', () => {
  const indents = rowIndents(GAME, [1.5, 1.5], ROWS.map(leadingSpaces), 0, FONT)
  assert.deepEqual(indents, [0, FONT])
})

test('a row whose hooked text holds the indent (U+3000) is not indented twice', () => {
  const rows = [ROWS[0], `　${ROWS[1]}`]
  // The card's U+3000 inks nothing: its row's ink starts an em in, as the game's does.
  const indents = rowIndents(GAME, [1.5, FONT + 1.5], rows.map(leadingSpaces), 0, FONT)
  assert.deepEqual(indents, [0, 0])
})

test("OCR's geometry wins over the hooked text's indent when the two disagree", () => {
  // Two ASCII spaces in the hooked text (about an em on the card), the game indents two ems.
  const rows = [ROWS[0], `  ${ROWS[1]}`]
  const indents = rowIndents([100, 100 + 2 * FONT], [1.5, FONT + 1.5], rows.map(leadingSpaces), 0, FONT)
  near(indents[1], FONT)
  // And a hooked indent the game does not draw is taken back out.
  const flush = rowIndents([100, 100], [1.5, FONT + 1.5], ['a', '　b'].map(leadingSpaces), 0, FONT)
  near(flush[1], -FONT)
})

test("the card's letter-spacing moves a row's leading indent along with it", () => {
  // At 3 px of spacing the card's U+3000 is an em and 3 px wide: the row moves 3 px less.
  const indents = rowIndents([100, 100 + FONT + 3], [1.5, FONT + 1.5], [0, 1], 3, FONT)
  assert.deepEqual(indents, [0, 0])
})

test('rows OCR boxes a few pixels apart are not indented, and one row is never moved', () => {
  assert.deepEqual(rowIndents([100, 103, 98], [1.5, 1.5, 1.5], [0, 0, 0], 0, FONT), [0, 0, 0])
  assert.deepEqual(rowIndents([100], [1.5], [0], 0, FONT), [0])
})

test('more than two rows, each at its own depth', () => {
  const indents = rowIndents([100, 100 + FONT, 100 + FONT / 2, 100], [1.5, 1.5, 1.5, 1.5], [0, 0, 0, 0], 0, FONT)
  assert.deepEqual(indents, [0, FONT, FONT / 2, 0])
})

test('a 「 inks half an em into its row: a row under the character after it is an em in', () => {
  // The game's 「 inks at 115, the row below starts under あ at 131; the card's 「 inks 15 px in.
  const indents = rowIndents([115, 131], [15, 1], [0, 0], 0, FONT)
  near(indents[1], FONT)
})

test('no row boxes to go by, or a count that does not match: nothing is moved', () => {
  assert.deepEqual(rowIndents([100, 130], [1.5], [0, 0], 0, FONT), [0, 0])
  assert.deepEqual(rowIndents([], [], [], 0, FONT), [])
})

test('leading whitespace is counted in characters', () => {
  assert.equal(leadingSpaces('　現実的な'), 1)
  assert.equal(leadingSpaces('  abc'), 2)
  assert.equal(leadingSpaces('現実的な'), 0)
})

// Muv-Luv draws each ― of 「――兵站を…」 in half a cell and the ASCII 2 of its hooked 【国連軍衛士2】
// in a whole one (Ice's #323, measured off the screenshot: a 25.3 px pitch, the dashes 13.5 apart).
// Taken as one cell each, a row's glyphs before the dashes and after them are a cell apart from
// where the fit puts them, and the card's glyphs drift off the game's around them.
const MUV = '【国連軍衛士2】「――兵站を軽視するとは……貴様は'
const MUV_CELLS = [...MUV].map((c) => (c === '―' ? 0.5 : 1))
/** OCR's character boxes for `row` whose characters take `cells` of `pitch` each. */
function cellBoxes(row, cells, left, pitch, top) {
  let at = left
  return [...row].map((c, i) => {
    const width = cells[i] * pitch
    const x = at + width / 2
    at += width
    const half = (width * 0.7) / 2
    return { text: c, box: [x - half, top, x + half, top + pitch * 0.9] }
  })
}

test('characters a game sets narrower or wider than a cell are measured, each where it is (#323)', () => {
  const pitch = 25.3
  const g = glyphGeometry([MUV], [[115, 340, 690, 365]], cellBoxes(MUV, MUV_CELLS, 115, pitch, 342))
  near(g.pitch, pitch, 0.1)
  near(g.rows[0].start, 115 + pitch / 2)
  assert.deepEqual(g.rows[0].cells, MUV_CELLS)
  // Every glyph's centre, by the cells before it, on the game's.
  const centres = cellBoxes(MUV, MUV_CELLS, 115, pitch, 342).map((p) => (p.box[0] + p.box[2]) / 2)
  centres.forEach((x, i) => near(cellCentre(g, 0, i), x, 1))
})

test('a row set all on one grid keeps every cell whole, punctuation and all', () => {
  const row = '「――兵站を軽視するとは……貴様は訓練校で何を学んで来たんだッ！？」'
  const g = glyphGeometry([row], [[100, 900, 1500, 950]], boxes(row, 120, 38.9, 905))
  assert.ok(
    g.rows[0].cells.every((w) => w === 1),
    g.rows[0].cells.join(' ')
  )
})

test('half-width brackets and pauses are measured as half a cell', () => {
  const row = 'ルッカ「もう完成したよ。広場の奥へ行ってみて！」'
  const cells = [...row].map((c) => ('「」、。'.includes(c) ? 0.5 : 1))
  const g = glyphGeometry([row], [[80, 480, 980, 520]], cellBoxes(row, cells, 80, 37.4, 485))
  // The closing 」 has no glyph after it to say how wide it is: it keeps its whole cell.
  assert.deepEqual(g.rows[0].cells.slice(0, -1), cells.slice(0, -1))
})

test("the card gives each glyph the game's cell: a margin for every glyph its font draws otherwise", () => {
  // The card's font: kana and kanji an em, ― an em, an ASCII 2 a little over half.
  const fontPx = 22
  const pitch = 25.3
  const natural = [...MUV].map((c) => (c === '2' ? 0.56 : 1) * fontPx)
  const margins = cellMargins(MUV_CELLS, natural, pitch, fontPx)
  ;[...MUV].forEach((c, i) => {
    // With the card's letter-spacing (pitch less an em), each glyph's advance is its cells.
    near(natural[i] + (pitch - fontPx) + margins[i], MUV_CELLS[i] * pitch, 0.01)
  })
  assert.equal(margins.filter(Boolean).length, 3, 'only the dashes and the 2 are moved')
})

test('a line with too few kana and kanji is measured as before: every character a cell', () => {
  const row = 'HP 120/300 MP 40/80 LV 12'
  const g = glyphGeometry([row], [[100, 900, 1100, 950]], boxes(row, 120, 38.9, 905))
  near(g.pitch, 38.9, 0.05)
  near(g.rows[0].start, 120)
  assert.ok(g.rows[0].cells.every((w) => w === 1))
})

test('how wide ！？ and an ideographic space are comes from the glyphs around them, not OCR’s boxes', () => {
  // A game that sets every glyph in one grid (the e2e fake game: TextOutW, Yu Gothic, 28 px).
  // OneOCR's own boxes on win11-vm: it boxes no U+3000, and ！？ as one "!?" wider than their ink.
  // Placed by those boxes, ！ or ？ took half a cell and moved every glyph after it half a cell off.
  const read = {
    '「なんだと！？　貴様は訓練校で何を学ぶか」':
      '「63-77 な77-98 ん106-127 だ135-156 と164-185 !?193-248 貴268-297 様306-326 は331-351 訓360-380 練389-409 校418-439 で443-463 何472-493 を505-526 学526-547 ぶ559-580 か584-605 」609-622',
    '「どうして？　何があったのかな！？」':
      '「62-80 ど80-107 う112-131 し131-152 て160-181 ?189-217 何235-265 が273-294 あ303-323 っ328-349 た353-374 の382-403 か412-433 な441-466 !?473-517 」524-539'
  }
  for (const [row, boxes] of Object.entries(read)) {
    const pieces = boxes.split(' ').map((b) => {
      const [, text, l, r] = /^(.+?)(\d+)-(\d+)$/u.exec(b)
      return { text, box: [Number(l), 655, Number(r), 683] }
    })
    const g = glyphGeometry([row], [[62, 655, 622, 683]], pieces, null, 'oneocr')
    assert.equal(g.rows[0].cells.join(''), '1'.repeat([...row].length), row)
    // The game's 「 is drawn from x 50 in a frame whose client starts 8 px in: its cell's centre is 72.
    near(g.rows[0].start, 72, 9)
  }
})

test('glyphDrift: a card whose font draws each glyph half a pixel narrow drifts; the spacing it lacks puts it back', async () => {
  const { glyphDrift } = await load('hook-glyphs.ts')
  // Meant every 26.5 px; drawn every 26 px (WebKitGTK rounds the advance), from 3 px in.
  const targets = [Array.from({ length: 20 }, (_, i) => i * 26.5)]
  const measured = [Array.from({ length: 20 }, (_, i) => 3 + i * 26)]
  const drift = glyphDrift(targets, measured)
  assert.ok(Math.abs(drift.spacing - 0.5) < 1e-9)
  assert.ok(Math.abs(drift.shifts[0] + 3) < 1e-9)
  assert.ok(Math.abs(drift.worst - 6.5) < 1e-9, 'the last glyph 6.5 px off')
  assert.ok(drift.nudges[0].every((x) => x === 0))
})

test('glyphDrift: one odd glyph moves neither the spacing nor the row; a wrapped row is left alone', async () => {
  const { glyphDrift } = await load('hook-glyphs.ts')
  const targets = [Array.from({ length: 12 }, (_, i) => i * 30), Array.from({ length: 6 }, (_, i) => i * 30)]
  const odd = Array.from({ length: 12 }, (_, i) => i * 30 + (i >= 5 ? 4 : 0))
  const wrapped = [0, 30, 60, 0, 30, 60]
  const drift = glyphDrift(targets, [odd, wrapped])
  assert.equal(drift.rows, 1)
  assert.ok(Math.abs(drift.spacing) < 1e-9, `spacing ${drift.spacing}`)
  // The glyph drawn 4 px wide of an em: the glyph after it is nudged back, nothing else.
  assert.deepEqual(
    drift.nudges[0].map((x) => Math.round(x)),
    [0, 0, 0, 0, 0, -4, 0, 0, 0, 0, 0, 0]
  )
  assert.equal(drift.shifts[1], 0)
  assert.equal(glyphDrift([null], [[0, 1]]), null)
})
