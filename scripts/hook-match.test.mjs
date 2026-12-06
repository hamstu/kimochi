import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load } from './load.mjs'
const { fullWidth, placeHookedLine, readSpan, splitAcrossLines } = await load('hook-match.ts')
const { glyphGeometry } = await load('hook-glyphs.ts')

test('what OCR read of a line: the characters its box covers, when it dropped a bracket or a mark', () => {
  assert.deepEqual(readSpan('「だから、終わったんだって」', '「だから、終わったんだって」'), [0, 14])
  // A 「 and two ？ dropped at the start: the box starts at 春.
  assert.deepEqual(readSpan('「？？　春日が負けた？」', '春日が負けた？」'), [4, 12])
  // The closing 」 dropped.
  assert.deepEqual(readSpan('「あー。終わった」', '「あー。終わった'), [0, 8])
  // Muv-Luv: the ── not read, and ？！ read as ASCII.
  assert.deepEqual(readSpan('──ミサイル？！', 'ミサイル?!'), [2, 8])
  // OCR's spaces are not the line's.
  assert.deepEqual(readSpan('誰が美女だ誰が。', '誰が 美女だ誰が。'), [0, 8])
  // Ends it misread are not found: nothing to say where the box is.
  assert.equal(readSpan('誰が美女だ誰が。', '譜が美女だ誰が'), null)
  assert.equal(readSpan('誰が美女だ誰が。', ''), null)
})

test('full-width text is a whole em a character; anything else is not', () => {
  assert.equal(fullWidth('「？？　春日が負けた？」'), true)
  assert.equal(fullWidth('身長１９０をこえる部長の近藤。'), true)
  assert.equal(fullWidth('──ミサイル？！'), true, 'box-drawing dashes')
  assert.equal(fullWidth('「――兵站を……」'), true, 'dashes and ellipses')
  assert.equal(fullWidth('身長190をこえる'), false, 'half-width digits')
  assert.equal(fullWidth('Hello'), false)
})

/** An OCR group with one line polygon per text line, stacked from `y`. */
const group = (id, lines, x, y, size = 30) => ({
  id,
  text: lines.join('\n'),
  orientation: 'horizontal',
  bbox: [x, y, x + Math.max(...lines.map((l) => l.length)) * size, y + lines.length * size * 1.4],
  linePolygons: lines.map((l, i) => [
    [x, y + i * size * 1.4],
    [x + l.length * size, y + i * size * 1.4],
    [x + l.length * size, y + i * size * 1.4 + size],
    [x, y + i * size * 1.4 + size]
  ]),
  lines
})

// A nameplate over a two-line dialogue box, the HUD to the right, misreads
// in the OCR (a dropped 、).
const screen = () => [
  group('hud', ['AUTO SKIP LOG'], 1290, 820, 20),
  group('name', ['サクラ'], 430, 840),
  group('dialogue', ['「旅人は夢だけの記録となってもなおその町に集まり', 'お客様の約束に駆けつけたのです」'], 430, 880),
  group('menu', ['回想', '音楽'], 60, 50, 38)
]
const HOOKED = '「旅人は夢だけの記録となってもなおその町に集まり、\n　お客様の約束に駆けつけたのです」'

test('the hooked line replaces the dialogue box, not the nameplate, HUD or menu', () => {
  const placed = placeHookedLine(screen(), HOOKED)
  assert.equal(placed.matched, 'hook:dialogue')
  const box = placed.groups.find((g) => g.id === placed.matched)
  assert.deepEqual(box.lines, [
    '「旅人は夢だけの記録となってもなおその町に集まり、',
    '　お客様の約束に駆けつけたのです」'
  ])
  assert.deepEqual(placed.groups.map((g) => g.id).sort(), ['hook:dialogue', 'hud', 'menu', 'name'])
})

test('OCR misreads still place the line, and the exact hooked text is drawn', () => {
  const groups = [group('d', ['今日は描と一緒に学校へ行きます', '青い空と静かな海が好きです'], 50, 500)]
  const placed = placeHookedLine(groups, '今日は猫と一緒に学校へ行きます。青い空と静かな海が好きです。')
  assert.equal(placed.matched, 'hook:d')
  assert.deepEqual(placed.groups[0].lines, ['今日は猫と一緒に学校へ行きます。', '青い空と静かな海が好きです。'])
})

