/* eslint @typescript-eslint/explicit-function-return-type: "off" -- Plain JS test helpers. */
/**
 * The overlay's text lines up with the source text it was read from, for every OCR engine.
 *
 * The fixtures (scripts/fixtures/overlay-alignment/; where they come from is in the header of
 * scripts/measure-overlay-alignment.mjs) are real answers from each engine for game-style images
 * whose true glyph positions are known. This lays each answer out
 * exactly as word mode does (`wordLayout` in render.js, through `mapAnnotations` and the engine's
 * ink margins), in the overlay font's own recorded metrics (glyphs.json), puts each glyph where
 * CSS would, and scores it against the truth with the same metrics the headless measurement uses
 * (scripts/measure-overlay-alignment.mjs, which also renders it in Chrome). No browser, no network.
 *
 * Errors are in glyphs: 0.1 is a tenth of a character out. The thresholds hold what the fit
 * achieves today with some room; the word-mode renderer it replaced (a font 0.7 × the box height,
 * letter spacing clamped to ±2 px, a 1.2× zoom on hover) was 0.15 (cloud) to 0.8 (MeikiOCR) of a
 * glyph out on average along the line on the same fixtures.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { load } from './load.mjs'
import { alignmentMetrics, summarize } from './overlay-alignment-metrics.mjs'

const FIXTURES = fileURLToPath(new URL('./fixtures/overlay-alignment/', import.meta.url))
const { wordLayout } = await load('render.js')
const { mapAnnotations } = await load('geometry.ts')
const { visibleAnnotations, DEFAULT_GROUPING } = await load('annotations.ts')
const { withInkMargins } = await load('ocr-result.ts')
const { SQUEEZE } = await load('text-layout.js')

/** The overlay font, from the metrics recorded in it: per character, as it draws (no kerning). */
const recorded = JSON.parse(readFileSync(path.join(FIXTURES, 'glyphs.json'), 'utf8'))
const fallback = (c) => (/[ -ɏ｡-ﾟ]/u.test(c) ? [0.56, 0.04, 0.52, 0.7, 0] : [1, 0.06, 0.94, 0.84, 0.08])
const glyph = (c) => (c in recorded.glyphs ? recorded.glyphs[c] : fallback(c))
const advance = (c) => (glyph(c) ?? fallback(c))[0]
function measure(text) {
  let ems = 0
  for (const c of text) ems += advance(c)
  return ems
}
measure.ink = (text) => {
  let at = 0
  let ink = null
  for (const c of text) {
    const g = glyph(c)
    if (g) {
      const [, start, end, ascent, descent] = g
      ink = ink
        ? {
            ...ink,
            start: Math.min(ink.start, at + start),
            end: Math.max(ink.end, at + end),
            ascent: Math.max(ink.ascent, ascent),
            descent: Math.max(ink.descent, descent)
          }
        : { start: at + start, end: at + end, ascent, descent }
    }
    at += advance(c)
  }
  return ink && { ...ink, advance: at, ...recorded.font }
}

/** Where CSS puts each glyph of a fitted run (overlay.html: line box, letter spacing, offsets). */
function drawn(run) {
  const out = []
  const f = run.fontSize
  let before = 0
  ;[...run.text].forEach((c, i) => {
    // A squeezed mark (text-layout.js SQUEEZE) is drawn with its blank half cut by margins.
    const [cutBefore, cutAfter] = run.squeeze?.includes(c) ? SQUEEZE.get(c) : [0, 0]
    before -= cutBefore
    const origin =
      (run.vertical ? run.rect.y : run.rect.x) + run.lead + f * before + run.spacing * i + (run.offsets?.[i] ?? 0)
    before += advance(c) - cutAfter
    if (!c.trim()) return
    if (run.vertical) {
      out.push({
        c,
        cx: run.rect.x + run.rect.width / 2 + run.shift,
        cy: origin + (f * advance(c)) / 2,
        ink: null,
        fontSize: f
      })
      return
    }
    const { fontAscent: a, fontDescent: d } = recorded.font
    const baseline = run.rect.y + run.shift + (run.rect.height - (a + d) * f) / 2 + a * f
    const [, start, end, ascent, descent] = glyph(c) ?? fallback(c)
    const ink = [origin + start * f, baseline - ascent * f, origin + end * f, baseline + descent * f]
    out.push({ c, cx: (ink[0] + ink[2]) / 2, cy: (ink[1] + ink[3]) / 2, ink, fontSize: f })
  })
  return out
}

