/**
 * Dictionary images for the Yomitan API pop-up.
 *
 * Yomitan's `/ankiFields` glossary HTML emits `<img>` elements in two states:
 * - without `src` when fetched with `includeMedia: false` (phase 1, or when audio and Anki are off);
 * - with `src="yomitan_dictionary_media_....png"` when `includeMedia: true` lands — an Anki media
 *   filename that does not resolve on Kimochi's webview origin unless rewritten to a blob URL.
 *
 * On Yomitan 26.11.25.0+, `yomitan_dictionary_media` fetches only the referenced dictionary images
 * via `/dictionaryMedia` (cached, without waiting on audio or Anki rendering) so images show right
 * away even with audio and Anki off. Older Yomitan versions fall back to hydrating `ankiFilename`
 * `<img>` tags once `/ankiFields`'s `dictionaryMedia` arrives.
 */
import type { AnkiMediaItem } from './types'

export interface DictionaryMediaItem {
  dictionary: string
  path: string
  mediaType: string
  content: string
}

const IMAGE_CACHE_LIMIT = 128
const imageUrlCache = new Map<string, string>()

export function mimeForImageFilename(name: string): string {
  const lower = name.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.svg')) return 'image/svg+xml'
  if (lower.endsWith('.avif')) return 'image/avif'
  if (lower.endsWith('.bmp')) return 'image/bmp'
  return 'image/png'
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(base64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

export function getOrCacheImageUrl(key: string, base64: string, mediaType: string): string {
  const existing = imageUrlCache.get(key)
  if (existing) {
    imageUrlCache.delete(key)
    imageUrlCache.set(key, existing)
    return existing
  }
  const blob = new Blob([base64ToBytes(base64)], { type: mediaType || 'image/png' })
  const url = URL.createObjectURL(blob)
  imageUrlCache.set(key, url)
  while (imageUrlCache.size > IMAGE_CACHE_LIMIT) {
    const oldestKey = imageUrlCache.keys().next().value
    if (oldestKey === undefined) break
    const oldestUrl = imageUrlCache.get(oldestKey)
    if (oldestUrl) URL.revokeObjectURL(oldestUrl)
    imageUrlCache.delete(oldestKey)
  }
  return url
}

export function clearImageCache(): void {
  for (const url of imageUrlCache.values()) URL.revokeObjectURL(url)
  imageUrlCache.clear()
}

/** Whether glossary HTML contains any `<img>` element that may need dictionary media. */
export function hasGlossaryImages(html: string | undefined): boolean {
  return typeof html === 'string' && /<img\b/i.test(html)
}

function applyImageUrl(img: HTMLImageElement, url: string): void {
  img.src = url
  img.dataset.kimochiHydrated = '1'
  // Yomitan wraps images in `<a href="yomitan_dictionary_media_...">`: remove the broken relative
  // href so clicking the image never navigates the pop-up window.
  const anchor = img.closest('a')
  if (anchor) {
    const href = anchor.getAttribute('href')
    if (href && !/^https?:\/\//i.test(href) && href !== '#') {
      anchor.removeAttribute('href')
    }
  }
  // Monochrome dictionary icons use a sibling span with `--image` CSS mask (`structured-content-style.json`).
  const parent = img.parentElement
  if (parent) {
    for (const child of Array.from(parent.children)) {
      if (child === img || !(child instanceof HTMLElement)) continue
      const style = child.getAttribute('style') ?? ''
      if (style.includes('--image') || style.includes('mask-image')) {
        child.style.setProperty('--image', `url("${url}")`)
      }
    }
  }
}

export interface HydrateOptions {
  /** Media bundled with `/ankiFields` (`includeMedia: true`), keyed by `ankiFilename`. */
  ankiMedia?: readonly AnkiMediaItem[]
  /** Media fetched directly via `/dictionaryMedia`, in document order for this entry. */
  entryImages?: readonly DictionaryMediaItem[]
  /** Override URL factory for unit tests without a browser Blob implementation. */
  createUrl?: (key: string, base64: string, mediaType: string) => string
}

/**
 * Populates glossary `<img>` elements inside `container` from either `/ankiFields`'s `ankiMedia`
 * (by filename) or `/dictionaryMedia`'s `entryImages` (matched by dictionary + order).
 * Returns whether every `<img>` in `container` now has a usable source.
 */
export function hydrateGlossaryImages(container: ParentNode, options: HydrateOptions = {}): boolean {
  const imgs = Array.from(container.querySelectorAll('img'))
  if (imgs.length === 0) return true

  const makeUrl = options.createUrl ?? getOrCacheImageUrl
  const ankiByName = new Map<string, AnkiMediaItem>()
  for (const item of options.ankiMedia ?? []) {
    ankiByName.set(item.ankiFilename, item)
  }

  // Group `/dictionaryMedia` items by dictionary (preserving document order) so each `<img>`
  // inside `<li data-dictionary="…">` consumes its own dictionary's next image.
  const queuesByDict = new Map<string, DictionaryMediaItem[]>()
  const flatQueue = [...(options.entryImages ?? [])]
  for (const item of flatQueue) {
    const list = queuesByDict.get(item.dictionary)
    if (list) list.push(item)
    else queuesByDict.set(item.dictionary, [item])
  }

  let allHydrated = true
  for (const img of imgs) {
    if (img.dataset.kimochiHydrated === '1') continue
    const rawSrc = img.getAttribute('src')?.trim() ?? ''
    if (rawSrc) {
      if (/^(blob:|data:|https?:\/\/)/i.test(rawSrc)) {
        img.dataset.kimochiHydrated = '1'
        continue
      }
      const anki = ankiByName.get(rawSrc)
      if (anki) {
        const url = makeUrl(`anki:${anki.ankiFilename}`, anki.contentBase64, mimeForImageFilename(anki.ankiFilename))
        applyImageUrl(img, url)
        continue
      }
    }

    const dict = img.closest('[data-dictionary]')?.getAttribute('data-dictionary') ?? null
    const next = dict ? queuesByDict.get(dict)?.shift() : flatQueue.shift()
    if (next) {
      if (dict) {
        const idx = flatQueue.indexOf(next)
        if (idx >= 0) flatQueue.splice(idx, 1)
      }
      const url = makeUrl(`dict:${next.dictionary}:${next.path}`, next.content, next.mediaType)
      applyImageUrl(img, url)
    } else {
      allHydrated = false
    }
  }
  return allHydrated
}