test('a dialogue box OCR split in two is matched as one', () => {
  const groups = [
    group('a', ['駅で傘を忘れちゃったんだけど'], 430, 880),
    group('b', ['その後の帰り道がかなり大変で覚えてない'], 430, 922)
  ]
  const placed = placeHookedLine(groups, '駅で傘を忘れちゃったんだけど、\nその後の帰り道がかなり大変で、覚えてない。')
  assert.equal(placed.matched, 'hook:a+b')
  assert.equal(placed.groups.length, 1)
  assert.deepEqual(placed.groups[0].lines, [
    '駅で傘を忘れちゃったんだけど、',
    'その後の帰り道がかなり大変で、覚えてない。'
  ])
})

test('a row OCR split where a block of rows ends is matched with the block', () => {
  // Screen AI on ATRI: the quote's two rows as one block, but the second row cut at the gap after
  // 。, its rest (早速始める?」) a block of its own beside the first block's last row.
  const size = 26
  const rows = group('a', ['「いい天気ね。', '絶好の潜水日和だわ。'], 255, 590, size)
  const rest = group('b', ['早速始める?」'], 255 + 10 * size + 24, 590 + size * 1.4, size)
  const groups = [
    group('name', ['キャサリン'], 212, 530, size),
    rows,
    rest,
    group('hud', ['Auto Skip Log'], 1090, 735, 16)
  ]
  const hooked = '「いい天気ね。\n絶好の潜水日和だわ。早速始める？」'
  const placed = placeHookedLine(groups, hooked)
  assert.equal(placed.matched, 'hook:a+b')
  assert.ok(placed.recall >= 0.9, `recall ${placed.recall}`)
  const box = placed.groups.find((g) => g.id === placed.matched)
  assert.deepEqual(box.lines, ['「いい天気ね。', '絶好の潜水日和だわ。早速始める？」'])
  assert.equal(box.linePolygons.length, 2, 'one polygon for each row')
  assert.equal(box.linePolygons[1][0][0], 255, 'the second row starts where its first block does')
  assert.equal(Math.max(...box.linePolygons[1].map(([x]) => x)), rest.bbox[2], 'and ends where the rest of it does')
  // A row beside the block's first row, leading it, is joined too.
  const lead = placeHookedLine(
    [
      group('q', ['「ねえ'], 100, 300, size),
      group('r', ['聞いてるの?', 'ちゃんと答えて」'], 100 + 3 * size + 20, 300, size)
    ],
    '「ねえ　聞いてるの？\nちゃんと答えて」'
  )
  assert.equal(lead.matched, 'hook:q+r')
})

test('a row OCR split in two at a full-width space is matched as one row', () => {
  // OneOCR on the e2e game: 「どうして? and the rest of the row as two blocks, at the gap the
  // game's ？ and U+3000 leave; the second row a block of its own.
  const groups = [
    group('name', ['ミサキ'], 52, 479),
    group('a', ['「どうして?'], 63, 570),
    group('b', ['はなとかわとがあったの!?」'], 245, 571),
    group('c', ['青い空と静かな海が好きです。'], 52, 630)
  ]
  const placed = placeHookedLine(groups, '「どうして？　はなとかわとがあったの！？」青い空と静かな海が好きです。')
  assert.equal(placed.matched, 'hook:a+b+c')
  assert.ok(placed.recall >= 0.9, `recall ${placed.recall}`)
  const box = placed.groups.find((g) => g.id === placed.matched)
  assert.deepEqual(box.lines, ['「どうして？　はなとかわとがあったの！？」', '青い空と静かな海が好きです。'])
  assert.equal(box.linePolygons.length, 2, 'one polygon for each row')
  assert.equal(box.linePolygons[0][0][0], 63, 'the first row starts at 「')
  assert.deepEqual(placed.groups.map((g) => g.id).sort(), ['hook:a+b+c', 'name'])
  // Too far apart to be one row (a nameplate left of the dialogue): not joined.
  const apart = placeHookedLine(
    [group('n', ['ミサキ'], 52, 570), group('d', ['今日は猫と一緒に学校へ行きます'], 400, 570)],
    '今日は猫と一緒に学校へ行きます。'
  )
  assert.equal(apart.matched, 'hook:d')
})