/** Every fixture with its truth: `<sample>.<engine>.json` beside `<sample>.truth.json`. */
const fixtures = readdirSync(FIXTURES)
  .map((file) => file.match(/^([\w-]+)\.([\w-]+)\.json$/))
  .filter((match) => match && match[2] !== 'truth')
  .filter(([, sample]) => existsSync(path.join(FIXTURES, `${sample}.truth.json`)))
  .map(([file, sample, engine]) => ({
    sample,
    engine,
    truth: JSON.parse(readFileSync(path.join(FIXTURES, `${sample}.truth.json`), 'utf8')),
    ocr: JSON.parse(readFileSync(path.join(FIXTURES, file), 'utf8'))
  }))

/** Word mode's layout of one fixture, as overlay.js hands it over at its capture scale. */
function layout(fixture) {
  const scale = fixture.truth.scale ?? 1
  const { width, height } = fixture.truth
  const bounds = { x: 0, y: 0, width: width / scale, height: height / scale }
  const info = { full_width: width, full_height: height, crop_pixels: [0, 0, width, height], source_bounds: bounds }
  const annotations = visibleAnnotations(
    withInkMargins(fixture.ocr.textAnnotations, fixture.ocr.engine),
    DEFAULT_GROUPING
  )
  const mapped = mapAnnotations(info, annotations, bounds)
  return { mapped, runs: wordLayout(mapped, measure).flat(), scale }
}

const scored = fixtures
  .filter((fixture) => fixture.truth.lines.length)
  .map((fixture) => {
    const { runs, scale } = layout(fixture)
    return {
      sample: fixture.sample,
      engine: fixture.engine,
      mode: 'words',
      ...alignmentMetrics(fixture.truth, runs.flatMap(drawn), scale)
    }
  })

test('the corpus covers every engine', () => {
  const engines = new Set(fixtures.map((fixture) => fixture.engine))
  for (const engine of ['googlelens', 'cloud', 'meikiocr', 'mangaocr', 'livetext', 'oneocr-shape', 'screenai'])
    assert.ok(engines.has(engine), `no fixture for ${engine}`)
})

/**
 * Per engine, glyph-weighted over its samples: mean and 90th-percentile error along the line,
 * mean error across it, and the drawn size against the true one. Samples where the engine misread
 * most of the text (fewer than 60% of the glyphs matched) cannot be scored and are left out.
 */
const LIMITS = {
  cloud: { along: 0.06, p90: 0.12, across: 0.08 },
  googlelens: { along: 0.08, p90: 0.16, across: 0.06 },
  meikiocr: { along: 0.08, p90: 0.16, across: 0.06 },
  'oneocr-shape': { along: 0.06, p90: 0.1, across: 0.06 },
  // Measured 0.067 along, 0.132 p90, 0.047 across (Screen AI 153.7, its character boxes).
  screenai: { along: 0.08, p90: 0.16, across: 0.06 },
  // Measured 0.103 along, 0.222 p90 (chrono and pixel the worst, both 0.27); 0.2 and 0.42 allowed
  // before its boxes were followed past an ellipsis (#92).
  livetext: { along: 0.13, p90: 0.28, across: 0.1 },
  // Where its detector's line regions are clean. Its manga samples are held below.
  mangaocr: { along: 0.06, p90: 0.12, across: 0.06, samples: ['large'] }
}

for (const [engine, limit] of Object.entries(LIMITS)) {
  test(`${engine}: each glyph is drawn over the one it was read from`, () => {
    const rows = scored.filter(
      (row) => row.engine === engine && row.coverage >= 0.6 && (!limit.samples || limit.samples.includes(row.sample))
    )
    assert.ok(rows.length, 'scored on at least one sample')
    const [summary] = summarize(rows)
    const detail = rows.map((row) => `${row.sample} ${row.alongMean.toFixed(3)}`).join(', ')
    assert.ok(summary.alongMean <= limit.along, `mean along ${summary.alongMean.toFixed(3)} (${detail})`)
    assert.ok(summary.alongP90 <= limit.p90, `p90 along ${summary.alongP90.toFixed(3)}`)
    assert.ok(summary.acrossMean <= limit.across, `mean across ${summary.acrossMean.toFixed(3)}`)
    assert.ok(Math.abs(summary.sizeRatio - 1) <= 0.15, `size ratio ${summary.sizeRatio.toFixed(3)}`)
  })
}

