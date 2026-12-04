//! Running inside a Flatpak sandbox (packaging/flatpak/): what Kimochi does differently there.

use std::path::PathBuf;

/// Whether Kimochi runs in a Flatpak sandbox, which always has `/.flatpak-info`.
pub fn in_flatpak() -> bool {
    cfg!(target_os = "linux") && std::path::Path::new("/.flatpak-info").exists()
}

/// A directory the host sees at the same path, for files a host process reads by path (the
/// KWin bridge script, the tray icon's image): `$XDG_RUNTIME_DIR/app/<app id>`. Elsewhere in the
/// sandbox's runtime directory, and in its `/tmp`, files are the sandbox's alone. `None` outside
/// a Flatpak.
pub fn shared_runtime_dir() -> Option<PathBuf> {
    if !in_flatpak() {
        return None;
    }
    let runtime = std::env::var_os("XDG_RUNTIME_DIR")?;
    let id = std::env::var_os("FLATPAK_ID")?;
    Some(PathBuf::from(runtime).join("app").join(id))
}
