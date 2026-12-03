/** Hachidori's loopback origin this session (loopback.rs, `hachidori_origin`). */
import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'

export interface HachidoriOrigin {
  session: 'scheme' | 'loopback' | 'unavailable'
  port: number | null
  reason: string | null
}

/** Hachidori's origin this session; it is decided at launch and never changes while running. */
export function useHachidoriOrigin(): HachidoriOrigin | null {
  const [origin, setOrigin] = useState<HachidoriOrigin | null>(null)
  useEffect(() => {
    let live = true
    invoke<HachidoriOrigin>('hachidori_origin')
      .then((answer) => {
        if (live) setOrigin(answer)
      })
      .catch(() => {
        // An older backend: nothing to offer.
      })
    return () => {
      live = false
    }
  }, [])
  return origin
}