test('every line is set at one size', () => {
  for (const row of scored)
    assert.ok(
      row.sizeSpread <= 0.02,
      `${row.sample}.${row.engine}: sizes on one line vary ${(row.sizeSpread * 100).toFixed(1)}%`
    )
})

test('a line read without word boxes still spans its box: single-line engines', () => {
  // Live Text and OneOCR answer a line per box; every glyph of the line still lands within a
  // third of a glyph of where it is, start to end.
  for (const row of scored.filter((r) => ['livetext', 'oneocr-shape'].includes(r.engine) && r.sample !== 'pixel'))
    assert.ok(row.alongP90 <= 0.6, `${row.sample}.${row.engine}: p90 ${row.alongP90.toFixed(3)}`)
})

test('every box, from every engine, is laid out inside itself with finite numbers', () => {
  for (const fixture of fixtures) {
    const { mapped, runs } = layout(fixture)
    assert.ok(runs.length >= mapped.length, `${fixture.sample}.${fixture.engine}: a box drew nothing`)
    for (const run of runs) {
      for (const key of ['fontSize', 'spacing', 'lead', 'shift'])
        assert.ok(Number.isFinite(run[key]), `${fixture.sample}.${fixture.engine}: ${key} of ${run.text}`)
      const along = run.vertical ? run.rect.height : run.rect.width
      // The ink runs from the box's start to its end: no glyph is drawn far outside it.
      for (const g of drawn(run)) {
        const at = (run.vertical ? g.cy - run.rect.y : g.cx - run.rect.x) / run.fontSize
        assert.ok(
          at > -0.75 && at < along / run.fontSize + 0.75,
          `${fixture.sample}.${fixture.engine}: ${g.c} of ${run.text} at ${at.toFixed(2)}`
        )
      }
    }
  }
})

/**
 * Manga OCR's detector reports line regions, not lines: in `bubble` (a real Quick Shot of one
 * speech bubble, two blocks of two columns with ruby beside every column, recorded before Manga
 * OCR read each line on its own) a ruby column, one column in three pieces, and two columns and
 * their ruby run together. Shared out over those as lines, the text was set at three sizes from 11
 * to 63 px in one bubble and drawn over the ruby. It is set as columns, a bubble at one size, over
 * its text. `vertical` is read as mokuro reads it, a column at a time, each set on its own.
 */
test('Manga OCR: a speech bubble is lettered as columns at one size, over its own text', () => {
  const fixture = fixtures.find((f) => f.sample === 'bubble' && f.engine === 'mangaocr')
  const { mapped, runs } = layout(fixture)
  const size = fixture.truth.lines[0].size
  assert.ok(
    runs.every((run) => run.vertical),
    'every run is a column'
  )
  // The first block's regions are good enough to find its two columns, and the break between them.
  assert.deepEqual(
    runs.slice(0, 2).map((run) => run.text),
    ['遥太郎くんの', '偏差値は３５。']
  )
  // One size per block; the bubble's two blocks within a quarter of each other and of the truth.
  const blockSizes = wordLayout(mapped, measure).map((block, index) => {
    const own = block.map((run) => run.fontSize)
    assert.ok(Math.max(...own) - Math.min(...own) < 0.01, `block ${index}: sizes ${own.map((s) => s.toFixed(1))}`)
    return own[0]
  })
  assert.ok(
    Math.max(...blockSizes) / Math.min(...blockSizes) <= 1.25,
    `block sizes ${blockSizes.map((s) => s.toFixed(1))}`
  )
  for (const s of blockSizes) assert.ok(s / size >= 0.85 && s / size <= 1.15, `size ${s.toFixed(1)} against ${size}`)
  // Every glyph is drawn over the bubble's text, none out past it.
  const truth = fixture.truth.lines.flatMap((line) => line.glyphs)
  const [x0, y0] = [Math.min(...truth.map((g) => g.x)), Math.min(...truth.map((g) => g.y))]
  const [x1, y1] = [Math.max(...truth.map((g) => g.x + g.w)), Math.max(...truth.map((g) => g.y + g.h))]
  for (const g of runs.flatMap(drawn))
    assert.ok(
      g.cx > x0 - size / 2 && g.cx < x1 + size / 2 && g.cy > y0 - size / 2 && g.cy < y1 + size / 2,
      `${g.c} at ${g.cx.toFixed(0)},${g.cy.toFixed(0)}`
    )
  for (const [sample, along] of [
    ['bubble', 0.8],
    ['vertical', 0.12]
  ]) {
    const row = scored.find((r) => r.sample === sample && r.engine === 'mangaocr')
    assert.ok(row.coverage >= 0.6, `${sample}: coverage ${row.coverage.toFixed(2)}`)
    assert.ok(row.alongMean <= along, `${sample}: mean along ${row.alongMean.toFixed(3)}`)
    assert.ok(row.sizeSpread <= 0.02, `${sample}: sizes on one column vary ${(row.sizeSpread * 100).toFixed(1)}%`)
  }
})

