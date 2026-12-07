/**
 * The newest line Clipboard or WebSocket brought in, for whoever shows it as it comes: the
 * sidebar's box under the Text select, and the overlay's card while the input reads over a window
 * (ui/overlay.js `onExternalLine`, ui/source-text.ts). Sent to every window as `external-line`.
 */
import { emit, listen } from '@tauri-apps/api/event'
import { useEffect, useState } from 'react'

export const EXTERNAL_LINE_EVENT = 'external-line'

export interface ExternalLine {
  text: string
  source: 'clipboard' | 'websocket'
  at: number
}

/** Tells every window a line came in. */
export function announceExternalLine(text: string, source: ExternalLine['source']): void {
  const trimmed = text.trim()
  if (!trimmed) return
  void emit(EXTERNAL_LINE_EVENT, { text: trimmed, source, at: Date.now() } satisfies ExternalLine).catch(() => {})
}

/** The newest line from `source` since this window opened, or null. */
export function useExternalLine(source: ExternalLine['source'] | null): string | null {
  const [line, setLine] = useState<ExternalLine | null>(null)
  useEffect(() => {
    let live = true
    const pending = listen<ExternalLine>(EXTERNAL_LINE_EVENT, (event) => {
      if (live) setLine(event.payload)
    })
    return () => {
      live = false
      void pending.then((stop) => stop()).catch(() => {})
    }
  }, [])
  return line && line.source === source ? line.text : null
}
