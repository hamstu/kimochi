import { getActiveSession } from './sessions'
/* Translation for lines: DeepL with the user's own key (src-tauri/src/reader/translate.rs, the key
   from settings at call time), Kimochi cloud with a signed-in account (`cloud_translate`, the
   token held in Rust), or Apple's on-device translation (`apple_translate`, offline, macOS 26+).
   `translationProvider` picks; "auto" is Kimochi cloud while signed in, then DeepL, then Apple. */

import { invoke } from '@tauri-apps/api/core'
import { translationRoute } from '../../../ui/account'
import { loadAccount } from '../../bridge/account'
import { nativeError } from '../../bridge/tauri'
import { currentLanguage } from '../core/language'
import { appleTranslationStatus, appleTranslationUsable } from './appleTranslation'
import { getSettings } from './settings'
import { setLineTranslation, setLineTranslationVisible, snapshotLines } from './store'
import { translationErrorMessage } from './translateLanguage'
import type { Line } from './types'

/* Transient per-line translate status (NOT persisted — lives only for the
   session). Drives the inline "translating…" state in LineRow so both the
   T hotkey and the context menu give immediate feedback. */

export type TranslateStatus = { state: 'loading' } | { state: 'error'; message: string }

const statuses = new Map<string, TranslateStatus>()
const errorTimers = new Map<string, ReturnType<typeof setTimeout>>()
const subs = new Set<() => void>()

const ERROR_AUTOCLEAR_MS = 5000

function notify() {
  for (const fn of subs) {
    try {
      fn()
    } catch (e) {
      console.error(e)
    }
  }
}

function statusKey(sessionId: string, lineId: number): string {
  return JSON.stringify([sessionId, lineId])
}

function setStatus(id: string, status: TranslateStatus | null) {
  const timer = errorTimers.get(id)
  if (timer) {
    clearTimeout(timer)
    errorTimers.delete(id)
  }
  if (status === null) {
    if (!statuses.delete(id)) return
  } else {
    statuses.set(id, status)
    if (status.state === 'error') {
      errorTimers.set(
        id,
        setTimeout(() => {
          errorTimers.delete(id)
          if (statuses.get(id)?.state === 'error') {
            statuses.delete(id)
            notify()
          }
        }, ERROR_AUTOCLEAR_MS)
      )
    }
  }
  notify()
}

/** For useSyncExternalStore. The returned object is referentially stable
    until the status actually changes. */
export function getTranslateStatus(id: number): TranslateStatus | null {
  return statuses.get(statusKey(getActiveSession().id, id)) ?? null
}

export function subscribeTranslateStatus(fn: () => void): () => void {
  subs.add(fn)
  return () => {
    subs.delete(fn)
  }
}

/** Switch a line to its English translation, hitting DeepL only on the first
    request — afterwards the cached copy on the Line is reused. Never rejects:
    failures surface as a transient inline error status on the line. */
export async function showTranslation(line: Line): Promise<void> {
  const sessionId = getActiveSession().id
  const key = statusKey(sessionId, line.id)
  const { id, uid, text, ts } = line
  // Line numbers are local to each session. Keep the request tied to both its
  // originating session and the exact line text, including across account lookup.
  const stillCurrent = () =>
    getActiveSession().id === sessionId &&
    snapshotLines().some(
      (current) => current.id === id && current.uid === uid && current.ts === ts && current.text === text
    )
  if (!stillCurrent()) return
  if (line.translation) {
    setLineTranslationVisible(line.id, true)
    return
  }
  if (statuses.get(key)?.state === 'loading') return // already in flight
  setStatus(key, { state: 'loading' })
  try {
    const settings = getSettings()
    const apiKey = settings.deeplApiKey.trim()
    const { cloud } = await loadAccount()
    if (!stillCurrent()) {
      setStatus(key, null)
      return
    }
    // This Mac's translation only matters where nothing else can translate (or it is the choice).
    const apple =
      translationRoute(settings.translationProvider, apiKey, cloud) === null
        ? await appleTranslationStatus(currentLanguage())
        : null
    if (!stillCurrent()) {
      setStatus(key, null)
      return
    }
    const route = translationRoute(settings.translationProvider, apiKey, cloud, appleTranslationUsable(apple))
    if (!route)
      throw new Error(
        settings.translationProvider === 'kimochi'
          ? 'Translating with Kimochi cloud needs Kimochi Cloud (Settings → Account)'
          : settings.translationProvider === 'apple'
            ? apple === 'unavailable'
              ? 'Translating on this Mac needs macOS 26 or later'
              : "This Mac can't translate from this language"
            : 'Set a DeepL API key in Settings → Translation & AI'
      )
    const translated = await translateWith(route, text, apiKey)
    setStatus(key, null)
    if (stillCurrent()) await setLineTranslation(id, translated, true, { sessionId, uid, text, ts })
  } catch (err) {
    if (!stillCurrent()) {
      setStatus(key, null)
      return
    }
    console.warn('translate failed', err)
    const message = translationErrorMessage(err instanceof Error ? err.message : String(err), currentLanguage())
    setStatus(key, { state: 'error', message })
  }
}

/** One line through the chosen service. Never sent anywhere for `apple`. */
export function translateWith(route: 'deepl' | 'kimochi' | 'apple', text: string, apiKey: string): Promise<string> {
  const request =
    route === 'kimochi'
      ? invoke<string>('cloud_translate', { text })
      : route === 'apple'
        ? invoke<string>('apple_translate', { text })
        : invoke<string>('deepl_translate', { text, apiKey })
  return request.catch((error: unknown) => {
    throw new Error(nativeError(error).message)
  })
}

/** Swap a translated row back to the original Japanese rendering. */
export function showOriginal(lineId: number): void {
  setLineTranslationVisible(lineId, false)
}

/** Hotkey entry point: T on a hovered line. Translated → back to original;
    otherwise translate (or just re-show the cached translation). */
export function toggleTranslation(line: Line): void {
  if (line.showTranslation && line.translation) {
    showOriginal(line.id)
  } else {
    void showTranslation(line)
  }
}
