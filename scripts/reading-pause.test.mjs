/**
 * Pause & scan / Pause & read along: whether leaving the reading resumes the game (#317: Back
 * had to be pressed twice, once for the reading and once for the pause).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createReadingPause } from '../ui/reading-pause.js'

test('a pause begun by Pause & scan ends when its reading is left', () => {
  const pause = createReadingPause()
  pause.asked(false)
  pause.ran(true)
  assert.equal(pause.left(), true)
  assert.equal(pause.left(), false, 'only once: the next reading is not that pause’s')
})

test('a pause the reader made first is kept when a reading on it is left', () => {
  const pause = createReadingPause()
  pause.asked(true)
  pause.ran(true)
  assert.equal(pause.left(), false)
})

test('a scan that found nothing to read leaves the pause to Back', () => {
  const pause = createReadingPause()
  pause.asked(false)
  pause.ran(false)
  assert.equal(pause.left(), false, 'the menu opened and closed later does not resume')
})

test('Pause & scan again while reading scans again and keeps the pause its reading’s', () => {
  const pause = createReadingPause()
  pause.asked(false)
  pause.ran(true)
  pause.asked(true)
  pause.ran(true)
  assert.equal(pause.left(), true)
})

test('a pause that ended on its own takes nothing with the next reading', () => {
  const pause = createReadingPause()
  pause.asked(false)
  pause.ran(true)
  pause.ended()
  assert.equal(pause.left(), false)
  pause.asked(false)
  pause.ended()
  pause.ran(true)
  assert.equal(pause.left(), false, 'refused before its reading opened')
})
