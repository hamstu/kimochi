/* audio.ts — decode and play base64 audio bytes from Yomitan's /ankiFields via
   Web Audio API (`AudioContext`), with a small in-memory LRU so re-hovering a
   recent term replays instantly without re-decoding.

   Web Audio is preferred over `new Audio(blobUrl)` both for lower latency and
   to avoid a WebKitGTK 4.1 GStreamer `playbin3` deadlock where GC teardown of
   an `HTMLAudioElement` (`MediaPlayerPrivateGStreamer::tearDown`) deadlocks
   the entire `WebKitWebProcess` main thread against `mpegaudioparse`'s
   `callOnMainThreadAndWait`. */

import type { AnkiMediaItem, YomitanAnkiFields } from './types'

const CACHE_LIMIT = 64

interface CacheEntry {
  url: string
  filename: string
  bytes: Uint8Array
  decoded?: Promise<AudioBuffer | null>
}

const cache = new Map<string, CacheEntry>()
const byUrl = new Map<string, CacheEntry>()

let audioCtx: AudioContext | null = null
let activeSource: AudioBufferSourceNode | null = null
let playNonce = 0

function getAudioContext(): AudioContext | null {
  if (typeof AudioContext === 'undefined') return null
  if (!audioCtx || audioCtx.state === 'closed') {
    audioCtx = new AudioContext()
  }
  return audioCtx
}

function base64ToBytes(base64: string): Uint8Array {
  const bin = atob(base64)
  const len = bin.length
  const bytes = new Uint8Array(len)
  for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

function mimeForFilename(name: string): string {
  const lower = name.toLowerCase()
  if (lower.endsWith('.mp3')) return 'audio/mpeg'
  if (lower.endsWith('.ogg') || lower.endsWith('.oga')) return 'audio/ogg'
  if (lower.endsWith('.opus')) return 'audio/ogg'
  if (lower.endsWith('.wav')) return 'audio/wav'
  if (lower.endsWith('.m4a') || lower.endsWith('.aac')) return 'audio/aac'
  return 'audio/mpeg'
}

function buildBlobUrl(bytes: Uint8Array, filename: string): string {
  const blob = new Blob([new Uint8Array(bytes)], {
    type: mimeForFilename(filename)
  })
  return URL.createObjectURL(blob)
}

/**
 * Get a cache key / blob URL for one media item, keyed by its ankiFilename (a
 * content hash), so re-hovering replays without re-decoding. One looked-up term
 * can carry several audio files now — one per matched entry.
 */
export function getOrCacheAudio(item: AnkiMediaItem): string {
  const existing = cache.get(item.ankiFilename)
  if (existing) {
    // Refresh LRU order.
    cache.delete(item.ankiFilename)
    cache.set(item.ankiFilename, existing)
    return existing.url
  }
  const bytes = base64ToBytes(item.contentBase64)
  const url = buildBlobUrl(bytes, item.ankiFilename)
  const entry: CacheEntry = { url, filename: item.ankiFilename, bytes }
  cache.set(item.ankiFilename, entry)
  byUrl.set(url, entry)
  while (cache.size > CACHE_LIMIT) {
    const oldestKey = cache.keys().next().value
    if (oldestKey === undefined) break
    const oldest = cache.get(oldestKey)
    if (oldest) {
      byUrl.delete(oldest.url)
      URL.revokeObjectURL(oldest.url)
    }
    cache.delete(oldestKey)
  }
  return url
}

/**
 * The audio media item a single /ankiFields entry refers to, or null. The
 * entry's `audio` marker renders as "[sound:yomitan_audio_<hash>.mp3]"; the
 * bundled audioMedia array holds the bytes for every entry of the lookup.
 */
export function audioItemForEntry(fields: YomitanAnkiFields, audioMedia: AnkiMediaItem[]): AnkiMediaItem | null {
  const m = /\[sound:([^\]]+)\]/.exec(fields.audio ?? '')
  if (!m) return null
  return audioMedia.find((item) => item.ankiFilename === m[1]) ?? null
}

/**
 * Subset of `media` actually referenced by this entry's field values (audio
 * [sound:] tags, glossary <img> srcs). Lets an Anki add for entry N store only
 * entry N's files instead of every sibling entry's.
 */
export function mediaForFields(fields: YomitanAnkiFields, media: AnkiMediaItem[]): AnkiMediaItem[] {
  const values = Object.values(fields).filter((v): v is string => typeof v === 'string')
  return media.filter((item) => values.some((v) => v.includes(item.ankiFilename)))
}

export function clearAudioCache() {
  for (const entry of cache.values()) URL.revokeObjectURL(entry.url)
  cache.clear()
  byUrl.clear()
}

/** Stop any audio currently playing in this window. */
export function stopAudio(): void {
  playNonce += 1
  if (activeSource) {
    try {
      activeSource.stop()
      activeSource.disconnect()
    } catch {
      // Already stopped.
    }
    activeSource = null
  }
}

async function decodeEntry(ctx: AudioContext, url: string): Promise<AudioBuffer | null> {
  const entry = byUrl.get(url)
  if (entry) {
    if (!entry.decoded) {
      // Slice into a fresh ArrayBuffer because decodeAudioData detaches its input.
      const copy = entry.bytes.slice().buffer
      entry.decoded = ctx.decodeAudioData(copy).catch((err) => {
        console.warn('audio decode failed', err)
        entry.decoded = undefined
        return null
      })
    }
    return entry.decoded
  }
  const res = await fetch(url)
  const buf = await res.arrayBuffer()
  return ctx.decodeAudioData(buf)
}

/** Fire-and-forget audio playback. Swallows autoplay-policy / decode rejections. */
export async function playAudio(url: string, volume: number): Promise<void> {
  const gainLevel = Math.max(0, Math.min(1, volume))
  const ctx = getAudioContext()
  if (ctx) {
    const nonce = ++playNonce
    try {
      if (ctx.state === 'suspended') {
        await ctx.resume()
      }
      const buffer = await decodeEntry(ctx, url)
      if (!buffer || nonce !== playNonce) return
      if (activeSource) {
        try {
          activeSource.stop()
          activeSource.disconnect()
        } catch {
          // Already stopped.
        }
        activeSource = null
      }
      const source = ctx.createBufferSource()
      const gain = ctx.createGain()
      source.buffer = buffer
      gain.gain.value = gainLevel
      source.connect(gain)
      gain.connect(ctx.destination)
      source.onended = () => {
        if (activeSource === source) activeSource = null
        source.disconnect()
        gain.disconnect()
      }
      activeSource = source
      source.start(0)
    } catch (err) {
      console.warn('audio play failed', err)
    }
    return
  }
  try {
    const a = new Audio(url)
    a.volume = gainLevel
    await a.play()
  } catch (err) {
    console.warn('audio play failed', err)
  }
}
