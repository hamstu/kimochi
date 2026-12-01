/**
 * Dictionary image hydration for the Yomitan API pop-up (frontend/texthooker/lib/dictionaryMedia.ts):
 * both `/dictionaryMedia` (Yomitan 26.11.25.0+) and `/ankiFields`'s `dictionaryMedia` fallback.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'

const outDir = await mkdtemp(path.join(tmpdir(), 'kimochi-dict-media-'))
const outfile = path.join(outDir, 'dictionary-media.mjs')
await build({
  entryPoints: [fileURLToPath(new URL('../frontend/texthooker/lib/dictionaryMedia.ts', import.meta.url))],
  outfile,
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022'
})
const { hasGlossaryImages, hydrateGlossaryImages, mimeForImageFilename } = await import(pathToFileURL(outfile).href)
test.after(() => rm(outDir, { recursive: true, force: true }))

/** Minimal DOM stub for `hydrateGlossaryImages` (only the properties it reads/writes). */
function fakeImg({ src = null, dictionary = null, anchorHref = null, hasMaskSpan = false } = {}) {
  const attrs = new Map()
  if (src !== null) attrs.set('src', src)
  const anchorAttrs = new Map()
  if (anchorHref !== null) anchorAttrs.set('href', anchorHref)
  const anchor =
    anchorHref !== null
      ? {
          getAttribute: (name) => anchorAttrs.get(name) ?? null,
          removeAttribute: (name) => anchorAttrs.delete(name)
        }
      : null
  const maskProps = new Map()
  class FakeElement {
    constructor(styleAttr) {
      this._styleAttr = styleAttr
      this.style = { setProperty: (k, v) => maskProps.set(k, v) }
    }
    getAttribute(name) {
      return name === 'style' ? this._styleAttr : null
    }
  }
  globalThis.HTMLElement = FakeElement
  const maskSpan = hasMaskSpan ? new FakeElement('--image: none; mask-image: var(--image);') : null
  const img = {
    dataset: {},
    src: src ?? '',
    getAttribute: (name) => (name === 'src' ? img.src || attrs.get('src') || null : (attrs.get(name) ?? null)),
    closest(selector) {
      if (selector === 'a') return anchor
      if (selector === '[data-dictionary]' && dictionary) {
        return { getAttribute: (name) => (name === 'data-dictionary' ? dictionary : null) }
      }
      return null
    },
    parentElement: maskSpan ? { children: [maskSpan] } : null
  }
  if (maskSpan) img.parentElement.children.push(img)
  return { img, anchorAttrs, maskProps }
}

test('hasGlossaryImages detects <img> tags and mimeForImageFilename maps image extensions', () => {
  assert.equal(hasGlossaryImages('<div class="yomitan-glossary"><ol><li>plain</li></ol></div>'), false)
  assert.equal(hasGlossaryImages('<div><img width="16"></div>'), true)
  assert.equal(hasGlossaryImages(undefined), false)
  assert.equal(mimeForImageFilename('yomitan_dictionary_media_1.svg'), 'image/svg+xml')
  assert.equal(mimeForImageFilename('photo.JPG'), 'image/jpeg')
  assert.equal(mimeForImageFilename('pic.webp'), 'image/webp')
  assert.equal(mimeForImageFilename('unknown.bin'), 'image/png')
})

test('hydrates images from /ankiFields dictionaryMedia by ankiFilename and updates monochrome masks', () => {
  const { img, anchorAttrs, maskProps } = fakeImg({
    src: 'yomitan_dictionary_media_0.svg',
    dictionary: 'Jitendex',
    anchorHref: 'yomitan_dictionary_media_0.svg',
    hasMaskSpan: true
  })
  const container = { querySelectorAll: () => [img] }
  const ok = hydrateGlossaryImages(container, {
    ankiMedia: [{ ankiFilename: 'yomitan_dictionary_media_0.svg', contentBase64: 'U1ZH' }],
    createUrl: (key, _b64, mime) => `blob:${key}:${mime}`
  })
  assert.equal(ok, true)
  assert.equal(img.src, 'blob:anki:yomitan_dictionary_media_0.svg:image/svg+xml')
  assert.equal(img.dataset.kimochiHydrated, '1')
  assert.equal(anchorAttrs.has('href'), false, 'broken relative href is removed')
  assert.equal(maskProps.get('--image'), 'url("blob:anki:yomitan_dictionary_media_0.svg:image/svg+xml")')
})

test('hydrates src-less images from /dictionaryMedia matched by dictionary in document order', () => {
  const a = fakeImg({ dictionary: 'Jitendex' })
  const b = fakeImg({ dictionary: 'Pixiv' })
  const c = fakeImg({ dictionary: 'Jitendex' })
  const container = { querySelectorAll: () => [a.img, b.img, c.img] }
  const ok = hydrateGlossaryImages(container, {
    entryImages: [
      { dictionary: 'Jitendex', path: '1.svg', mediaType: 'image/svg+xml', content: 'A' },
      { dictionary: 'Jitendex', path: '2.svg', mediaType: 'image/svg+xml', content: 'C' },
      { dictionary: 'Pixiv', path: 'p.jpg', mediaType: 'image/jpeg', content: 'B' }
    ],
    createUrl: (key, _b64, mime) => `blob:${key}:${mime}`
  })
  assert.equal(ok, true)
  assert.equal(a.img.src, 'blob:dict:Jitendex:1.svg:image/svg+xml')
  assert.equal(b.img.src, 'blob:dict:Pixiv:p.jpg:image/jpeg')
  assert.equal(c.img.src, 'blob:dict:Jitendex:2.svg:image/svg+xml')
})

test('reports false when images remain unhydrated and preserves external https images', () => {
  const missing = fakeImg({ dictionary: 'Jitendex' })
  const external = fakeImg({ src: 'https://example.com/a.png', anchorHref: 'https://example.com' })
  const container = { querySelectorAll: () => [missing.img, external.img] }
  const ok = hydrateGlossaryImages(container, { entryImages: [] })
  assert.equal(ok, false)
  assert.equal(external.img.dataset.kimochiHydrated, '1')
  assert.equal(external.anchorAttrs.get('href'), 'https://example.com')
})
