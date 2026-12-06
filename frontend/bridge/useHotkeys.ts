/**
 * ADAPTED from `src/renderer/src/hooks/useHotkeys.ts`.
 * Deltas: persistence goes through the native `hotkeys_load` / `hotkeys_save` / `hotkeys_reapply`
 * commands instead of the `hotkeys` settings key plus a `reapply-global-shortcuts` IPC round trip.
 * The merge-with-defaults semantics and the "store only overrides" behaviour are unchanged, and
 * per-key registration failures are now surfaced instead of failing silently. Every caller in a
 * window shares one copy of the bindings (`hotkeysStore.ts`) and changes one binding at a time.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type { HotkeyDefinition, HotkeysSettings } from './types'
import { hotkeysSuspend, nativeError, type HotkeysApplyResult } from './tauri'
import { hotkeysNow, loadHotkeys, saveHotkey, subscribeHotkeys } from './hotkeysStore'

export interface HotkeyFailure {
  name: string
  accelerator: string
  error: string
}

// ------------------------------------------------------------------ suspension while recording

/**
 * How many recorders currently want the shortcuts paused. Counted rather than flagged so a
 * keyboard recorder and a gamepad capture open at once restore only when both have finished.
 */
let suspenders = 0
/** Native calls go out in order, so a quick start / stop cannot land as stop / start. */
let pending: Promise<unknown> = Promise.resolve()
const restoredListeners = new Set<(result: HotkeysApplyResult) => void>()

function sendSuspended(suspended: boolean): void {
  pending = pending
    .then(() => hotkeysSuspend(suspended))
    .then((result) => {
      if (!suspended && result && !result.suspended && !result.unchanged) {
        restoredListeners.forEach((listener) => listener(result))
      }
    })
    .catch((error) => console.error('Failed to suspend hotkeys:', nativeError(error).message))
}

function acquireSuspension(): () => void {
  suspenders += 1
  if (suspenders === 1) sendSuspended(true)
  let released = false
  return () => {
    if (released) return
    released = true
    suspenders = Math.max(0, suspenders - 1)
    if (suspenders === 0) sendSuspended(false)
  }
}

// A page that goes away mid-recording must not leave the shortcuts off. The native side also
// restores them when the Settings window closes and after a time limit.
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    if (suspenders === 0) return
    suspenders = 0
    sendSuspended(false)
  })
}

/**
 * Pause every global shortcut and gamepad action while `active`, so pressing a combination that
 * is already bound is recorded instead of firing. Restored when `active` turns false or the
 * caller unmounts. Callers should also end recording on blur and when the page is hidden.
 */
export function useSuspendHotkeys(active: boolean): void {
  useEffect(() => {
    if (!active) return
    return acquireSuspension()
  }, [active])
}

/**
 * The shortcut bindings, the function that changes one of them, and the shortcuts that failed to
 * register. Every caller in a window shares one copy (`hotkeysStore.ts`), so changing one binding
 * never saves another caller's older copy of the rest.
 */
export function useHotkeys(): [
  HotkeysSettings,
  (name: string, binding: HotkeyDefinition) => Promise<void>,
  HotkeyFailure[]
] {
  const hotkeys = useSyncExternalStore(subscribeHotkeys, hotkeysNow)
  const [failures, setFailures] = useState<HotkeyFailure[]>([])

  // Saves made while recording are registered when the shortcuts are restored; report those.
  useEffect(() => {
    const listener = (result: HotkeysApplyResult): void => setFailures(result.failed ?? [])
    restoredListeners.add(listener)
    return () => {
      restoredListeners.delete(listener)
    }
  }, [])

  useEffect(() => {
    void loadHotkeys()
  }, [])

  const save = useCallback(async (name: string, binding: HotkeyDefinition): Promise<void> => {
    const result = await saveHotkey(name, binding)
    // While paused nothing was registered; the restore reports the real failures.
    if (result && !result.suspended) setFailures(result.failed ?? [])
  }, [])

  return [hotkeys, save, failures]
}