test('a line that is only some lines of one block (two paragraphs read as one) is just those lines', () => {
  const groups = [
    group(
      'page',
      [
        '小さな町には大きな川と古い橋があって、',
        '朝になると多くの人がその橋を渡っている。',
        '言うまでもなく、雨の日には足元に気をつけなければならない。',
        '町の人たちは必ず、少し遠回りをして駅へ向かっている。'
      ],
      545,
      200
    )
  ]
  const placed = placeHookedLine(
    groups,
    '言うまでもなく、雨の日には足元に気をつけなければならない。町の人たちは必ず、少し遠回りをして駅へ向かっている。'
  )
  assert.equal(placed.matched, 'hook:page#2-3')
  assert.equal(placed.recall, 1)
  assert.equal(placed.precision, 1)
  const box = placed.groups.find((g) => g.id === placed.matched)
  assert.equal(box.bbox[1], 200 + 2 * 30 * 1.4)
  assert.deepEqual(box.lines, [
    '言うまでもなく、雨の日には足元に気をつけなければならない。',
    '町の人たちは必ず、少し遠回りをして駅へ向かっている。'
  ])
})

test('nothing on screen is the line: no match, groups untouched', () => {
  const groups = screen()
  const placed = placeHookedLine(groups, '明日は友達と日本語の本を読みます。')
  assert.equal(placed.matched, null)
  assert.equal(placed.groups, groups)
})

test('the nameplate line itself matches only the nameplate', () => {
  const placed = placeHookedLine(screen(), 'サクラ')
  assert.equal(placed.matched, 'hook:name')
})

test('splitting keeps every character and puts punctuation with the earlier line', () => {
  assert.deepEqual(splitAcrossLines('ああ、いい。うう', ['ああ', 'いいうう']), ['ああ、', 'いい。うう'])
  assert.deepEqual(splitAcrossLines('一行', ['一行']), ['一行'])
})

const { hookAnnotations, annotationGroups } = await load('hook-match.ts')
const rect = (x0, y0, x1, y1) => ({
  vertices: [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 }
  ]
})
const aggregate = { description: 'all', granularity: 'aggregate', boundingPoly: rect(0, 0, 1, 1) }

test('block annotations: only the hooked block is drawn, with the hooked text on its lines', () => {
  const annotations = [
    aggregate,
    { description: 'サクラ', granularity: 'block', groupId: 'g1', boundingPoly: rect(430, 840, 520, 870) },
    {
      description: '「うっ……ま、だ……！」',
      granularity: 'block',
      groupId: 'g2',
      inkMargin: [0.1, 0, 0.05, 0],
      linePolygons: [
        [
          [430, 880],
          [700, 880],
          [700, 910],
          [430, 910]
        ]
      ],
      boundingPoly: rect(430, 880, 700, 910)
    },
    { description: 'AUTO SKIP LOG', granularity: 'block', groupId: 'g3', boundingPoly: rect(1290, 820, 1600, 845) }
  ]
  const hooked = hookAnnotations(annotations, '「うっ……ま、だ……！」')
  assert.equal(hooked.annotations.length, 1)
  assert.equal(hooked.annotations[0].description, '「うっ……ま、だ……！」')
  assert.deepEqual(hooked.annotations[0].inkMargin, [0.1, 0, 0.05, 0])
  assert.deepEqual(hooked.box, [430, 880, 700, 910])
})

test('word fragments of one group are gathered into rows before matching', () => {
  const word = (t, x0, y0) => ({
    description: t,
    granularity: 'fragment',
    groupId: 'w',
    boundingPoly: rect(x0, y0, x0 + t.length * 30, y0 + 30)
  })
  const annotations = [aggregate, word('今日は', 50, 500), word('猫と学校へ', 140, 502), word('行きます', 50, 545)]
  const groups = annotationGroups(annotations)
  assert.deepEqual(groups[0].lines, ['今日は猫と学校へ', '行きます'])
  const hooked = hookAnnotations(annotations, '今日は猫と学校へ行きます。')
  assert.deepEqual(hooked.annotations[0].lineTexts, ['今日は猫と学校へ', '行きます。'])
})

