/**
 * "The overlay doesn't work in the Flatpak here" (Linux): opened on launch when Kimochi runs in its
 * Flatpak on a Wayland desktop that keeps layer-shell from sandboxed apps (Hyprland does; KDE
 * Plasma doesn't, and GNOME draws the overlay through Kimochi's Shell extension instead). Without
 * layer-shell there are no pop-ups over the game and no Quick Shot, which the AppImage has.
 *
 * "Not now" closes it for this run; "Don't show again" keeps it closed (`flatpakLimitsDismissed`).
 * The same look as MoveToApplicationsDialog.tsx.
 */
import { useState, type JSX } from 'react'
import { open as openUrl } from '@tauri-apps/plugin-shell'
import { Button, Dialog, DialogContent } from '@kit'
import { useCapabilities } from '../bridge/capabilities'
import { APPIMAGE_DOWNLOAD_URL, flatpakOverlayBlocked } from '../bridge/flatpakLimits'
import { useSetting } from '../bridge/useSetting'
import '../main/whats-new.css'

export function FlatpakLimitsDialog(): JSX.Element {
  const capabilities = useCapabilities()
  const [dismissed, setDismissed] = useSetting<boolean>('flatpakLimitsDismissed', false)
  const [closed, setClosed] = useState(false)
  const open = !closed && !dismissed && flatpakOverlayBlocked(capabilities)
  const desktop = capabilities.session?.compositor || 'this desktop'
  const close = (): void => setClosed(true)

  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      {open && (
        <DialogContent
          className="whats-new flatpak-limits"
          title={`The overlay doesn’t work in the Flatpak on ${desktop}`}
          onPointerDownOutside={(event) => event.preventDefault()}
          footer={
            <>
              <Button
                size="sm"
                variant="ghost"
                className="k-dialog-footer-start"
                onClick={() => {
                  close()
                  void setDismissed(true)
                }}
              >
                Don&rsquo;t show again
              </Button>
              <Button size="sm" variant="ghost" onClick={close}>
                Not now
              </Button>
              <Button variant="primary" onClick={() => void openUrl(APPIMAGE_DOWNLOAD_URL).catch(() => undefined)}>
                Get the AppImage
              </Button>
            </>
          }
        >
          <section className="whats-new-release">
            <div className="whats-new-notes">
              <p>
                {desktop} doesn&rsquo;t let apps in a Flatpak draw over other windows, so Kimochi can&rsquo;t show
                dictionary pop-ups over your game or use Quick Shot here. Scanning and the Log still work.
              </p>
              <p>
                For the overlay, uninstall the Flatpak (<code>flatpak uninstall dev.kimochi.app</code>) and install the
                AppImage instead.
              </p>
            </div>
          </section>
        </DialogContent>
      )}
    </Dialog>
  )
}