test('brackets and pauses a game sets in half a cell are drawn so, and the line stays on its glyphs', () => {
  // `halfwidth`: 「」『』、。 in half a cell, as many games set them (#92). Drawn full-width, each
  // pushed the rest of its line half a glyph along: Google Lens's glyphs were 0.2 of a glyph out.
  const fixture = fixtures.find((f) => f.sample === 'halfwidth' && f.engine === 'googlelens')
  const { runs } = layout(fixture)
  assert.ok(
    runs.some((run) => run.squeeze?.includes('「')),
    'the brackets were seen as half-width'
  )
  const row = scored.find((r) => r.sample === 'halfwidth' && r.engine === 'googlelens')
  assert.ok(row.alongMean <= 0.11, `mean along ${row.alongMean.toFixed(3)}`)
  // Live Text reads the ellipsis in 「ええと、その……『転送装置』って何？」 as six ・, each boxed a
  // third of a glyph wide and drawn a whole one: the glyphs after it are far off the line's even
  // pitch, and their boxes, all agreeing, are followed (they were dropped as misreads, and 『 was
  // drawn 1.6 glyphs from its own, 何？ 0.65 and 0.93).
  const live = fixtures.find((f) => f.sample === 'halfwidth' && f.engine === 'livetext')
  const line = live.truth.lines[1]
  const middle = line.glyphs[0].y + line.size / 2
  const glyphs = layout(live)
    .runs.flatMap(drawn)
    .filter((g) => Math.abs(g.cy - middle) < line.size / 2)
    .sort((a, b) => a.cx - b.cx)
  const read = glyphs.map((g) => g.c).join('')
  assert.equal(read, '「ええと、その・・・・・・『転送装置」って何？」')
  // From 『 on, drawn and true glyphs pair one to one (』 read as 」).
  const tail = glyphs.slice(read.indexOf('『'))
  const truths = line.glyphs.slice(line.glyphs.findIndex((g) => g.c === '『'))
  assert.equal(tail.length, truths.length)
  tail.forEach((g, i) => {
    const off = (g.cx - (truths[i].ink[0] + truths[i].ink[2]) / 2) / line.size
    assert.ok(Math.abs(off) <= 0.3, `${truths[i].c} drawn ${off.toFixed(2)} of a glyph from its own`)
  })
  // Full-width brackets stay full-width: no other sample's runs are squeezed.
  for (const other of fixtures.filter((f) => f.sample === 'dialogue')) {
    assert.ok(
      layout(other).runs.every((run) => !run.squeeze),
      `${other.engine} squeezed full-width brackets`
    )
  }
})

/**
 * A game line whose dashes are set narrower than the overlay draws them (#323): Muv-Luv sets each
 * ― of 「――兵站を軽視するとは……貴様は」 in about half a cell, and the overlay, whose fonts set it
 * a whole em, drew every glyph after the dashes up to half a glyph and more from its own. Built
 * here from the true cells (`dashTruth`) and boxed as each engine boxes it, with the engine's own
 * ink margins: MeikiOCR and OneOCR a box per character, Google Lens a box per word.
 */
