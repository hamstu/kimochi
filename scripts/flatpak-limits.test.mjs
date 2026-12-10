import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load } from './load.mjs'

// When the Flatpak warns that it has no overlay (frontend/bridge/flatpakLimits.ts).
const { flatpakOverlayBlocked } = await load('../frontend/bridge/flatpakLimits.ts')

const caps = (session, os = 'linux') => ({
  os,
  session: { backend: 'wayland', layerShell: true, nativeLayerShell: false, ...session }
})

test('the Flatpak on Hyprland, which hides layer-shell from it, is warned', () => {
  assert.equal(flatpakOverlayBlocked(caps({ flatpak: true, compositor: 'Hyprland' })), true)
})
test('no warning where the overlay works or comes another way', () => {
  // KDE Plasma offers the Flatpak layer-shell.
  assert.equal(flatpakOverlayBlocked(caps({ flatpak: true, compositor: 'KDE', nativeLayerShell: true })), false)
  // GNOME: Kimochi's Shell extension draws the overlay.
  assert.equal(flatpakOverlayBlocked(caps({ flatpak: true, compositor: 'GNOME' })), false)
  // Gaming Mode and other X11 sessions.
  assert.equal(flatpakOverlayBlocked(caps({ flatpak: true, backend: 'x11', compositor: null })), false)
  // The AppImage on Hyprland has layer-shell, and isn't the Flatpak anyway.
  assert.equal(flatpakOverlayBlocked(caps({ flatpak: false, compositor: 'Hyprland', nativeLayerShell: true })), false)
  assert.equal(flatpakOverlayBlocked(caps({ compositor: 'Hyprland' })), false)
  assert.equal(flatpakOverlayBlocked({ os: 'macos', session: null }), false)
  // An older backend that doesn't report the protocol: no claim either way.
  assert.equal(
    flatpakOverlayBlocked(caps({ flatpak: true, compositor: 'Hyprland', nativeLayerShell: undefined })),
    false
  )
})
