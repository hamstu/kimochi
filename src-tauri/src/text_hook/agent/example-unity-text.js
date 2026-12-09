// ==UserScript==
// @name         Unity text (example)
// @version      1.0
// @author       Kimochi (after VNTextGrabber, a BepInEx plugin shared on the Kimochi Discord)
// @description  Example custom Agent script for Unity games (Mono or IL2CPP).
// @exe          YourGame.exe
// ==/UserScript==
//
// EXAMPLE: it runs for no game until you change the match line above. To use it:
//   1. Rename this file so it ends in .js (e.g. MyGame.js).
//   2. Put your game's executable file name on the exe line (or replace that line with
//      "@steam <app id>" or "@window <exact window title>"; any one is enough, each may repeat).
//   3. In Kimochi, hook the game again.
//
// It watches every TextMeshPro and UnityEngine.UI.Text component, waits until a text has stopped
// changing (typewriter effects), and sends new lines to Kimochi. It hooks only the text setters,
// a handful of functions, so it is much lighter than LunaHook's search of the whole game.
// Docs: https://docs.kimochiapp.com/reading/custom-agent-scripts/

// ----------------------------------------------------------------------------- settings
/** Send a text only after it has not changed for this long (typewriter effects). */
const STABLE_MS = 350
/** Texts shorter than this, without punctuation, are taken for speaker names and skipped. */
const MIN_LENGTH = 6
/** Only send texts with Japanese characters in them. */
const REQUIRE_JAPANESE = true
/** Remove <color>, <size>, ruby and other rich-text tags. */
const STRIP_TAGS = true
/** Join a text's lines into one. */
const JOIN_LINES = true
/** If set, only components whose GameObject path matches are read (see LOG_CANDIDATES). */
const INCLUDE_PATH = null // e.g. /MessageWindow/
/** Components whose GameObject path matches are ignored. */
const EXCLUDE_PATH = null // e.g. /name|menu|button/i
/** Log every text seen with its GameObject path, to fill the filters (Settings → About → Debug info: Verbose logging on, then Save debug bundle). */
const LOG_CANDIDATES = false

// ----------------------------------------------------------------------------- hooks
const Mono = require('./libMono.js')

const JAPANESE = /[぀-ヿ㐀-䶿一-鿿ｦ-ﾟ]/
const PUNCTUATION = /[「」『』（）()。、！？!?…～―・]/
const TAG = /<[^<>]{1,200}>/g

// Each Unity version keeps these in a different assembly.
function findClass(images, name) {
  for (const image of images) {
    try {
      const found = Mono.findClass(image, name)
      if (found) return found
    } catch (_) {}
  }
  return null
}

const TEXT_CLASSES = [
  { images: ['Unity.TextMeshPro', 'Assembly-CSharp', 'TextMeshPro'], name: 'TMPro.TMP_Text' },
  { images: ['UnityEngine.UI'], name: 'UnityEngine.UI.Text' }
]

/** Components whose text changed: pointer → { text, changedAt, path }. */
const pending = new Map()
/** The last text sent per component, so a redraw of the same line is not sent again. */
const lastSent = new Map()

// GameObject paths, only worked out when a filter or the log needs them.
const needPath = INCLUDE_PATH !== null || EXCLUDE_PATH !== null || LOG_CANDIDATES
const unity = needPath
  ? (() => {
      const images = ['UnityEngine.CoreModule', 'UnityEngine']
      const component = findClass(images, 'UnityEngine.Component')
      const transform = findClass(images, 'UnityEngine.Transform')
      const object = findClass(images, 'UnityEngine.Object')
      return {
        getTransform: component?.findMethod('get_transform', 0),
        getParent: transform?.findMethod('get_parent', 0),
        getName: object?.findMethod('get_name', 0)
      }
    })()
  : null

function pathOf(thiz) {
  try {
    const parts = [unity.getName.invoke(thiz).readMonoString()]
    let node = unity.getParent.invoke(unity.getTransform.invoke(thiz))
    for (let depth = 0; depth < 32 && !node.isNull(); depth++) {
      parts.unshift(unity.getName.invoke(node).readMonoString())
      node = unity.getParent.invoke(node)
    }
    return parts.join('/')
  } catch (_) {
    return ''
  }
}

let hooks = 0
for (const { images, name } of TEXT_CLASSES) {
  const klass = findClass(images, name)
  if (!klass) continue
  const getText = klass.findMethod('get_text', 0)
  if (!getText) continue
  // `text = …` and SetText(string, …): read the component's text once the call has set it.
  const setters = [klass.findMethod('set_text', 1), klass.findMethod('SetText', 1), klass.findMethod('SetText', 2)]
  for (const method of setters) {
    if (!method || method.address.isNull()) continue
    Interceptor.attach(method.address, {
      onEnter(args) {
        this.thiz = args[0]
      },
      onLeave() {
        const thiz = this.thiz
        let text
        try {
          text = getText.invoke(thiz).readMonoString()
        } catch (_) {
          return
        }
        const key = thiz.toString()
        const was = pending.get(key)
        if (!text) {
          pending.delete(key)
          return
        }
        if (was && was.text === text) return
        pending.set(key, {
          text,
          changedAt: Date.now(),
          path: was?.path ?? (needPath ? pathOf(thiz) : '')
        })
      }
    })
    hooks++
  }
}
if (hooks === 0) throw new Error('No TextMeshPro or UI.Text found in this game')
console.log(`[Unity text] ${hooks} text hooks installed`)

function clean(text) {
  if (STRIP_TAGS) text = text.replace(TAG, '')
  if (JOIN_LINES) text = text.replace(/[\r\n]+/g, '')
  return text.trim()
}

setInterval(() => {
  if (pending.size === 0) return
  const now = Date.now()
  const lines = []
  for (const [key, entry] of pending) {
    if (now - entry.changedAt < STABLE_MS) continue
    pending.delete(key)
    const text = clean(entry.text)
    if (!text || lastSent.get(key) === text) continue
    lastSent.set(key, text)
    if (REQUIRE_JAPANESE && !JAPANESE.test(text)) continue
    const looksLikeName = text.length < MIN_LENGTH && !PUNCTUATION.test(text)
    let include = INCLUDE_PATH === null ? !looksLikeName : INCLUDE_PATH.test(entry.path)
    if (include && EXCLUDE_PATH !== null && EXCLUDE_PATH.test(entry.path)) include = false
    if (LOG_CANDIDATES) console.log(`${include ? 'SEND' : 'skip'} [${entry.path}] ${text}`)
    if (include) lines.push(text)
  }
  if (lastSent.size > 512) lastSent.clear()
  if (lines.length > 0) trans.send(lines.join('\n'))
}, 100)