const DASH_LINE = '【国連軍衛士２】「――兵站を軽視するとは……貴様は'
function dashTruth({ size = 36, tracking = 0.08, dash = 0.5 } = {}) {
  const y = 486
  const baseline = y + recorded.font.fontAscent * size
  let x = 80
  const glyphs = [...DASH_LINE].map((c) => {
    const narrow = c === '―'
    const width = (narrow ? dash : 1) * size
    // A narrow dash's ink fills its cell as the full-width one's does its own.
    const [, start, end, ascent, descent] = narrow ? [dash, 0.02 * dash, 0.98 * dash, 0.4, -0.33] : glyph(c)
    const g = {
      c,
      x,
      y,
      w: width,
      h: size,
      ink: [x + start * size, baseline - ascent * size, x + end * size, baseline + descent * size]
    }
    x += width + tracking * size
    return g
  })
  return { name: 'dash', width: 1280, height: 720, lines: [{ text: DASH_LINE, vertical: false, size, glyphs }] }
}

/** Boxes around runs of the truth's glyphs, with an engine's margins (INK_MARGINS) around their ink. */
function dashOcr(truth, engine, words) {
  const margins = { meikiocr: [0.12, 0, 0.05, 0], googlelens: [0.06, 0, 0.06, 0.03] }[engine] ?? [0, 0, 0, 0]
  const line = truth.lines[0]
  const s = line.size
  const top = Math.min(...line.glyphs.map((g) => g.ink[1])) - margins[2] * s
  const bottom = Math.max(...line.glyphs.map((g) => g.ink[3])) + margins[3] * s
  let at = 0
  const segments = words.map((text) => {
    const count = [...text].length
    const own = line.glyphs.slice(at, at + count)
    at += count
    return {
      text,
      bbox: [
        Math.min(...own.map((g) => g.ink[0])) - margins[0] * s,
        top,
        Math.max(...own.map((g) => g.ink[2])) + margins[1] * s,
        bottom
      ]
    }
  })
  const x0 = segments[0].bbox[0]
  const x1 = segments.at(-1).bbox[2]
  const polygon = [
    [x0, top],
    [x1, top],
    [x1, bottom],
    [x0, bottom]
  ]
  const vertices = polygon.map(([x, y]) => ({ x, y }))
  const block = {
    description: line.text,
    groupId: `${engine}-line-0`,
    orientation: 'horizontal',
    isVertical: false,
    boundingPoly: { vertices },
    // MeikiOCR answers a box per line with its characters; the others a block with its lines.
    ...(engine === 'meikiocr'
      ? { segments }
      : { granularity: 'block', linePolygons: [polygon], lineSegments: [segments] })
  }
  return {
    engine,
    fullText: line.text,
    textAnnotations: [{ description: line.text, boundingPoly: { vertices }, granularity: 'aggregate' }, block]
  }
}

/** How far each glyph is drawn from its own, in glyphs, along the line, in reading order. */
function dashErrors(truth, ocr) {
  const { runs } = layout({ truth, ocr })
  const glyphs = runs.flatMap(drawn).sort((a, b) => a.cx - b.cx)
  const line = truth.lines[0]
  const own = line.glyphs.filter((g) => g.c.trim())
  assert.equal(glyphs.map((g) => g.c).join(''), own.map((g) => g.c).join(''))
  return glyphs.map((g, i) => ({ c: g.c, off: (g.cx - (own[i].ink[0] + own[i].ink[2]) / 2) / line.size }))
}

const DASH_SHAPES = {
  meikiocr: [...DASH_LINE],
  'oneocr-shape': [...DASH_LINE],
  googlelens: [
    '【',
    '国連軍',
    '衛士',
    '２',
    '】',
    '「',
    '――',
    '兵站',
    'を',
    '軽視',
    'する',
    'と',
    'は',
    '……',
    '貴様',
    'は'
  ]
}

for (const [engine, words] of Object.entries(DASH_SHAPES)) {
  test(`${engine}: dashes a game sets in half a cell keep the glyphs after them on their own (#323)`, () => {
    const truth = dashTruth()
    const errors = dashErrors(truth, dashOcr(truth, engine, words))
    const worst = errors.reduce((a, b) => (Math.abs(b.off) > Math.abs(a.off) ? b : a))
    const report = errors.map((e) => `${e.c}${e.off.toFixed(2)}`).join(' ')
    assert.ok(Math.abs(worst.off) <= 0.2, `${worst.c} drawn ${worst.off.toFixed(2)} of a glyph from its own: ${report}`)
  })
}
