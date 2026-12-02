import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

// frontend/bridge/hotkeysStore.ts with its native commands replaced by an in-memory backend.
const compiled = await build({
  entryPoints: [fileURLToPath(new URL('../frontend/bridge/hotkeysStore.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
  alias: { '@ui': fileURLToPath(new URL('../ui', import.meta.url)) },
  plugins: [
    {
      name: 'hotkeys-transport',
      setup(builder) {
        builder.onResolve({ filter: /^\.\/tauri$/ }, () => ({ path: 'transport', namespace: 'test' }))
        builder.onLoad({ filter: /.*/, namespace: 'test' }, () => ({
          contents: `
        const backend = () => globalThis.__hotkeysStoreTest;
        export const hotkeysLoad = () => backend().load();
        export const hotkeysSave = hotkeys => backend().save(hotkeys);
        export const hotkeysReapply = () => Promise.resolve({ registered: [], failed: [] });
        export const nativeError = error => ({ message: String(error) });
      `
        }))
      }
    }
  ]
})
let sequence = 0
/** A fresh store (one window) over `backend`. */
async function store(backend) {
  globalThis.__hotkeysStoreTest = backend
  const source = compiled.outputFiles[0].text + `\n// instance ${sequence++}`
  return import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)
}

/** A native side that keeps what was last saved, as `hotkeys_save` replaces the whole set. */
function native(saved) {
  return {
    saved,
    load() {
      return Promise.resolve(structuredClone(this.saved))
    },
    save(hotkeys) {
      this.saved = structuredClone(hotkeys)
      return Promise.resolve()
    }
  }
}

const stored = () => ({
  openControllerMenu: { name: 'Radial menu', accelerator: 'Shift+F9', enabled: true, gamepadButtons: [18] },
  menuPauseReadAlong: { name: 'Pause & read along', accelerator: '', enabled: true, gamepadButtons: [] }
})

test('a change to one shortcut survives a later change to another', async () => {
  const backend = native(stored())
  const api = await store(backend)
  await api.loadHotkeys()
  // Two rows of Settings, each reading the shared set when it changes its own binding.
  await api.saveHotkey('menuPauseReadAlong', { ...api.hotkeysNow().menuPauseReadAlong, gamepadButtons: [18] })
  await api.saveHotkey('openControllerMenu', { ...api.hotkeysNow().openControllerMenu, gamepadButtons: [17] })
  assert.deepEqual(backend.saved.menuPauseReadAlong.gamepadButtons, [18])
  assert.deepEqual(backend.saved.openControllerMenu.gamepadButtons, [17])
})

test('changes made before the first save finishes are all saved, in order', async () => {
  const backend = native(stored())
  let release
  const slow = new Promise((resolve) => (release = resolve))
  const save = backend.save.bind(backend)
  let saves = 0
  backend.save = async (hotkeys) => {
    if (saves++ === 0) await slow
    return save(hotkeys)
  }
  const api = await store(backend)
  await api.loadHotkeys()
  const first = api.saveHotkey('menuPauseReadAlong', { ...api.hotkeysNow().menuPauseReadAlong, gamepadButtons: [18] })
  const second = api.saveHotkey('openControllerMenu', { ...api.hotkeysNow().openControllerMenu, gamepadButtons: [17] })
  release()
  await Promise.all([first, second])
  assert.deepEqual(backend.saved.menuPauseReadAlong.gamepadButtons, [18])
  assert.deepEqual(backend.saved.openControllerMenu.gamepadButtons, [17])
})

test('every subscriber sees a change, and the load is shared', async () => {
  const backend = native(stored())
  let loads = 0
  const load = backend.load.bind(backend)
  backend.load = () => {
    loads++
    return load()
  }
  const api = await store(backend)
  const seen = []
  api.subscribeHotkeys((hotkeys) => seen.push(hotkeys.menuPauseReadAlong.gamepadButtons))
  await Promise.all([api.loadHotkeys(), api.loadHotkeys()])
  assert.equal(loads, 1)
  await api.saveHotkey('menuPauseReadAlong', { ...api.hotkeysNow().menuPauseReadAlong, gamepadButtons: [19] })
  assert.deepEqual(seen.at(-1), [19])
})

test('a load that finishes after a change does not undo it', async () => {
  const backend = native(stored())
  let finish
  backend.load = () => new Promise((resolve) => (finish = () => resolve(stored())))
  const api = await store(backend)
  const loading = api.loadHotkeys()
  await api.saveHotkey('menuPauseReadAlong', { ...api.hotkeysNow().menuPauseReadAlong, gamepadButtons: [18] })
  finish()
  await loading
  assert.deepEqual(api.hotkeysNow().menuPauseReadAlong.gamepadButtons, [18])
})
