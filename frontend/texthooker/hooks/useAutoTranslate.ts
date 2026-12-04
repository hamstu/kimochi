/**
 * Settings → Translation & AI → "Translate new lines": each line that arrives in the Log (or
 * grows by a start-merge) is translated as it comes, shown under it. Lines already there when
 * the Log opens, or when the session changes, are left alone: only what is new is sent.
 */
import { useEffect, useRef } from 'react'
import { getActiveSession } from '../lib/sessions'
import { showTranslation } from '../lib/translate'
import { isNote, type Line } from '../lib/types'

/** New lines arrive at the end: only this many from it are looked at per change. */
const TAIL = 20

const keyOf = (line: Line): string => `${line.uid ?? line.id}\u0000${line.text}`

export function useAutoTranslate(lines: readonly Line[], enabled: boolean): void {
  const seen = useRef<{ session: string; keys: Set<string> } | null>(null)
  useEffect(() => {
    const session = getActiveSession().id
    const tail = lines.slice(-TAIL)
    const before = seen.current
    const keys = before && before.session === session ? before.keys : new Set<string>()
    const fresh = tail.filter((line) => !keys.has(keyOf(line)))
    for (const line of tail) keys.add(keyOf(line))
    // Only the tail is ever looked at again, so the set stays small.
    if (keys.size > TAIL * 4) {
      keys.clear()
      for (const line of tail) keys.add(keyOf(line))
    }
    seen.current = { session, keys }
    if (!enabled || !before || before.session !== session) return
    for (const line of fresh) if (!isNote(line) && !line.translation) void showTranslation(line)
  }, [lines, enabled])
}
