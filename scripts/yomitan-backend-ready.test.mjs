/**
 * The overlay and the harness wait for the backend of the engine the Yomitan host runs
 * (ui/yomitan-backend-ready.js): Yomitan broadcasts `applicationBackendReady`, OwOtan answers
 * `requestBackendReadySignal` with `true` once it is prepared and broadcasts nothing.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { waitForYomitanBackend } from '../ui/yomitan-backend-ready.js'

/** A `chrome` whose backend answers the n-th request with `answers[n]` (an Error is thrown). */
function fakeChrome(answers) {
  const listeners = new Set()
  const sent = []
  return {
    sent,
    listeners,
    broadcast: (message) => listeners.forEach((listener) => listener(message)),
    runtime: {
      onMessage: { addListener: (l) => listeners.add(l), removeListener: (l) => listeners.delete(l) },
      sendMessage: async (message) => {
        sent.push(message)
        const answer = answers[Math.min(sent.length - 1, answers.length - 1)]
        if (answer instanceof Error) throw answer
        return answer
      }
    }
  }
}

const options = { timeoutMs: 2000, timeoutMessage: 'not ready', retryMs: 1 }

test("Yomitan's broadcast says the backend is ready", async () => {
  const chrome = fakeChrome([undefined])
  const ready = waitForYomitanBackend(chrome, options)
  chrome.broadcast({ action: 'applicationBackendReady' })
  await ready
  assert.equal(chrome.listeners.size, 0, 'the listener is removed')
})

test("OwOtan's answer says so, after the requests nobody answered yet", async () => {
  const chrome = fakeChrome([undefined, Error('no listener'), { result: true }])
  await waitForYomitanBackend(chrome, options)
  assert.equal(chrome.sent.length, 3)
  assert.ok(chrome.sent.every((message) => message.action === 'requestBackendReadySignal'))
  assert.equal(chrome.listeners.size, 0)
})

test('a backend that never gets ready fails with the message given', async () => {
  const chrome = fakeChrome([undefined])
  await assert.rejects(waitForYomitanBackend(chrome, { ...options, timeoutMs: 30 }), /not ready/)
  assert.equal(chrome.listeners.size, 0)
})
