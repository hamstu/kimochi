import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load } from './load.mjs'

const {
  sourceProfileKey,
  profileOf,
  withProfile,
  textModeOf,
  reliableText,
  sourceCardKey,
  isSourceCardKey,
  OtherTextLog,
  otherAnnotations
} = await load('source-text.ts')

test('a source is keyed as its crop is: its app, else its title', () => {
  assert.equal(sourceProfileKey({ type: 'window', name: 'CLANNAD', appName: 'Ryujinx' }), 'Ryujinx')
  assert.equal(sourceProfileKey({ type: 'window', name: ' CLANNAD ', appName: ' ' }), 'CLANNAD')
  assert.equal(sourceProfileKey({ type: 'screen', name: '' }), 'display:unknown')
  assert.equal(sourceProfileKey(null), null)
})

test('a profile without its own other-text settings has OCR other text and Auto OCR on, the Log off', () => {
  assert.deepEqual(profileOf({}, 'Game'), {
    otherText: true,
    otherTextAuto: true,
    otherTextInLog: false,
    text: undefined
  })
  const profiles = withProfile({}, 'Game', { text: 'hook', otherTextInLog: true })
  assert.deepEqual(profileOf(profiles, 'Game'), {
    otherText: true,
    otherTextAuto: true,
    otherTextInLog: true,
    text: 'hook'
  })
  assert.equal(profileOf({ Game: { text: 'nonsense' } }, 'Game').text, undefined)
})

test('Clipboard and WebSocket read over a window unless they are Text only (the old default)', () => {
  assert.equal(textModeOf('clipboard', undefined, true), null)
  assert.equal(textModeOf('clipboard', true, true), null)
  assert.equal(textModeOf('websocket', false, true), 'websocket')
  assert.equal(textModeOf('websocket', false, false), null)
  assert.equal(textModeOf('hook', undefined, true), 'hook')
  assert.equal(reliableText('ocr', false, true), false)
  assert.equal(reliableText('hook', true, true), true)
  assert.equal(reliableText('clipboard', false, true), true)
})

test('a source card key is apart from the games', () => {
  assert.equal(sourceCardKey('My Game'), 'source:my game')
  assert.ok(isSourceCardKey(sourceCardKey('x')))
  assert.ok(!isSourceCardKey('c:/games/game.exe'))
})

test('other text goes in the Log once per source, and never the reliable line', () => {
  const log = new OtherTextLog()
  log.reset('Game')
  assert.equal(log.take('メニュー', '「こんにちは」'), true)
  assert.equal(log.take('メニュー', null), false)
  assert.equal(log.take('こんにちは', '「こんにちは」と言った'), false)
  assert.equal(log.take('。', null), false)
  log.reset('Other game')
  assert.equal(log.take('メニュー', null), true)
})

const ann = (text, [x0, y0, x1, y1], granularity = 'block') => ({
  description: text,
  granularity,
  boundingPoly: {
    vertices: [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 }
    ]
  }
})

test('other text is what OCR read outside the line and its name', () => {
  const all = [
    ann('全部', [0, 0, 100, 100], 'aggregate'),
    ann('セリフ', [10, 70, 90, 90]),
    ann('名前', [10, 60, 30, 68]),
    ann('HP 100', [80, 0, 100, 10])
  ]
  const other = otherAnnotations(all, [[8, 68, 92, 92], [9, 59, 31, 69], null])
  assert.deepEqual(
    other.map((a) => a.description),
    ['HP 100']
  )
})

test('the Log takes every published scan whatever its input, so a Quick Shot lands in the active session', async () => {
  const { readFile } = await import('node:fs/promises')
  const host = await readFile(new URL('../frontend/texthooker/host.ts', import.meta.url), 'utf8')
  const ingest = host.slice(host.indexOf('async function ingestEntry'), host.indexOf('const modules ='))
  assert.ok(ingest.length > 0)
  assert.doesNotMatch(ingest, /inputSource\s*===/)
  // A Quick Shot has no source: only a scan with one switches sessions.
  assert.match(ingest, /if \(entry\.source\) await selectSource\(entry\.source\)/)
})