test('no match draws nothing', () => {
  const hooked = hookAnnotations(
    [aggregate, { description: 'AUTO SKIP LOG', granularity: 'block', boundingPoly: rect(0, 0, 100, 20) }],
    '今日は猫と学校へ行きます。'
  )
  assert.deepEqual(hooked.annotations, [])
  assert.equal(hooked.box, null)
})

const { splitSpeaker } = await load('hook-match.ts')

test('a line its speaker leads splits into name and quote; narration does not', () => {
  assert.deepEqual(splitSpeaker('アキ「―――海辺の町、ミナト・ハーバー」'), {
    name: 'アキ',
    body: '「―――海辺の町、ミナト・ハーバー」'
  })
  assert.deepEqual(splitSpeaker('【アキ】「はい」'), { name: 'アキ', body: '「はい」' })
  assert.deepEqual(splitSpeaker('アキ：『はい』'), { name: 'アキ', body: '『はい』' })
  assert.deepEqual(splitSpeaker('女性の声12「ふふっ。もう、ちょっと……待ってよ……」'), {
    name: '女性の声12',
    body: '「ふふっ。もう、ちょっと……待ってよ……」'
  })
  assert.deepEqual(splitSpeaker('？？？「誰？」'), { name: '？？？', body: '「誰？」' })
  assert.equal(splitSpeaker('「はい」'), null)
  assert.equal(splitSpeaker('彼は「はい」と言った。'), null)
  assert.equal(splitSpeaker('そう、「はい」'), null)
  assert.equal(splitSpeaker('壁の内側には、街があった。'), null)
})

test('a name the game sends after the quote, on a line of its own, splits too', () => {
  const thought = '（ん？　あ、鍵が落ちてる……！\n　もしかして、さっきの人のかな……？）'
  assert.deepEqual(splitSpeaker(`${thought}\n蒼`), { name: '蒼', body: thought, after: true })
  assert.deepEqual(splitSpeaker('「はい」\n【アキ】'), { name: 'アキ', body: '「はい」', after: true })
  assert.deepEqual(splitSpeaker('「はい」　女性の声12'), { name: '女性の声12', body: '「はい」', after: true })
  assert.equal(splitSpeaker('「はい」と言った。'), null)
  assert.equal(splitSpeaker('「はい」\nそう言って、彼は笑った。'), null)
  assert.equal(splitSpeaker('「はい」'), null)
})

// A nameplate over the text box: the scene reads the two as one passage, or apart.
const DIALOGUE = '「―――海辺の町、ミナト・ハーバー」'
const lines = (id, texts, x, y, size = 30) => ({
  description: texts.join('\n'),
  granularity: 'block',
  groupId: id,
  surface: { ink: 'light', top: '#000', bottom: '#111' },
  lineTexts: texts,
  linePolygons: texts.map((t, i) => [
    [x, y + i * 50],
    [x + t.length * size, y + i * 50],
    [x + t.length * size, y + i * 50 + size],
    [x, y + i * 50 + size]
  ]),
  boundingPoly: rect(x, y, x + Math.max(...texts.map((t) => t.length)) * size, y + (texts.length - 1) * 50 + size)
})

test('a speaker shown on a nameplate: the card is the quote, the name is OCR text on the plate', () => {
  for (const annotations of [
    [aggregate, lines('p', ['アキ', DIALOGUE], 600, 1300)],
    [aggregate, lines('n', ['アキ'], 600, 1300), lines('d', [DIALOGUE], 545, 1350)]
  ]) {
    const hooked = hookAnnotations(annotations, `アキ${DIALOGUE}`)
    assert.equal(hooked.shown, DIALOGUE)
    assert.equal(hooked.annotations[0].description, DIALOGUE)
    assert.equal(hooked.box[1], 1350)
    assert.equal(hooked.names.length, 1)
    assert.equal(hooked.names[0].description, 'アキ')
    assert.equal(hooked.nameBox[1], 1300)
  }
})

