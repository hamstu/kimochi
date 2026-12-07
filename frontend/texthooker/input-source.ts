import type { LineSource, Settings } from './lib/types'

export type InputSource = 'ocr' | 'clipboard' | 'websocket' | 'hook' | 'browser'

/** Legacy clipboard users retain that choice; all other existing installs use OCR. */
export function inputSourceOf(settings: Partial<Settings>): InputSource {
  if (['ocr', 'clipboard', 'websocket', 'hook', 'browser'].includes(settings.inputSource || '')) {
    return settings.inputSource as InputSource
  }
  return settings.clipboardEnabled ? 'clipboard' : 'ocr'
}

export function acceptsInput(settings: Partial<Settings>, source: LineSource): boolean {
  // `kimochi log add` is an explicit request, whichever input the Log is reading.
  if (source === 'cli') return true
  const input = inputSourceOf(settings)
  if (input === source) return true
  // OCR reaches the Log whatever the input: the browser extension's pictures are OCR scans
  // (src-tauri/src/browser_bridge.rs), a Quick Shot can be taken from any source, and beside
  // reliable text over a window (Hook, or Clipboard and WebSocket read over one) OCR's other text
  // comes only when the source's Show in log says so: the overlay publishes it then and not
  // otherwise (ui/source-text.ts).
  return source === 'ocr'
}

/** Text-only input: raw messages, JSON strings, or common text/sentence envelopes. */
export function socketText(data: unknown): string | null {
  if (typeof data !== 'string' || data.length > 1_000_000) return null
  const trimmed = data.trim()
  if (!trimmed) return null
  try {
    const value: unknown = JSON.parse(trimmed)
    if (typeof value === 'string') return value
    if (value && typeof value === 'object') {
      const message = value as Record<string, unknown>
      return typeof message.text === 'string'
        ? message.text
        : typeof message.sentence === 'string'
          ? message.sentence
          : null
    }
    return null
  } catch {
    // Broken protocol envelopes must not turn into transcript lines.
    if (/^[{[]/.test(trimmed)) return null
    return data
  }
}

export function socketUrl(value: string): string {
  const url = new URL(value)
  if (!['ws:', 'wss:'].includes(url.protocol) || !url.hostname || url.username || url.password) {
    throw new Error('Use a ws:// or wss:// address without credentials.')
  }
  return url.href
}
