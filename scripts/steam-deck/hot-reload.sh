#!/bin/sh
# Hot reload on a Steam Deck: Kimochi on the Deck loads its UI from the dev server on this
# computer, so an edit under ui/ or frontend/ shows on the Deck in a second, in Gaming Mode, over
# the game, without building anything for it.
#
#   hot-reload.sh setup <kimochi>   install a development build's binary (built without the
#                                   `custom-protocol` feature, e.g. `cargo build --release` in
#                                   src-tauri/ on a Linux x64 machine) into a copy of the Deck's
#                                   installed AppImage, and point the Steam shortcut at it
#   hot-reload.sh serve             the dev server here and the tunnel the Deck reaches it by
#                                   (keep it running; Ctrl-C stops both)
#   hot-reload.sh sync              copy dist/ to the Deck again (after a host/ edit: the shims
#                                   are read when a window opens, so restart Kimochi after)
#   hot-reload.sh restart           quit Kimochi on the Deck and start it from Steam again
#   hot-reload.sh off               point the Steam shortcut back at the installed AppImage
#
# Rust edits still need a new binary (`setup` again). The Deck's web storage for the dev origin
# (http://127.0.0.1:1430) is its own: built-in Yomitan's dictionaries are imported there once.
# Needs `ssh steamdeck` (override with DECK=user@host) and Kimochi installed there in Gaming Mode.
set -eu
DECK=${DECK:-steamdeck}
PORT=${KIMOCHI_DEV_PORT:-1430}
# The "Kimochi" shortcut's ID in Steam (`steam://rungameid/…`); see the Deck's shortcuts.vdf.
GAME_ID=${KIMOCHI_STEAM_GAME_ID:-13522789202474827776}
# The same shortcut's app ID (the game ID's top 32 bits), as its reaper process names it.
APP_ID=${KIMOCHI_STEAM_APP_ID:-3148519714}
root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
cd "$root"

remote() { ssh "$DECK" "$@"; }

sync_dist() {
  [ -d dist/ui ] || node scripts/prepare.mjs
  remote 'mkdir -p ~/kimochi-dev/src-tauri ~/kimochi-dev/dist'
  rsync -az --delete dist/ "$DECK:kimochi-dev/dist/"
}

case "${1:-}" in
  setup)
    binary=${2:?Usage: hot-reload.sh setup /path/to/kimochi}
    remote 'df -h /home | tail -1'
    # One copy of the installed AppImage, unpacked, its binary swapped for the development one.
    remote 'set -e
      cd ~/.local/share/kimochi && mkdir -p dev && cd dev
      [ -d squashfs-root ] || ../Kimochi.AppImage --appimage-extract >/dev/null
      [ -f squashfs-root/usr/bin/kimochi.release ] || cp squashfs-root/usr/bin/kimochi squashfs-root/usr/bin/kimochi.release'
    scp -q "$binary" "$DECK:.local/share/kimochi/dev/kimochi.new"
    remote 'set -e
      cd ~/.local/share/kimochi
      mv dev/kimochi.new dev/squashfs-root/usr/bin/kimochi && chmod +x dev/squashfs-root/usr/bin/kimochi
      release=gaming-mode/releases/dev
      mkdir -p "$release"
      cp -R "$(readlink -f gaming-mode/current)/scripts" "$release/"
      # What the launcher runs as the AppImage: the unpacked copy, its UI from the dev server.
      cat > "$release/Kimochi.AppImage" <<EOF
#!/bin/sh
export KIMOCHI_DEV_CONFIG_PARENT=\$HOME/kimochi-dev/src-tauri
exec \$HOME/.local/share/kimochi/dev/squashfs-root/AppRun "\$@"
EOF
      chmod +x "$release/Kimochi.AppImage"
      current=$(readlink gaming-mode/current)
      [ "$current" = releases/dev ] || echo "$current" > gaming-mode/installed-release
      ln -sfn releases/dev gaming-mode/current
      df -h /home | tail -1'
    sync_dist
    echo "Set up. Run \`$0 serve\`, then \`$0 restart\` (or start Kimochi from Steam)."
    ;;
  serve)
    sync_dist
    # The Deck's 127.0.0.1:$PORT is this computer's: the origin the dev build loads its UI from.
    ssh -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -R "$PORT:127.0.0.1:$PORT" "$DECK" &
    tunnel=$!
    trap 'kill $tunnel 2>/dev/null' EXIT INT TERM
    KIMOCHI_DEV_PORT=$PORT node node_modules/vite/bin/vite.js --config vite.dev.config.ts --port "$PORT" --strictPort
    ;;
  sync) sync_dist ;;
  restart)
    # By PID: only the Kimochi the Steam shortcut started (its reaper's children).
    remote "pids=\$(pgrep -f '^[^ ]*/reaper SteamLaunch AppId=$APP_ID ' || true)
      for p in \$pids; do pkill -TERM -P \$p || true; done
      sleep 3
      # Held open a while: Steam drops a launch whose ssh session ended first.
      steam steam://rungameid/$GAME_ID >/dev/null 2>&1 &
      sleep 20"
    ;;
  off)
    remote 'cd ~/.local/share/kimochi/gaming-mode && [ -f installed-release ] && ln -sfn "$(cat installed-release)" current && readlink current'
    ;;
  *)
    sed -n '2,22p' "$0"
    exit 2
    ;;
esac