test('a name the game sends after the quote: the same card and nameplate, the plate above or below', () => {
  const quote = ['（ん？　あ、鍵が落ちてる……！', '　もしかして、さっきの人のかな……？）']
  const sent = `${quote.join('\n')}\n蒼`
  for (const [plate, y] of [
    [lines('n', ['蒼'], 600, 1300), 1300],
    [lines('n', ['蒼'], 600, 1460), 1460]
  ]) {
    const hooked = hookAnnotations([aggregate, plate, lines('d', quote, 545, 1350)], sent)
    assert.equal(hooked.shown, quote.join('\n'))
    assert.equal(hooked.box[1], 1350)
    assert.equal(hooked.names[0]?.description, '蒼')
    assert.equal(hooked.nameBox[1], y)
  }
  // OCR missed the plate (a lone character often is): still the quote alone, where it is.
  const missed = hookAnnotations([aggregate, lines('d', quote, 545, 1350)], sent)
  assert.equal(missed.shown, quote.join('\n'))
  assert.equal(missed.box[1], 1350)
  assert.deepEqual(missed.names, [])
  // Where the game showed a name before, the name is drawn there, as wide as itself.
  const known = hookAnnotations([aggregate, lines('d', quote, 545, 1350)], sent, { nameAt: [600, 1300, 660, 1330] })
  assert.equal(known.names[0]?.description, '蒼')
  assert.deepEqual(known.names[0].boundingPoly.vertices[0], { x: 600, y: 1300 })
  assert.deepEqual(known.names[0].boundingPoly.vertices[2], { x: 630, y: 1330 })
  assert.equal(known.nameBox, null)
  // Nothing read at all: the card still leaves the name out.
  assert.equal(hookAnnotations([aggregate], sent).shown, quote.join('\n'))
})

test('a name the game shows inline, or narration that looks like a speech, stays whole', () => {
  const inline = hookAnnotations([aggregate, lines('d', [`アキ${DIALOGUE}`], 545, 1350)], `アキ${DIALOGUE}`)
  assert.equal(inline.shown, `アキ${DIALOGUE}`)
  assert.deepEqual(inline.names, [])
  const narration = hookAnnotations(
    [aggregate, lines('d', ['そして「さようなら」'], 545, 1350)],
    'そして「さようなら」'
  )
  assert.equal(narration.shown, 'そして「さようなら」')
  assert.deepEqual(narration.names, [])
})

test('the name elsewhere on screen (a menu, another line) is not the speaker’s', () => {
  const far = hookAnnotations(
    [aggregate, lines('n', ['アキ'], 2400, 100), lines('d', [DIALOGUE], 545, 1350)],
    `アキ${DIALOGUE}`
  )
  assert.equal(far.shown, `アキ${DIALOGUE}`)
  // Where the game showed a name before, it is.
  const known = hookAnnotations(
    [aggregate, lines('n', ['アキ'], 2400, 100), lines('d', [DIALOGUE], 545, 1350)],
    `アキ${DIALOGUE}`,
    { nameAt: [2400, 100, 2460, 130] }
  )
  assert.equal(known.shown, DIALOGUE)
  // A game known to show names apart: the quote alone, even where OCR missed the name.
  const missed = hookAnnotations([aggregate, lines('d', [DIALOGUE], 545, 1350)], `アキ${DIALOGUE}`, { apart: true })
  assert.equal(missed.shown, DIALOGUE)
  assert.deepEqual(missed.names, [])
  assert.equal(missed.box[1], 1350)
})

test('a quote of nothing but dots: the name says where it is, the dots under it the card', () => {
  const annotations = [aggregate, lines('n', ['アキ'], 600, 1300), lines('d', ['……'], 545, 1350)]
  const hooked = hookAnnotations(annotations, 'アキ「……」')
  assert.equal(hooked.shown, '「……」')
  assert.deepEqual(hooked.box, [545, 1350, 605, 1380])
  assert.equal(hooked.names[0].description, 'アキ')
  // OCR missed the dots: the name is still drawn, and the card shows the quote where it is.
  const missed = hookAnnotations([aggregate, lines('n', ['アキ'], 600, 1300)], 'アキ「……」', {
    nameAt: [600, 1300, 660, 1330]
  })
  assert.equal(missed.shown, '「……」')
  assert.equal(missed.box, null)
  assert.equal(missed.names[0].description, 'アキ')
  // Not known yet, nor the dots read: nothing to place it by but the name, so it is not placed.
  assert.equal(hookAnnotations([aggregate, lines('n', ['アキ'], 600, 1300)], 'アキ「……」').box, null)
})

