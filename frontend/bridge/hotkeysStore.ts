/**
 * The shortcut bindings (`hotkeys`), one copy per window, shared by every `useHotkeys` caller.
 *
 * Settings shows one row per shortcut and the radial menu editor shows the menu items' own, and
 * native `hotkeys_save` replaces the whole set. With a copy per row, a row saved its copy from
 * when it mounted, so changing a second row undid the first row's change while the first row
 * still showed it (R4 on Pause & read along, gone after the Radial menu moved to L4). Here every
 * change patches the one current set, and every save sends that set, one save at a time.
 */
import type { HotkeyDefinition, HotkeysSettings } from './types'
import { mergeHotkeysWithOverrides } from '../vendor/shared-defaults'
import { hotkeysLoad, hotkeysReapply, hotkeysSave, nativeError, type HotkeysApplyResult } from './tauri'

type Listener = (hotkeys: HotkeysSettings) => void

let current: HotkeysSettings = mergeHotkeysWithOverrides({})
/** Bumped by every local change, so a load that started before one cannot overwrite it. */
let revision = 0
let loading: Promise<void> | null = null
/** Native saves go out in order, each with the set as it stands when it is sent. */
let saving: Promise<unknown> = Promise.resolve()
const listeners = new Set<Listener>()

function publish(next: HotkeysSettings): void {
  current = next
  listeners.forEach((listener) => listener(current))
}

/** The bindings as this window knows them now. */
export function hotkeysNow(): HotkeysSettings {
  return current
}

/** Calls `listener` with the bindings each time they change; returns the unsubscribe. */
export function subscribeHotkeys(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Loads the saved bindings once per window; later callers share the first load. */
export function loadHotkeys(): Promise<void> {
  loading ??= (async () => {
    const started = revision
    try {
      const loaded = await hotkeysLoad()
      // A change made while loading already started from the defaults and is being saved.
      if (started === revision && loaded && Object.keys(loaded).length > 0) publish(loaded)
    } catch (error) {
      console.error('Failed to load hotkeys:', nativeError(error).message)
      loading = null
    }
  })()
  return loading
}

/**
 * Replaces one binding and saves the whole current set. Resolves with the registration report,
 * or undefined when saving failed (the change stays shown; the next save carries it again).
 */
export function saveHotkey(name: string, binding: HotkeyDefinition): Promise<HotkeysApplyResult | undefined> {
  revision++
  publish({ ...current, [name]: binding })
  const result = saving.then(async () => {
    try {
      await hotkeysSave(current)
      return await hotkeysReapply()
    } catch (error) {
      console.error('Failed to save hotkeys:', nativeError(error).message)
      return undefined
    }
  })
  saving = result
  return result
}
