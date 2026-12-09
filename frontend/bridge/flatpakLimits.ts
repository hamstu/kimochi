/**
 * What Kimochi's Flatpak can't do on this desktop (FlatpakLimitsDialog.tsx). Some Wayland
 * compositors keep layer-shell from sandboxed apps (Hyprland does; KDE Plasma doesn't), and
 * without it there is no overlay, no pop-up over the game and no Quick Shot. GNOME has no
 * layer-shell either way: there Kimochi's Shell extension draws the overlay, Flatpak or not.
 */
import type { PlatformCapabilities } from '@ui/capabilities'

/** Where the AppImage is downloaded. */
export const APPIMAGE_DOWNLOAD_URL = 'https://kimochiapp.com'

/** Whether this is the Flatpak on a desktop that won't give it the overlay. */
export function flatpakOverlayBlocked(capabilities: Pick<PlatformCapabilities, 'os' | 'session'>): boolean {
  const session = capabilities.session
  return (
    capabilities.os === 'linux' &&
    session?.flatpak === true &&
    session.backend === 'wayland' &&
    // The protocol itself: `layerShell` is only what the compositor's name suggests, and Hyprland
    // suggests yes while it hides layer-shell from sandboxed apps.
    session.nativeLayerShell === false &&
    session.compositor !== 'GNOME'
  )
}
