# Kimochi Flatpak

App id `dev.kimochi.app`, on the GNOME 51 runtime (`org.gnome.Platform//51` from Flathub).

## Install and run

```sh
flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
flatpak install --user ./Kimochi_<version>_x86_64.flatpak   # or _aarch64
flatpak run dev.kimochi.app
```

The bundle names Flathub as its runtime's source, so `flatpak install` fetches the GNOME runtime
the first time. Kimochi then shows in the app launcher like any other app.

**Updates.** The bundle isn't tied to a Flatpak repository, so `flatpak update` doesn't update
it. Kimochi still says when a new version is out; install the new release's `.flatpak` over the
old one. (The in-app updater doesn't install in a Flatpak: it would update the `.deb` inside.)

**Your data** lives in `~/.var/app/dev.kimochi.app/`, apart from an AppImage or `.deb`
install's `~/.local/share/dev.kimochi.app/`. To move it across, quit Kimochi and copy that
folder to `~/.var/app/dev.kimochi.app/data/dev.kimochi.app/`.

## How it is built

`dev.kimochi.app.yml` repackages the release's `.deb` for the architecture (the same binary and
resources as the `.deb` and AppImage), so nothing is compiled from source and no cargo or npm
source lists are vendored. It adds what the runtime lacks:

- **libayatana-appindicator** for the tray (tray-icon panics without it), from
  [flathub/shared-modules](https://github.com/flathub/shared-modules) (`shared-modules/`, copied
  at 34add58 with its patches);
- **gtk-layer-shell** for native Wayland overlays and pop-ups.

Locally (needs `flatpak` and `flatpak-builder`):

```sh
packaging/flatpak/build.sh Kimochi_1.3.0_amd64.deb Kimochi_1.3.0_x86_64.flatpak
```

CI (`.github/workflows/flatpak.yml`, in Flathub's `gnome-51` container) builds x86_64 and
aarch64 from a release's `.deb`s: on pull requests that touch this folder and on main (from the
latest release), on a manual run (any release tag), and for every `v*` tag, uploading both
bundles to the release (the release does not wait for them; the download mirror does).

It builds with the runtime the container image ships, without updating it: an update has to
retire the image's deployment by renaming its directory, which sits in a lower overlayfs layer,
and with the runner's `redirect_dir=N` that rename fails with "Invalid cross-device link". The
`.flatpak-builder` state is cached (`actions/cache`, keyed on this folder): a warm build takes
about 7 s, a cold one about 40 s; most of a run is pulling the container (70-90 s) and
`flatpak build-bundle` (25-40 s).

Flathub would need a from-source build (no network at build time, vendored cargo/npm sources)
and the OCR models fetched as sources; that is a follow-up.

## Sandbox permissions

| Permission | Why |
| --- | --- |
| `--socket=wayland`, `--socket=fallback-x11`, `--share=ipc`, `--device=dri` | Windows, GPU |
| `--device=input` | Gamepads (Flatpak 1.15.6 or later) |
| `--socket=pulseaudio`, `--filesystem=xdg-run/pipewire-0` | Audio out; recording what the computer plays |
| `--share=network` | Dictionaries, OCR services, sync, AnkiConnect and the Yomitan API on localhost |
| `--talk-name=org.kde.StatusNotifierWatcher`, `org.freedesktop.Notifications` | Tray, notifications |
| `--talk-name=org.kde.KWin` | KDE: the KWin bridge that finds the shared window (overlay placement) |
| `--system-talk-name=org.freedesktop.login1` | Sleep/wake |

Screen capture, global shortcuts and file dialogs go through portals and need no permission.

## What works and what doesn't (KDE Plasma 6.8, Wayland)

Checked on Fedora 45 KDE (aarch64) with the GNOME 51 runtime:

| Feature | In the Flatpak |
| --- | --- |
| Window, tray, launcher entry and icon | Works |
| Screen capture (ScreenCast portal), OCR, Auto OCR | Works: the system picker, then a live preview; scans read the window |
| Global shortcuts (GlobalShortcuts portal) | Works: KDE asks once to allow them |
| KWin window tracking (overlay placement over the shared window) | Works |
| Layer-shell overlays and pop-ups | The protocol is offered and Kimochi enables it |
| AnkiConnect, Yomitan API, other localhost services | Work (the network is shared) |
| CLI (`flatpak run dev.kimochi.app status`, `scan`, …) | Works |
| **Clipboard input** (text hookers copying lines) | **Doesn't watch the clipboard**: KWin doesn't offer sandboxed apps the data-control protocol, so Kimochi can't read the clipboard while another window has focus |
| **Window list without the share dialog** (KDE) | Not available: KWin keeps `zkde_screencast` and window management from sandboxed apps; the portal picker is used instead |
| **Text hooking** (Wine/Proton games) | **Doesn't work**: the sandbox can't see or enter other processes |
| Steam library (adding Kimochi to Steam), Steam Deck Gaming Mode launcher | Not supported: use the AppImage |
| In-app updates | Checks only (see Updates above) |

For text hooking, clipboard input from a text hooker, or the Steam Deck, use the AppImage.
