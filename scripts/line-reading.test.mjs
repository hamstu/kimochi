/* eslint @typescript-eslint/explicit-function-return-type: "off" -- Plain JS test. */
// The reading line under a Log line (ui/line-reading.ts), from Yomitan's scanning parser.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load } from './load.mjs'

const { scanningContent, readingWords, readingLine, furiganaRuns, sliceRuns } = await load('line-reading.ts')

// 今日はいい天気ですね。 as Yomitan's `parseText` answers it: words of furigana segments.
const PARSE = [
  {
    id: 'scan',
    source: 'scanning-parser',
    dictionary: null,
    index: 0,
    content: [
      [{ text: '今日', reading: 'きょう', headwords: [] }],
      [{ text: 'は', reading: '' }],
      [{ text: 'いい', reading: '', headwords: [] }],
      [
        { text: '天', reading: 'てん', headwords: [] },
        { text: '気', reading: 'き' }
      ],
      [{ text: 'ですね', reading: '', headwords: [] }],
      [{ text: '。', reading: '' }]
    ]
  }
]

// A stand-in for wanakana's toRomaji, enough for these words.
const ROMAJI = { きょう: 'kyou', は: 'ha', いい: 'ii', てんき: 'tenki', ですね: 'desune', '。': '.', テレビ: 'terebi' }
const romanize = (kana) => ROMAJI[kana] ?? kana

test('the scanning parser is found among the parse results', () => {
  assert.equal(scanningContent(PARSE), PARSE[0].content)
  assert.equal(scanningContent([{ source: 'mecab', content: [] }]), null)
  assert.equal(scanningContent(null), null)
})

test('kanji become their reading, kana and unread text stay as written', () => {
  const words = readingWords(PARSE[0].content)
  assert.deepEqual(
    words.map((word) => word.reading),
    ['きょう', 'は', 'いい', 'てんき', 'ですね', '。']
  )
  assert.equal(words.at(-1).punctuation, true)
  assert.equal(readingLine(words, 'hiragana', romanize), 'きょうはいいてんきですね。')
})

test('romaji spaces words but not punctuation', () => {
  const words = readingWords(PARSE[0].content)
  assert.equal(readingLine(words, 'romaji', romanize), 'kyou ha ii tenki desune.')
})

test('katakana words stay katakana in the hiragana line', () => {
  const words = readingWords([[{ text: 'テレビ', reading: '' }]])
  assert.equal(readingLine(words, 'hiragana', romanize), 'テレビ')
})

test('malformed tokens are skipped', () => {
  assert.deepEqual(readingWords([null, 'x', [], [{ text: 5 }]]), [])
})

test('furigana go over kanji runs, with the kana between kept as plain runs', () => {
  const words = readingWords(PARSE[0].content)
  assert.deepEqual(furiganaRuns(words, '今日はいい天気ですね。'), [
    { text: '今日', reading: 'きょう' },
    { text: 'はいい' },
    { text: '天', reading: 'てん' },
    { text: '気', reading: 'き' },
    { text: 'ですね。' }
  ])
})

test('okurigana stay outside the furigana, and kana spelled differently get none', () => {
  const words = readingWords([
    [
      { text: '食', reading: 'た' },
      { text: 'べる', reading: '' }
    ],
    [{ text: 'ネコ', reading: 'ねこ' }]
  ])
  assert.deepEqual(furiganaRuns(words, '食べるネコ'), [{ text: '食', reading: 'た' }, { text: 'べるネコ' }])
})

test('no furigana when the parse does not spell out the line', () => {
  const words = readingWords(PARSE[0].content)
  assert.equal(furiganaRuns(words, '今日はいい天気ですね'), null)
})

test('a part of the line keeps the furigana inside it and drops those its edges cut', () => {
  const runs = [
    { text: '今日', reading: 'きょう' },
    { text: 'は' },
    { text: '天気', reading: 'てんき' },
    { text: 'だ' }
  ]
  assert.deepEqual(sliceRuns(runs, 0, 3), [{ text: '今日', reading: 'きょう' }, { text: 'は' }])
  assert.deepEqual(sliceRuns(runs, 2, 6), [{ text: 'は' }, { text: '天気', reading: 'てんき' }, { text: 'だ' }])
  assert.deepEqual(sliceRuns(runs, 1, 4), [{ text: '日は天' }])
})