test('a line OCR took in above the text, holding none of the hooked line, is not one of its rows', () => {
  // PaddleOCR (inferred groups): a small line just above the box joined the first row's group, and
  // the indented second row is a group of its own, so the match takes both groups whole.
  const groups = [
    group('a', ['にほんご', '決起の目的を遂げるためには、オレ達を騙すっていう'], 50, 540),
    group('b', ['現実的な選択もおかしくないはずだろう。'], 78, 624)
  ]
  const placed = placeHookedLine(
    groups,
    '決起の目的を遂げるためには、オレ達を騙すっていう現実的な選択もおかしくないはずだろう。'
  )
  const line = placed.groups.find((g) => g.id === placed.matched)
  assert.deepEqual(line.lines, [
    '決起の目的を遂げるためには、オレ達を騙すっていう',
    '現実的な選択もおかしくないはずだろう。'
  ])
  // Its rows' boxes, and its box, are the game's two rows: the second still an em further in.
  assert.deepEqual(
    line.linePolygons.map((p) => p[0][0]),
    [50, 78]
  )
  assert.equal(line.bbox[1], 540 + 30 * 1.4, 'the box starts at the first row, not the line above it')
})

test("a line's own blank rows in the middle stay: only the ends are trimmed", () => {
  const groups = [group('a', ['今日は猫と一緒に学校へ行きます', '青い空と静かな海が好きです'], 50, 500)]
  const placed = placeHookedLine(groups, '今日は猫と一緒に学校へ行きます。青い空と静かな海が好きです。')
  assert.equal(placed.groups[0].linePolygons.length, 2)
  assert.deepEqual(placed.groups[0].bbox, groups[0].bbox)
})

// A page of text (NVL, #331): each click adds a sentence where the last one stopped, partway along
// a row, so OCR's rows hold the sentences before and after the hooked one too. Rows of 30 px glyphs
// from x = 100, 42 px apart.
const PAGE = [
  '夜の公園は静かだった。風が木々を揺らして',
  'いる。少女はベンチに座り、空を見上げた。',
  '星がひとつ、またひとつと消えていく。'
]
const page = (rows = PAGE) => [group('page', rows, 100, 100)]
const lefts = (line) => line.linePolygons.map((p) => Math.min(...p.map(([x]) => x)))
const rights = (line) => line.linePolygons.map((p) => Math.max(...p.map(([x]) => x)))
const placedLine = (groups, hooked) => {
  const placed = placeHookedLine(groups, hooked)
  return { placed, line: placed.groups.find((g) => g.id === placed.matched) }
}

test('a sentence that starts partway along a row: its box starts where it does, not at the row', () => {
  const { placed, line } = placedLine(page(), '少女はベンチに座り、空を見上げた。')
  assert.equal(placed.recall, 1)
  // Before: 0.88, and the box was the whole row, so the card put 少 where the game drew い.
  assert.equal(placed.precision, 1)
  assert.deepEqual(line.lines, ['少女はベンチに座り、空を見上げた。'])
  assert.deepEqual(line.bbox, [190, 142, 700, 172])
})

test('a sentence that ends partway along the next row: both rows cut to it', () => {
  // Before: no match at all (each candidate held far more than the sentence).
  const { placed, line } = placedLine(page(), '風が木々を揺らしている。')
  assert.equal(placed.precision, 1)
  assert.deepEqual(line.lines, ['風が木々を揺らして', 'いる。'])
  assert.deepEqual(lefts(line), [430, 100])
  assert.deepEqual(rights(line), [700, 190])
})

test('a short sentence in the middle of a row is cut at both ends', () => {
  const { line } = placedLine(page(['彼は言った。「はい」と答えて、立ち上がった。']), '「はい」')
  assert.deepEqual(line.lines, ['「はい」'])
  assert.deepEqual(line.bbox, [100 + 6 * 30, 100, 100 + 10 * 30, 130])
})

