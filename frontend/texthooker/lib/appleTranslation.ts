/**
 * Apple's on-device translation (`apple_translate`, macOS 26 or later): whether this computer can
 * translate the language being read on its own. Asked once per language and kept, so the Log and
 * Settings decide at once; `refreshAppleTranslation` asks again (after a download in System
 * Settings).
 */
import { invoke } from '@tauri-apps/api/core'
import { useEffect, useState } from 'react'

/** `installed`: translates now. `supported`: download the language in System Settings first. */
export type AppleTranslationStatus = 'installed' | 'supported' | 'unsupported' | 'unavailable'

const isMac = (): boolean =>
  (globalThis as { __KIMOCHI_PLATFORM__?: { os?: string } }).__KIMOCHI_PLATFORM__?.os === 'macos'

const known = new Map<string, AppleTranslationStatus>()
const asking = new Map<string, Promise<AppleTranslationStatus>>()
const subs = new Set<() => void>()

/** This computer's answer for `language`: `unavailable` off macOS and when it cannot be asked. */
export function appleTranslationStatus(language: string): Promise<AppleTranslationStatus> {
  const cached = known.get(language)
  if (cached) return Promise.resolve(cached)
  let pending = asking.get(language)
  if (!pending) {
    pending = (
      isMac() ? invoke<AppleTranslationStatus>('apple_translation_status') : Promise.resolve('unavailable' as const)
    )
      .catch(() => 'unavailable' as const)
      .then((status) => {
        known.set(language, status)
        asking.delete(language)
        for (const fn of subs) fn()
        return status
      })
    asking.set(language, pending)
  }
  return pending
}

/** Forget the answers and ask again. */
export function refreshAppleTranslation(language: string): Promise<AppleTranslationStatus> {
  known.delete(language)
  return appleTranslationStatus(language)
}

/** Whether to offer it: a language to download still counts, since Translate then says where. */
export const appleTranslationUsable = (status: AppleTranslationStatus | null | undefined): boolean =>
  status === 'installed' || status === 'supported'

/** The status for `language`, null until known. */
export function useAppleTranslation(language: string): AppleTranslationStatus | null {
  const [, rerender] = useState(0)
  useEffect(() => {
    const fn = (): void => rerender((n) => n + 1)
    subs.add(fn)
    void appleTranslationStatus(language)
    return () => {
      subs.delete(fn)
    }
  }, [language])
  return known.get(language) ?? null
}
