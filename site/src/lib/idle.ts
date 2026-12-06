import { useEffect, useState } from 'react'

/**
 * Runs `run` once, after the window's load event (or 4 s, if something on the page keeps load
 * waiting) and then an idle moment (at most 2 s more), so the page's own loading, hydration and
 * the visitor's first clicks come first (#366). Safari has no requestIdleCallback: a short
 * timeout stands in. Returns a cancel function.
 */
export function afterLoadAndIdle(run: () => void): () => void {
  let idleId = 0
  let timer = 0
  let waiting = true
  const idle = (): void => {
    if (!waiting) return
    waiting = false
    removeEventListener('load', idle)
    clearTimeout(cap)
    if (typeof requestIdleCallback === 'function') idleId = requestIdleCallback(run, { timeout: 2000 })
    else timer = window.setTimeout(run, 200)
  }
  const cap = window.setTimeout(idle, 4000)
  if (document.readyState === 'complete') idle()
  else addEventListener('load', idle)
  return () => {
    waiting = false
    removeEventListener('load', idle)
    clearTimeout(cap)
    if (idleId) cancelIdleCallback(idleId)
    clearTimeout(timer)
  }
}

/** False in prerendered HTML and during load; true once the page has loaded and gone idle. */
export function usePageIdle(): boolean {
  const [idle, setIdle] = useState(false)
  useEffect(() => afterLoadAndIdle(() => setIdle(true)), [])
  return idle
}