test('a short sentence late in a row is cut at its own glyphs where OCR boxed each one', () => {
  // OCR boxes a row by its ink: the closing 」 inks only the left half of its cell, so the row's
  // box ends half a glyph short, and cutting by shares of it put 「はい」 (22nd of 22) most of a
  // glyph early. With a box per character (OneOCR), the cut is at 「's own box.
  const row = 'あしたははなとかぜとそらともりとほしをみます。「はい」'.slice(5)
  const chars = [...row]
  const ink = (c, i) => {
    const x = 100 + i * 30
    return c === '「' ? [x + 15, x + 28] : c === '」' ? [x + 2, x + 15] : c === '。' ? [x + 2, x + 12] : [x + 3, x + 27]
  }
  const segments = chars.map((c, i) => ({ text: c, bbox: [ink(c, i)[0], 100, ink(c, i)[1], 130] }))
  const right = ink('」', chars.length - 1)[1]
  const g = {
    ...group('page', [row], 100, 100),
    bbox: [103, 100, right, 130],
    linePolygons: [
      [
        [103, 100],
        [right, 100],
        [right, 130],
        [103, 130]
      ]
    ],
    lineSegments: [segments]
  }
  const at = chars.indexOf('「')
  const { line } = placedLine([g], '「はい」')
  assert.deepEqual(line.lines, ['「はい」'])
  assert.equal(line.bbox[0], ink('「', at)[0], "the box starts at 「's ink")
  assert.equal(line.bbox[2], right)
  // The same row under the one before it in a block (a page), whose rows are tried in runs.
  const above = 'きょうはそらとうみとやまとかわともりをみます。あしたは'
  const page2 = {
    ...g,
    id: 'page2',
    text: `${above}\n${row}`,
    bbox: [103, 58, right, 130],
    linePolygons: [
      [
        [103, 58],
        [900, 58],
        [900, 88],
        [103, 88]
      ],
      ...g.linePolygons
    ],
    lines: [above, row],
    lineSegments: [
      [...above].map((c, i) => ({ text: c, bbox: [100 + i * 30 + 3, 58, 100 + i * 30 + 27, 88] })),
      segments
    ]
  }
  assert.equal(placedLine([page2], '「はい」').line.bbox[0], ink('「', at)[0], 'in a run of rows too')
  // Without the characters' boxes, the share of the row (as before): it starts early.
  const { line: shared } = placedLine([{ ...g, lineSegments: undefined }], '「はい」')
  assert.ok(shared.bbox[0] < 100 + at * 30 - 5, `by shares ${shared.bbox[0]}`)
})

test('a block whose engine boxed each character is cut at them: OneOCR rows of a page', () => {
  // As OneOCR sends a page (the live fake NVL game's row): one block per row, each with its
  // characters' boxes. Before, the block's boxes were dropped on the way and 「 was put by share.
  const row = 'らとうみとやまとかわとほしをみます。「はい」'
  const xs = [
    53, 78, 107, 135, 160, 192, 223, 246, 276, 303, 331, 356, 384, 417, 441, 470, 499, 519, 574, 580, 609, 633
  ]
  const ends = [
    70, 98, 127, 151, 184, 216, 241, 268, 294, 323, 351, 376, 404, 437, 461, 493, 518, 529, 579, 600, 628, 652
  ]
  const annotations = [
    aggregate,
    {
      description: row,
      granularity: 'block',
      groupId: 'u7',
      boundingPoly: rect(52, 365, 651, 397),
      linePolygons: [
        [
          [52, 365],
          [651, 365],
          [651, 397],
          [52, 397]
        ]
      ],
      lineTexts: [row],
      lineSegments: [[...row].map((c, i) => ({ text: c, bbox: [xs[i], 366, ends[i], 397] }))]
    }
  ]
  const placed = hookAnnotations(annotations, '「はい」')
  assert.equal(placed.precision, 1)
  assert.deepEqual(placed.box, [574, 365, 651, 397])
})

test('an opening bracket goes with the sentence after it, closing marks with the one before', () => {
  const rows = ['僕は頷いた。」「行こう、今すぐに」と彼女は言う']
  const { line } = placedLine(page(rows), '「行こう、今すぐに」')
  assert.deepEqual(line.lines, ['「行こう、今すぐに」'])
  assert.equal(line.bbox[0], 100 + 7 * 30)
  const before = placedLine(page(['あの夜のことは忘れない。」「でも']), 'あの夜のことは忘れない。」')
  assert.deepEqual(before.line.lines, ['あの夜のことは忘れない。」'])
  assert.equal(before.line.bbox[2], 100 + 13 * 30)
})

test("a sentence's first character OCR misread stays in its box", () => {
  // 少 read as 夕: the box still starts at it, not a glyph later.
  const rows = ['いる。夕女はベンチに座り、空を見上げた。']
  const { line } = placedLine(page(rows), '少女はベンチに座り、空を見上げた。')
  assert.equal(line.bbox[0], 190)
})

test('the first character is taken where the sentence starts, not where it first appears', () => {
  // た is the end of した as well as the start of たしかに.
  const { line } = placedLine(page(['そうした。たしかに僕はそう言ったはずだ。']), 'たしかに僕はそう言ったはずだ。')
  assert.equal(line.bbox[0], 100 + 5 * 30)
})

test('a page of vertical text: the column is cut along its length', () => {
  const column = {
    id: 'v',
    text: '夜が来た。星が出る',
    orientation: 'vertical',
    bbox: [500, 100, 530, 370],
    linePolygons: [
      [
        [500, 100],
        [530, 100],
        [530, 370],
        [500, 370]
      ]
    ],
    lines: ['夜が来た。星が出る']
  }
  const { line } = placedLine([column], '星が出る')
  assert.deepEqual(line.bbox, [500, 100 + 5 * 30, 530, 370])
})

test('where the game boxes each glyph, a sentence partway along a row still starts on its glyph', () => {
  // One fragment per character, as OneOCR boxes them: the glyph fit (hook-glyphs.ts) and the
  // line's box agree on where 少 is.
  const annotations = [aggregate]
  PAGE.forEach((row, r) =>
    [...row].forEach((c, i) =>
      annotations.push({
        description: c,
        granularity: 'fragment',
        groupId: 'p',
        boundingPoly: rect(100 + i * 30 + 3, 100 + r * 42, 100 + i * 30 + 27, 130 + r * 42)
      })
    )
  )
  const hooked = hookAnnotations(annotations, '少女はベンチに座り、空を見上げた。星がひとつ、またひとつと消えていく。')
  assert.equal(hooked.precision, 1)
  const block = hooked.annotations[0]
  assert.deepEqual(block.lineTexts, ['少女はベンチに座り、空を見上げた。', '星がひとつ、またひとつと消えていく。'])
  const boxes = block.linePolygons.map((p) => [
    Math.min(...p.map(([x]) => x)),
    Math.min(...p.map(([, y]) => y)),
    Math.max(...p.map(([x]) => x)),
    Math.max(...p.map(([, y]) => y))
  ])
  // Each glyph inks 3 px into its 30 px cell: 少's ink starts at 193, 星's at 103.
  assert.ok(Math.abs(boxes[0][0] - 193) < 2, `row 1's box starts at 少 (${boxes[0][0]})`)
  assert.equal(boxes[1][0], 103, 'the next row starts at the margin, left of the first')
  const pieces = annotations.slice(1).map((a) => ({
    text: a.description,
    box: [
      a.boundingPoly.vertices[0].x,
      a.boundingPoly.vertices[0].y,
      a.boundingPoly.vertices[2].x,
      a.boundingPoly.vertices[2].y
    ]
  }))
  const geometry = glyphGeometry(block.lineTexts, boxes, pieces)
  assert.ok(Math.abs(geometry.pitch - 30) < 0.5)
  assert.ok(Math.abs(geometry.rows[0].start - 205) < 1, `row 1 starts on 少 (${geometry.rows[0].start})`)
  assert.ok(Math.abs(geometry.rows[1].start - 115) < 1, `row 2 starts on 星 (${geometry.rows[1].start})`)
})
