//! Optional GNOME Shell integration for validated Kimochi Wayland surfaces.
use serde_json::{json, Value};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};
use tauri::{Emitter, Manager};
use zbus::blocking::{connection::Builder, Connection, Proxy};

const NAME: &str = "dev.kimochi.GnomeOverlay";
const PATH: &str = "/dev/kimochi/GnomeOverlay";
static CONNECTION: Mutex<Option<Connection>> = Mutex::new(None);
static AVAILABLE: AtomicBool = AtomicBool::new(false);
static DESKTOP_POPUP: AtomicBool = AtomicBool::new(false);
static SHARED_OVERLAY: AtomicBool = AtomicBool::new(false);
static PANEL_PINS: AtomicBool = AtomicBool::new(false);
static READER_POPUPS: AtomicBool = AtomicBool::new(false);
static PIN_REVISION: Mutex<Option<String>> = Mutex::new(None);
/// The Shell's last pointer sample (its `Pointer` signal, every 20 ms while the shared overlay is
/// up and on every change): GNOME's stand-in for a global pointer, Shift and the buttons included.
static POINTER: Mutex<Option<crate::platform::PointerSample>> = Mutex::new(None);

fn eligible() -> bool {
    super::session().backend == super::Backend::Wayland
        && !super::layer::available()
        && super::session().compositor.as_deref() == Some("GNOME")
}

fn connection() -> Result<Connection, String> {
    let mut cached = CONNECTION.lock().map_err(|e| e.to_string())?;
    if cached.is_none() {
        *cached = Some(
            Builder::session()
                .map_err(|e| e.to_string())?
                .method_timeout(Duration::from_secs(2))
                .build()
                .map_err(|e| e.to_string())?,
        );
    }
    Ok(cached.as_ref().unwrap().clone())
}

const UUID: &str = "kimochi-overlay@hamstu.github.io";
const METADATA: &str = include_str!("../../../gnome-extension/metadata.json");
const LOADER: &str = include_str!("../../../gnome-extension/extension.js");
const IMPLEMENTATION: &str = include_str!("../../../gnome-extension/implementation.js");

/// A GNOME tool (`gsettings`, `gnome-extensions`, `gnome-shell`), run where GNOME is: from the
/// Flatpak, on the host (`flatpak-spawn --host`), since the sandbox has neither the tools nor the
/// Shell's settings (its `gsettings` would write the sandbox's own store).
fn gnome_tool(program: &str) -> std::process::Command {
    let command = std::process::Command::new(program);
    if crate::flatpak::in_flatpak() {
        crate::flatpak::host::command(&command)
    } else {
        command
    }
}

/// The host's data folder, where GNOME looks for extensions. A Flatpak's `XDG_DATA_HOME` is its own
/// (`~/.var/app/dev.kimochi.app/data`); the manifest shares the extension's folder under the host's
/// (`xdg-data/gnome-shell/extensions/<uuid>`), which is asked of the host once.
fn host_data_home() -> Option<std::path::PathBuf> {
    static HOST: std::sync::OnceLock<Option<std::path::PathBuf>> = std::sync::OnceLock::new();
    HOST.get_or_init(|| {
        let asked = gnome_tool("sh")
            .args(["-c", r#"printf %s "${XDG_DATA_HOME:-$HOME/.local/share}""#])
            .output()
            .ok()
            .filter(|out| out.status.success())
            .map(|out| String::from_utf8_lossy(&out.stdout).into_owned())
            .filter(|dir| dir.starts_with('/'));
        asked
            .map(std::path::PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|h| std::path::PathBuf::from(h).join(".local/share")))
    })
    .clone()
}

fn extension_dir() -> Result<std::path::PathBuf, String> {
    if crate::flatpak::in_flatpak() {
        let home = host_data_home().ok_or("User data directory unavailable")?;
        return Ok(home.join("gnome-shell/extensions").join(UUID));
    }
    let home = std::env::var_os("XDG_DATA_HOME")
        .map(std::path::PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| std::path::PathBuf::from(h).join(".local/share")))
        .ok_or("User data directory unavailable")?;
    Ok(home.join("gnome-shell/extensions").join(UUID))
}

/// What is on disk: `installed` once the reader has set the extension up, `current` when its
/// metadata, loader and implementation are this build's (GNOME may still be running an older one
/// until the next login).
fn installed() -> (bool, bool) {
    let Ok(dir) = extension_dir() else { return (false, false) };
    if !dir.join("metadata.json").exists() {
        return (false, false);
    }
    let read = |name: &str| std::fs::read_to_string(dir.join(name));
    let current = read("metadata.json").is_ok_and(|text| text == METADATA)
        && read("extension.js").is_ok_and(|text| text == LOADER)
        && digest(IMPLEMENTATION).is_ok_and(|revision| read("revision").is_ok_and(|text| text.trim() == revision));
    (true, current)
}

pub fn status() -> Value {
    if !eligible() {
        return json!({"available":false});
    }
    let (installed, current) = installed();
    let result = (|| -> Result<Value, String> {
        let conn = connection()?;
        let proxy = Proxy::new(&conn, NAME, PATH, NAME).map_err(|e| e.to_string())?;
        let text: String = proxy.call("Status", &()).map_err(|e| e.to_string())?;
        let mut value: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
        if value["protocol"] != 1 {
            return Err("Unsupported GNOME overlay protocol".into());
        }
        if value.get("hideButton").is_none() {
            return Err("GNOME cached an older extension; log out and back in to load the safety update".into());
        }
        value["available"] = json!(true);
        Ok(value)
    })();
    SHARED_OVERLAY.store(result.as_ref().is_ok_and(|value| value["sharedOverlay"] == true), Ordering::SeqCst);
    PANEL_PINS.store(result.as_ref().is_ok_and(|value| value["windowPolicy"] == true), Ordering::SeqCst);
    DESKTOP_POPUP.store(result.as_ref().is_ok_and(|value| value["desktopPopup"] == true), Ordering::SeqCst);
    READER_POPUPS.store(result.as_ref().is_ok_and(|value| value["readerPopups"] == true), Ordering::SeqCst);
    AVAILABLE.store(result.is_ok(), Ordering::SeqCst);
    if result.is_err() {
        *PIN_REVISION.lock().unwrap() = None;
    }
    let mut value = result.unwrap_or_else(|error| json!({"available":false,"reason":error}));
    value["installed"] = json!(installed);
    value["current"] = json!(current);
    value
}

/// On launch, keep an extension the reader set up (welcome guide) in step with this build. Native
/// window capture lists windows through its `Windows` method, which an extension from an older
/// Kimochi lacks, and newer GNOME releases need its fixes, so this runs before the capture backend
/// is chosen: an implementation-only update reloads in place and this launch already lists windows
/// itself instead of opening the screen-share dialog. A new loader or metadata waits for the next
/// login. Never installs an extension that isn't there. Returns the update's result when it ran.
pub fn keep_current() -> Option<Result<Value, String>> {
    if !eligible() {
        return None;
    }
    let (installed, current) = installed();
    // Turned off in GNOME's Extensions app: updating would turn it back on (`install` enables it).
    if !installed || !enabled_in_gnome() {
        return None;
    }
    let running = status();
    let revision = digest(IMPLEMENTATION).ok()?;
    // Up to date on disk, and either running this build or waiting for a login to load it.
    if current && (running["available"] != true || running["revision"] == revision.as_str()) {
        return None;
    }
    let result = install();
    match &result {
        Ok(value) => {
            if value["live"] == true {
                invalidate_pins();
            }
            eprintln!("GNOME: extension updated to this build's revision (live: {})", value["live"]);
        }
        Err(e) => eprintln!("GNOME: extension update failed: {e}"),
    }
    Some(result)
}

/// Whether GNOME's `enabled-extensions` lists ours: off once the reader turns it off in Extensions.
fn enabled_in_gnome() -> bool {
    let Ok(out) = gnome_tool("gsettings").args(["get", "org.gnome.shell", "enabled-extensions"]).output() else {
        return false;
    };
    out.status.success() && String::from_utf8_lossy(&out.stdout).contains(&format!("'{UUID}'"))
}

pub fn request(operation: &str, payload: Value) -> Result<Value, String> {
    // Capability probes are valid on every Linux desktop. Only actual GNOME
    // operations require eligibility; otherwise optional integration breaks lookup.
    if operation == "status" {
        let mut value = status();
        // Only here, not in `status` (polled internally): it spawns gsettings.
        if eligible() && value["installed"] == true {
            value["enabled"] = json!(enabled_in_gnome());
        }
        return Ok(value);
    }
    if !eligible() {
        return Err("GNOME integration requires GNOME Wayland without native layer-shell".into());
    }
    if operation == "install" || operation == "update" {
        return install();
    }
    if operation == "crop"
        || operation == "track"
        || operation == "shortcuts"
        || operation == "controller"
        || operation == "surface"
    {
        let conn = connection()?;
        let proxy = Proxy::new(&conn, NAME, PATH, NAME).map_err(|e| e.to_string())?;
        let reply: String = proxy
            .call(
                match operation {
                    "surface" => "Surface",
                    "crop" => "Crop",
                    "track" => "Track",
                    "controller" => "Controller",
                    _ => "Shortcuts",
                },
                &(payload.to_string(),),
            )
            .map_err(|e| e.to_string())?;
        return serde_json::from_str(&reply).map_err(|e| e.to_string());
    }
    if operation == "own-window" {
        let conn = connection()?;
        let proxy = Proxy::new(&conn, NAME, PATH, NAME).map_err(|e| e.to_string())?;
        let reply: String = proxy.call("OwnWindow", &(payload.to_string(),)).map_err(|e| e.to_string())?;
        return serde_json::from_str(&reply).map_err(|e| e.to_string());
    }
    let conn = connection()?;
    let proxy = Proxy::new(&conn, NAME, PATH, NAME).map_err(|e| e.to_string())?;
    let method = match operation {
        "present" => "Present",
        "clear" => "Clear",
        "highlight" => "Highlight",
        _ => return Err("Unknown GNOME overlay operation".into()),
    };
    if method == "Clear" {
        proxy.call::<_, _, ()>(method, &()).map_err(|e| e.to_string())?;
    } else {
        proxy.call::<_, _, ()>(method, &(payload.to_string(),)).map_err(|e| e.to_string())?;
    }
    Ok(json!({"ok":true}))
}

#[cfg(test)]
mod status_tests {
    #[test]
    fn optional_integration_status_is_queryable_on_any_desktop() {
        let status = super::request("status", serde_json::Value::Null)
            .expect("an unsupported desktop reports unavailable, not an IPC error");
        assert!(status["available"].is_boolean());
    }
}

/// GNOME Shell majors the extension declares (metadata.json) and is tested against
/// (scripts/e2e-gnome). GNOME refuses to load it on a major not listed there.
const SHELL_VERSIONS: [u32; 6] = [46, 47, 48, 49, 50, 51];
/// SHA-256 of every metadata.json a release has installed (`git show <tag>:src-tauri/gnome-extension/metadata.json`),
/// the current one included: an install of any of them is ours to replace, anything else is a user
/// edit. When metadata.json changes, add its new hash here (`shipped_extension_files_are_ours_to_replace`
/// fails until you do).
const KNOWN_METADATA: [&str; 4] = [
    "8e1f3b5aec478df527b2edd83d35dde3144f523290cd91627697d0ca9ddebcae", // v0.2.0 (repository still `kimochi-tauri`)
    "be3f1c1f49909c08dd0d462d8cea90be1555dcc259a47b7eb1ecec232fb5fdee", // v0.2.1–v0.8.1 (GNOME 46 only)
    "c9b087f18116f14517173772d3007a436cf1bbb52324e35c3079a99d85dec6a4", // v0.9.0
    "d731d68fa91ffcf8fc8674e0a18a8784d482c6336754d5ec70d751108fb4971c", // v1.0.0–
];
/// SHA-256 of every extension.js (the loader) a build has installed, the current one included. Only
/// these are replaced; anything else is a user edit. When extension.js changes, add its new hash here
/// (`shipped_extension_files_are_ours_to_replace` fails until you do).
const KNOWN_LOADERS: [&str; 4] = [
    "b9feb3db6467f2378e34287b70cee76b87117153eafdc9cf8941863fc8561941", // pre-release builds
    "f5bd97906b2e33b5d684b5ddaab6c73dad6deba51cc49d9c0e80f084fd3268d5", // nightly
    "3450f02dd6ab805ae5234f71dc7c5eda8b02baaf0ec3fc79040301e9e8bb49d7", // v0.2.0–v0.9.0
    "edd3b4f0ad9e78454297a82a3d8551da13e2250aefe592fcc46d48acda2282b5", // v1.0.0–
];

/// The major of a Shell version, as the Shell reports it over D-Bus (`50.1`) or as
/// `gnome-shell --version` prints it (`GNOME Shell 50.1`).
fn shell_major(version: &str) -> Option<u32> {
    let version = version.trim();
    version
        .strip_prefix("GNOME Shell ")
        .unwrap_or(version)
        .split(['.', ' ', '-'])
        .next()
        .and_then(|major| major.parse::<u32>().ok())
}

fn shell_supported(version: &str) -> bool {
    shell_major(version).is_some_and(|major| SHELL_VERSIONS.contains(&major))
}

fn running_shell_version() -> Result<String, String> {
    let conn = connection()?;
    let proxy =
        Proxy::new(&conn, "org.gnome.Shell", "/org/gnome/Shell", "org.gnome.Shell").map_err(|e| e.to_string())?;
    proxy.get_property::<String>("ShellVersion").map_err(|e| e.to_string())
}

/// The running Shell's version. Asked of the Shell itself (`org.gnome.Shell`'s `ShellVersion`):
/// it is the process that will load the extension, and it answers whatever our environment is.
/// `gnome-shell --version` is only the fallback: on a reader's Ubuntu 26.04 (GNOME 50.1) it gave
/// the release build no output, and the install was refused as an unsupported GNOME.
fn shell_version() -> Result<String, String> {
    let asked = match running_shell_version() {
        Ok(version) if shell_major(&version).is_some() => return Ok(version),
        Ok(version) => format!("unexpected answer {version:?}"),
        Err(error) => error,
    };
    let printed = match gnome_tool("gnome-shell").arg("--version").output() {
        Ok(out) => {
            let version = String::from_utf8_lossy(&out.stdout).trim().to_owned();
            if shell_major(&version).is_some() {
                return Ok(version);
            }
            let stderr = String::from_utf8_lossy(&out.stderr);
            format!("{}, output {version:?}, errors {:?}", out.status, stderr.trim())
        }
        Err(error) => error.to_string(),
    };
    Err(format!(
        "Kimochi couldn't find out which GNOME version this is. GNOME Shell: {asked}. gnome-shell --version: {printed}"
    ))
}

#[cfg(test)]
mod upgrade_tests {
    use super::{digest, KNOWN_LOADERS, KNOWN_METADATA, LOADER, METADATA};

    /// Every build installs the loader and metadata it carries, so today's files must already be on
    /// the lists the next build accepts: otherwise its users' extension is "edited" and never updated.
    #[test]
    fn shipped_extension_files_are_ours_to_replace() {
        let loader = digest(LOADER).unwrap();
        assert!(KNOWN_LOADERS.contains(&loader.as_str()), "add extension.js's hash {loader} to KNOWN_LOADERS");
        let metadata = digest(METADATA).unwrap();
        assert!(KNOWN_METADATA.contains(&metadata.as_str()), "add metadata.json's hash {metadata} to KNOWN_METADATA");
    }

    /// The files every release tag shipped, from git (when the checkout has the tags).
    #[test]
    fn every_released_extension_is_ours_to_replace() {
        let git = |args: &[&str]| {
            std::process::Command::new("git")
                .current_dir(env!("CARGO_MANIFEST_DIR"))
                .args(args)
                .output()
                .ok()
                .filter(|out| out.status.success())
                .map(|out| out.stdout)
        };
        let Some(tags) = git(&["tag", "--list", "v*"]) else {
            eprintln!("not a git checkout; skipped");
            return;
        };
        let tags = String::from_utf8(tags).unwrap();
        for tag in tags.lines() {
            for (file, known) in [("extension.js", &KNOWN_LOADERS[..]), ("metadata.json", &KNOWN_METADATA[..])] {
                let Some(contents) = git(&["show", &format!("{tag}:src-tauri/gnome-extension/{file}")]) else {
                    continue;
                };
                let hash = digest(&String::from_utf8(contents).unwrap()).unwrap();
                assert!(
                    known.contains(&hash.as_str()),
                    "{tag} shipped {file} {hash}, which an update refuses to replace"
                );
            }
        }
    }
}

#[cfg(test)]
mod version_tests {
    #[test]
    fn supported_shell_versions_match_the_extension_metadata() {
        let metadata: serde_json::Value =
            serde_json::from_str(include_str!("../../../gnome-extension/metadata.json")).unwrap();
        let declared: Vec<u32> = metadata["shell-version"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().parse().unwrap())
            .collect();
        assert_eq!(declared, super::SHELL_VERSIONS);
        for (text, ok) in [
            ("GNOME Shell 46.0\n", true),
            ("GNOME Shell 48.8", true),
            ("GNOME Shell 51.1", true),
            ("GNOME Shell 50.alpha", true),
            ("GNOME Shell 45.5", false),
            ("GNOME Shell 52.0", false),
            ("", false),
            // As the Shell reports itself over D-Bus.
            ("50.1", true),
            ("46.0", true),
            ("51.rc", true),
            ("45.5", false),
            ("52", false),
            ("unknown", false),
        ] {
            assert_eq!(super::shell_supported(text), ok, "{text}");
        }
    }

    /// In a GNOME session, the Shell answers for itself, without running `gnome-shell`.
    #[test]
    fn the_running_shell_reports_its_version() {
        if std::env::var("XDG_CURRENT_DESKTOP").is_ok_and(|d| d.contains("GNOME"))
            && std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_some()
        {
            let version = super::running_shell_version();
            assert!(version.as_deref().is_ok_and(|v| super::shell_major(v).is_some()), "{version:?}");
        }
    }
}

fn install() -> Result<Value, String> {
    let version = shell_version()?;
    if !shell_supported(&version) {
        return Err(format!(
            "This integration supports GNOME {}–{}; this is GNOME {}",
            SHELL_VERSIONS[0],
            SHELL_VERSIONS[SHELL_VERSIONS.len() - 1],
            version.strip_prefix("GNOME Shell ").unwrap_or(&version)
        ));
    }
    let dir = extension_dir()?;
    let files = [("metadata.json", METADATA), ("extension.js", LOADER)];
    let revision = digest(IMPLEMENTATION)?;
    let running = status();
    let previous_revision =
        running["revision"].as_str().map(str::to_owned).or_else(|| std::fs::read_to_string(dir.join("revision")).ok());
    let bootstrapping =
        dir.exists() && std::fs::read_to_string(dir.join("extension.js")).map_err(|e| e.to_string())? != files[1].1;
    if bootstrapping {
        // Accept only exact known Kimochi entry points, never arbitrary user edits.
        let installed = std::fs::read_to_string(dir.join("extension.js")).map_err(|e| e.to_string())?;
        let installed_hash = digest(&installed)?;
        if !KNOWN_LOADERS.contains(&installed_hash.as_str()) {
            return Err("Existing Kimochi extension has unrecognized edits; it was not overwritten".into());
        }
        let backup = dir.join(format!("extension.js.before-{installed_hash}"));
        if backup.exists() && std::fs::read_to_string(&backup).map_err(|e| e.to_string())? != installed {
            return Err("Existing Kimochi loader backup differs; it was not overwritten".into());
        }
        if !backup.exists() {
            std::fs::copy(dir.join("extension.js"), backup).map_err(|e| e.to_string())?;
        }
    }
    std::fs::create_dir_all(dir.join("revisions")).map_err(|e| e.to_string())?;
    for (name, contents) in files {
        let path = dir.join(name);
        if path.exists() && name == "metadata.json" {
            // Earlier releases' metadata (fewer shell versions, the repository's old name) is ours
            // to replace; anything else is a user edit.
            let installed = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
            if installed != contents && !KNOWN_METADATA.contains(&digest(&installed)?.as_str()) {
                return Err("Existing Kimochi metadata differs; it was not overwritten".into());
            }
        }
        std::fs::write(path, contents).map_err(|e| e.to_string())?;
    }
    let implementation_path = dir.join("revisions").join(format!("{revision}.js"));
    if implementation_path.exists()
        && std::fs::read_to_string(&implementation_path).map_err(|e| e.to_string())? != IMPLEMENTATION
    {
        return Err("Immutable GNOME implementation differs".into());
    }
    std::fs::write(implementation_path, IMPLEMENTATION).map_err(|e| e.to_string())?;
    if let Some(previous) = &previous_revision {
        std::fs::write(dir.join("previous-revision"), previous).map_err(|e| e.to_string())?;
    }
    std::fs::write(dir.join("revision.next"), &revision).map_err(|e| e.to_string())?;
    std::fs::rename(dir.join("revision.next"), dir.join("revision")).map_err(|e| e.to_string())?;
    // Register only our UUID, preserving the user's other enabled extensions.
    // GNOME discovers a new local extension at the next login.
    use glib::variant::ToVariant;
    let current = gnome_tool("gsettings")
        .args(["get", "org.gnome.shell", "enabled-extensions"])
        .output()
        .map_err(|e| e.to_string())?;
    if !current.status.success() {
        return Err(String::from_utf8_lossy(&current.stderr).into_owned());
    }
    let text = String::from_utf8_lossy(&current.stdout);
    let variant = glib::Variant::parse(None, text.trim()).map_err(|e| e.to_string())?;
    let mut names = variant.get::<Vec<String>>().ok_or("Unexpected enabled-extensions setting")?;
    let uuid = UUID;
    if !names.iter().any(|name| name == uuid) {
        names.push(uuid.into());
        let result = gnome_tool("gsettings")
            .args(["set", "org.gnome.shell", "enabled-extensions", names.to_variant().print(true).as_str()])
            .output()
            .map_err(|e| e.to_string())?;
        if !result.status.success() {
            return Err(String::from_utf8_lossy(&result.stderr).into_owned());
        }
    }
    let enabled = gnome_tool("gnome-extensions").args(["enable", UUID]).output().map_err(|e| e.to_string())?;
    let restart = || -> Result<(), String> {
        let conn = connection()?;
        let proxy = Proxy::new(
            &conn,
            "org.gnome.Shell.Extensions",
            "/org/gnome/Shell/Extensions",
            "org.gnome.Shell.Extensions",
        )
        .map_err(|e| e.to_string())?;
        let disabled: bool = proxy.call("DisableExtension", &(uuid,)).map_err(|e| e.to_string())?;
        if !disabled {
            return Err("GNOME did not disable Kimochi for reload".into());
        }
        let enabled: bool = proxy.call("EnableExtension", &(uuid,)).map_err(|e| e.to_string())?;
        if !enabled {
            return Err("GNOME did not enable Kimochi after reload".into());
        }
        Ok(())
    };
    let mut live = false;
    if !bootstrapping {
        let restarted = restart();
        for _ in 0..40 {
            if restarted.is_ok() && status()["revision"] == revision {
                live = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        if !live {
            if let Some(previous) = previous_revision {
                // Restore the last revision if a hot implementation fails startup.
                std::fs::write(dir.join("revision.next"), previous).map_err(|e| e.to_string())?;
                std::fs::rename(dir.join("revision.next"), dir.join("revision")).map_err(|e| e.to_string())?;
                restart()?;
            }
        }
    }
    Ok(
        json!({"installed":true,"enabled":enabled.status.success(),"revision":revision,"live":live,"needsLogin":bootstrapping || !live && !status()["desktopPopup"].as_bool().unwrap_or(false),
        "message":if bootstrapping { "The updated extension loader needs a new login. Save your work and log out/in once; implementation-only updates can still reload in place afterward." } else if live { "GNOME extension updated in place; no logout required." } else if status()["desktopPopup"] == true { "Update could not be verified; the previous implementation was restored. See GNOME extension errors." } else { "The versioned loader is installed. GNOME has cached the old entry point; save your work and log out/in once. Future implementation updates reload in place." }}),
    )
}

pub fn start(app: tauri::AppHandle) {
    if !eligible() {
        return;
    }
    let pointer_app = app.clone();
    let _ = std::thread::Builder::new().name("gnome-shared-pointer".into()).spawn(move || loop {
        let _ = (|| -> Result<(), String> {
            let conn = connection()?;
            let proxy = Proxy::new(&conn, NAME, PATH, NAME).map_err(|e| e.to_string())?;
            let mut placed = Value::Null;
            for event in proxy.receive_signal("Pointer").map_err(|e| e.to_string())? {
                let (text,): (String,) = event.body().deserialize().map_err(|e| e.to_string())?;
                if text.len() <= 4096 {
                    if let Ok(payload) = serde_json::from_str::<Value>(&text) {
                        *POINTER.lock().unwrap() = sample(&payload);
                        // Where the Shell put the surface, when that changes (samples come 50
                        // times a second). The pointer itself reaches the overlay from the cursor
                        // poll (`pointer_sample`), with the Shift gate's verdict. `down`: whether a
                        // drag of the source window may still be going (ui/gnome-overlay.js).
                        let placement = json!({"sourceId": payload["sourceId"], "origin": payload["origin"],
                            "bounds": payload["bounds"], "visible": payload["visible"], "down": payload["down"]});
                        if placement != placed {
                            let _ = pointer_app.emit_to("overlay", "gnome-surface", &placement);
                            placed = placement;
                        }
                    }
                }
            }
            Ok(())
        })();
        // No Shell, no pointer: the cursor poll falls back to ungated words.
        *POINTER.lock().unwrap() = None;
        std::thread::sleep(Duration::from_secs(2));
    });
    let action_app = app.clone();
    let _ = std::thread::Builder::new().name("gnome-action-events".into()).spawn(move || loop {
        let _ = (|| -> Result<(), String> {
            let conn = connection()?;
            let proxy = Proxy::new(&conn, NAME, PATH, NAME).map_err(|e| e.to_string())?;
            for event in proxy.receive_signal("Action").map_err(|e| e.to_string())? {
                let (name,): (String,) = event.body().deserialize().map_err(|e| e.to_string())?;
                if name == "controllerClosed" {
                    let _ = action_app.emit("gnome-controller-closed", ());
                } else {
                    super::shortcuts::dispatch_gnome(&action_app, &name);
                }
            }
            Ok(())
        })();
        std::thread::sleep(Duration::from_secs(2));
    });
    let track_app = app.clone();
    let _ = std::thread::Builder::new().name("gnome-track-events".into()).spawn(move || loop {
        let _ = (|| -> Result<(), String> {
            let conn = connection()?;
            let proxy = Proxy::new(&conn, NAME, PATH, NAME).map_err(|e| e.to_string())?;
            for event in proxy.receive_signal("TrackResult").map_err(|e| e.to_string())? {
                let (text,): (String,) = event.body().deserialize().map_err(|e| e.to_string())?;
                if text.len() <= 4096 {
                    if let Ok(payload) = serde_json::from_str::<Value>(&text) {
                        if payload["linked"] == true {
                            if let Some(id) = payload["sourceId"].as_str() {
                                refresh_identity(&track_app.state::<crate::state::Shared>(), id);
                            }
                        }
                        let _ = track_app.emit("gnome-track-result", payload);
                    }
                }
            }
            Ok(())
        })();
        std::thread::sleep(Duration::from_secs(2));
    });
    let crop_app = app.clone();
    let _ = std::thread::Builder::new().name("gnome-crop-events".into()).spawn(move || loop {
        let _ = (|| -> Result<(), String> {
            let conn = connection()?;
            let proxy = Proxy::new(&conn, NAME, PATH, NAME).map_err(|e| e.to_string())?;
            for event in proxy.receive_signal("CropResult").map_err(|e| e.to_string())? {
                let (text,): (String,) = event.body().deserialize().map_err(|e| e.to_string())?;
                if text.len() <= 4096 {
                    if let Ok(payload) = serde_json::from_str::<Value>(&text) {
                        super::capture::mark_hidden();
                        let _ = crop_app.emit("gnome-crop-result", payload);
                    }
                }
            }
            Ok(())
        })();
        std::thread::sleep(Duration::from_secs(2));
    });
    let modifier_app = app.clone();
    let _ = std::thread::Builder::new().name("gnome-modifier".into()).spawn(move || loop {
        let _ = (|| -> Result<(), String> {
            let conn = connection()?;
            let proxy = Proxy::new(&conn, NAME, PATH, NAME).map_err(|e| e.to_string())?;
            for event in proxy.receive_signal("Modifier").map_err(|e| e.to_string())? {
                let (shift,): (bool,) = event.body().deserialize().map_err(|e| e.to_string())?;
                let _ = modifier_app.emit("linux-dictionary-modifier", json!({"shift":shift}));
            }
            Ok(())
        })();
        std::thread::sleep(Duration::from_secs(2));
    });
    let dismiss_app = app.clone();
    let _ = std::thread::Builder::new().name("gnome-popup-dismiss".into()).spawn(move || loop {
        let _ = (|| -> Result<(), String> {
            let conn = connection()?;
            let proxy = Proxy::new(&conn, NAME, PATH, NAME).map_err(|e| e.to_string())?;
            for _ in proxy.receive_signal("Dismiss").map_err(|e| e.to_string())? {
                let _ = dismiss_app.emit("gnome-popup-dismiss", ());
            }
            Ok(())
        })();
        std::thread::sleep(Duration::from_secs(2));
    });
    let _ = std::thread::Builder::new().name("gnome-overlay-events".into()).spawn(move || loop {
        let result = (|| -> Result<(), String> {
            let conn = connection()?;
            let proxy = Proxy::new(&conn, NAME, PATH, NAME).map_err(|e| e.to_string())?;
            let events = proxy.receive_signal("Lookup").map_err(|e| e.to_string())?;
            for event in events {
                let (text,): (String,) = event.body().deserialize().map_err(|e| e.to_string())?;
                if text.len() > 4096 {
                    continue;
                }
                if let Ok(payload) = serde_json::from_str::<Value>(&text) {
                    let _ = app.emit("gnome-overlay-lookup", payload);
                }
            }
            Ok(())
        })();
        if result.is_err() {
            AVAILABLE.store(false, Ordering::SeqCst);
            DESKTOP_POPUP.store(false, Ordering::SeqCst);
        }
        std::thread::sleep(Duration::from_secs(2));
    });
}

pub struct Suppressed(bool);
impl Drop for Suppressed {
    fn drop(&mut self) {
        if self.0 {
            let _ = suspend(false);
        }
    }
}
fn suspend(on: bool) -> Result<bool, String> {
    let conn = connection()?;
    Proxy::new(&conn, NAME, PATH, NAME).map_err(|e| e.to_string())?.call("Suspend", &(on,)).map_err(|e| e.to_string())
}
pub fn suppress() -> Result<Suppressed, String> {
    if !eligible() || !AVAILABLE.load(Ordering::SeqCst) {
        return Ok(Suppressed(false));
    }
    if suspend(true)? {
        super::capture::mark_hidden();
    }
    Ok(Suppressed(true))
}

/// Only a supported GNOME own-window bridge may supply otherwise unavailable origins.
pub fn desktop_popup() -> bool {
    eligible() && DESKTOP_POPUP.load(Ordering::SeqCst)
}
pub fn own_bounds(w: &tauri::WebviewWindow) -> Result<kimochi_capture::Rect, String> {
    let value = request("own-window", json!({"label":w.label()}))?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

/// Where Kimochi's own windows among `labels` are on screen, from the Shell: a Wayland client
/// is never told where its windows are, so what GTK reports (the origin) is no use for blanking
/// them out of a capture. `None` outside GNOME's integration; a window the Shell cannot find
/// (not mapped, or not titled `Kimochi · label`) is left out.
pub fn own_frames(app: &tauri::AppHandle, labels: &[&str]) -> Option<Vec<kimochi_capture::Rect>> {
    if !eligible() {
        return None;
    }
    Some(
        labels
            .iter()
            .filter_map(|label| app.get_webview_window(label))
            .filter(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false))
            .filter_map(|w| own_bounds(&w).ok())
            .collect(),
    )
}

/// Whether the Shell places the Yomitan API pop-up's windows (`reader-popup*`): an extension from
/// an older Kimochi cannot, and Mutter then opens them wherever it likes, under the focused window.
pub fn reader_popups() -> bool {
    eligible() && READER_POPUPS.load(Ordering::SeqCst)
}

/// Puts a Yomitan API pop-up window at `rect` (global logical points) and keeps it above other
/// windows. The Shell finds the window by its title and finishes the move once it maps, so this
/// can run before the window is shown.
pub fn place_reader_popup(w: &tauri::WebviewWindow, rect: kimochi_capture::Rect) -> Result<(), String> {
    w.set_title(&format!("Kimochi · {}", w.label())).map_err(|e| e.to_string())?;
    request("own-window", json!({"label":w.label(),"rect":rect}))?;
    w.set_size(tauri::LogicalSize::new(rect.width, rect.height)).map_err(|e| e.to_string())
}

/// Each monitor's bounds and work area, in global logical points, from the Shell: a Wayland
/// client is told neither. Empty outside GNOME's integration.
pub fn monitors() -> Vec<(kimochi_capture::Rect, kimochi_capture::Rect)> {
    if !eligible() {
        return Vec::new();
    }
    monitors_in(&status())
}

fn monitors_in(status: &Value) -> Vec<(kimochi_capture::Rect, kimochi_capture::Rect)> {
    let rect = |v: &Value| -> Option<kimochi_capture::Rect> {
        let r: kimochi_capture::Rect = serde_json::from_value(v.clone()).ok()?;
        (r.width > 0. && r.height > 0.).then_some(r)
    };
    status["monitors"]
        .as_array()
        .map(|list| {
            list.iter()
                .filter_map(|m| {
                    let bounds = rect(m)?;
                    Some((bounds, rect(&m["workArea"]).unwrap_or(bounds)))
                })
                .collect()
        })
        .unwrap_or_default()
}

pub fn eligible_popup_session() -> bool {
    eligible()
}
pub fn shared_overlay() -> bool {
    eligible() && SHARED_OVERLAY.load(Ordering::SeqCst)
}

/// The Shell's `Pointer` payload as a cursor sample (global logical points, the overlay's
/// regions' space).
fn sample(payload: &Value) -> Option<crate::platform::PointerSample> {
    let flag = |key: &str| payload[key].as_bool().unwrap_or(false);
    Some(crate::platform::PointerSample {
        x: payload["x"].as_f64()?,
        y: payload["y"].as_f64()?,
        down: flag("down"),
        modifiers: crate::platform::Modifiers {
            shift: flag("shift"),
            ctrl: flag("ctrl"),
            alt: flag("alt"),
            meta: flag("meta"),
        },
    })
}

/// The pointer, Shift and the buttons as GNOME Shell last reported them, while the shared overlay
/// is up: what lets the overlay's words pass clicks to the game until Shift is held
/// (`View::live_regions`), as on macOS, Windows and X11. A Wayland client sees none of it itself.
pub fn pointer_sample() -> Option<crate::platform::PointerSample> {
    if !shared_overlay() {
        return None;
    }
    *POINTER.lock().unwrap()
}
pub fn pin_supported(label: &str) -> bool {
    matches!(label, "log" | "settings" | "diagnostics" | "dictionary" | "welcome" | "sync-log")
}
pub fn panel_pins() -> bool {
    eligible() && PANEL_PINS.load(Ordering::SeqCst)
}

pub fn pin(w: &tauri::WebviewWindow, pinned: bool) -> Result<(), String> {
    if !panel_pins() {
        return Err("GNOME panel pinning requires the updated Kimochi extension".into());
    }
    w.set_title(&format!("Kimochi · {}", w.label())).map_err(|e| e.to_string())?;
    request("own-window", json!({"label":w.label(),"pinned":pinned}))?;
    Ok(())
}

pub fn pinned(w: &tauri::WebviewWindow) -> Option<bool> {
    if !panel_pins() || !pin_supported(w.label()) {
        return None;
    }
    request("own-window", json!({"label":w.label()})).ok()?.get("pinned")?.as_bool()
}

pub fn restore_pins(
    app: &tauri::AppHandle,
    settings: &crate::settings::Settings,
    revision: &str,
) -> Result<(), String> {
    let mut previous = PIN_REVISION.lock().map_err(|e| e.to_string())?;
    if previous.as_deref() == Some(revision) {
        return Ok(());
    }
    for window in app.webview_windows().values().filter(|w| pin_supported(w.label())) {
        let pinned = settings.get_or(&format!("nativeWindowPinned.{}", window.label()), false);
        pin(window, pinned || window.label() == "log" && crate::compact::active())?;
    }
    *previous = Some(revision.to_owned());
    Ok(())
}

pub fn invalidate_pins() {
    *PIN_REVISION.lock().unwrap() = None;
}

fn digest(contents: &str) -> Result<String, String> {
    let mut checksum = glib::Checksum::new(glib::ChecksumType::Sha256).ok_or("SHA256 unavailable")?;
    checksum.update(contents.as_bytes());
    checksum.string().ok_or_else(|| "Missing SHA digest".into())
}

/// A window source the Shell can track: a portal stream once linked, or a native source
/// (Mutter's own window id), which is bound by id and never matched.
fn trackable(source_id: &str) -> bool {
    source_id.starts_with("portal:window:") || native_window(source_id)
}
fn native_window(source_id: &str) -> bool {
    kimochi_capture::linux_native::window_handle(source_id).is_some()
}

/// Bind a native window source to its window in the Shell (by Mutter's id), unless it is
/// already: the Shell's overlay, crop editor and pop-ups then follow that window.
pub fn ensure_bound(source_id: &str) {
    if !eligible() || !native_window(source_id) {
        return;
    }
    let bound = request("track", json!({"operation":"status","sourceId":source_id})).is_ok_and(|v| !v.is_null());
    if !bound {
        match request("track", json!({"operation":"bind","sourceId":source_id})) {
            // Closed: the source watcher clears the selection (sources::clear_if_closed).
            Err(e) if e.contains("That window has closed") => {}
            Err(e) => eprintln!("GNOME: could not bind {source_id}: {e}"),
            Ok(_) => {}
        }
    }
}

/// A live GNOME pairing is explicit and scoped to this portal node/session, or a native
/// window's own id.
pub fn tracked_bounds(source_id: &str) -> Option<kimochi_capture::Rect> {
    if !eligible() || !trackable(source_id) {
        return None;
    }
    ensure_bound(source_id);
    let value = request("track", json!({"operation":"status","sourceId":source_id})).ok()?;
    serde_json::from_value(value["bounds"].clone()).ok()
}

pub fn match_window(source_id: &str, width: u32, height: u32) -> Option<kimochi_capture::Rect> {
    if native_window(source_id) {
        return tracked_bounds(source_id);
    }
    if !eligible() || !source_id.starts_with("portal:window:") {
        return None;
    }
    let value =
        request("track", json!({"operation":"match","sourceId":source_id,"width":width,"height":height})).ok()?;
    serde_json::from_value(value["bounds"].clone()).ok()
}

/// Refuse to stretch a partial or stale-sized portal buffer over a linked window.
pub fn tracked_frame_bounds(source_id: &str, width: u32, height: u32) -> Option<kimochi_capture::Rect> {
    if !eligible() || !trackable(source_id) {
        return None;
    }
    let value = request("track", json!({"operation":"status","sourceId":source_id})).ok()?;
    let rect: kimochi_capture::Rect = serde_json::from_value(value["bounds"].clone()).ok()?;
    let scale = value["scale"].as_f64()?;
    (scale > 0.
        && (rect.width * scale - f64::from(width)).abs() <= 2.
        && (rect.height * scale - f64::from(height)).abs() <= 2.)
        .then_some(rect)
}

/// Enrich only the active paired portal source; keep its current crop when naming
/// the formerly anonymous descriptor. Native live identity never survives closure.
/// The window's identity comes from the Shell integration here, or on Hyprland from the
/// window the portal stream is linked to (`tracking::identity`: Hyprland or KWin).
/// The window a portal window stream is linked to: its title, app name, app id and icon name.
/// GNOME's Shell extension answers when it runs; elsewhere the compositor bridge that linked it
/// (KWin's script on KDE Plasma, Hyprland's IPC). `None` while the stream is not linked.
fn linked_identity(source_id: &str) -> Option<Value> {
    if !source_id.starts_with("portal:window:") {
        return None;
    }
    if eligible() {
        request("track", json!({"operation":"status","sourceId":source_id})).ok()
    } else {
        super::tracking::identity(source_id)
    }
}

/// The portal's name for an anonymous window stream, before it is linked to a window.
const ANONYMOUS_WINDOW: &str = "Shared window";

/// Name the saved selection after the window its stream is linked to, and carry its crops along.
///
/// A source's crops are saved under a key made of its name and app (`descriptor_key`), and scans
/// read them through the saved selection. `decorate_source` gives a linked stream the same name
/// when it is listed, so `commit` saves under the key read here; this catches the selection up
/// when the window is linked, or retitled, after it was saved.
///
/// From the anonymous name, a crop the window already has wins: it is that window's own, saved the
/// last time it was shared. From a real title (the window was retitled), the crop in use moves to
/// the new title, as it would have on any platform that names windows itself.
pub fn refresh_identity(service: &crate::state::Shared, source_id: &str) {
    let Some(identity) = linked_identity(source_id) else { return };
    let Ok(mut descriptor) = service.settings.get("lastSelectedSource").map(|v| v.unwrap_or(Value::Null)) else {
        return;
    };
    if descriptor["sourceId"] != source_id {
        return;
    }
    let Some(title) = identity["title"].as_str().filter(|s| !s.trim().is_empty()) else {
        return;
    };
    let old = descriptor.clone();
    let old_name = old["name"].as_str().unwrap_or("");
    let old_key = crate::state::descriptor_key("window", old_name, old["appName"].as_str());
    descriptor["name"] = json!(title);
    descriptor["appName"] = identity["appName"].clone();
    descriptor["appId"] = identity["appId"].clone();
    if descriptor["iconName"] != identity["iconName"] || descriptor.get("icon").is_none() {
        descriptor["iconName"] = identity["iconName"].clone();
        descriptor["icon"] = identity["iconName"]
            .as_str()
            .and_then(|name| icon_png(name, 64))
            .map(|png| {
                use base64::Engine;
                json!(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png)))
            })
            .unwrap_or(Value::Null);
    }
    if descriptor == old {
        return;
    }
    let new_key = crate::state::descriptor_key("window", title, descriptor["appName"].as_str());
    // Full-screen windows keep a crop of their own (`shaped_crop_key`): carry that one.
    let fullscreen = service.source_fullscreen.load(std::sync::atomic::Ordering::Relaxed);
    let old_key = crate::state::shaped_crop_key(old_key, "window", fullscreen);
    let new_key = crate::state::shaped_crop_key(new_key, "window", fullscreen);
    let carry_over = old_name != ANONYMOUS_WINDOW;
    let crops = service.settings.get("cropRegions").ok().flatten().unwrap_or(Value::Null);
    let active = service.settings.get("cropScanEnabled").ok().flatten().unwrap_or(Value::Null);
    let anki = service.settings.get("ankiCropRegions").ok().flatten().unwrap_or(Value::Null);
    let mut changes = vec![(vec!["lastSelectedSource"], descriptor)];
    if new_key != old_key && (carry_over || crops.get(&new_key).is_none()) {
        if let Some(crop) = crops.get(&old_key) {
            changes.push((vec!["cropRegions", &new_key], crop.clone()));
            changes.push((vec!["cropScanEnabled", &new_key], active[&old_key].clone()));
        }
    }
    if new_key != old_key && (carry_over || anki.get(&new_key).is_none()) {
        if let Some(crop) = anki.get(&old_key).filter(|v| !v.is_null()) {
            changes.push((vec!["ankiCropRegions", &new_key], crop.clone()));
        }
    }
    let borrowed: Vec<(&[&str], Value)> = changes.iter().map(|(path, v)| (path.as_slice(), v.clone())).collect();
    if service.settings.set_many(&borrowed).is_ok() {
        service.view.lock().unwrap().revision += 1;
    }
}

// GTK/GdkPixbuf already ship through Tauri; no extra crate/version or icon binaries.
#[link(name = "gtk-3")]
extern "C" {
    fn gtk_icon_theme_get_default() -> *mut std::ffi::c_void;
    fn gtk_icon_theme_lookup_by_gicon(
        theme: *mut std::ffi::c_void,
        icon: *mut std::ffi::c_void,
        size: i32,
        flags: i32,
    ) -> *mut std::ffi::c_void;
    fn gtk_icon_info_load_icon(
        info: *mut std::ffi::c_void,
        error: *mut *mut glib::ffi::GError,
    ) -> *mut std::ffi::c_void;
}
#[link(name = "gio-2.0")]
extern "C" {
    fn g_icon_new_for_string(
        value: *const std::ffi::c_char,
        error: *mut *mut glib::ffi::GError,
    ) -> *mut std::ffi::c_void;
}
#[link(name = "gdk_pixbuf-2.0")]
extern "C" {
    fn gdk_pixbuf_save_to_bufferv(
        pixbuf: *mut std::ffi::c_void,
        buffer: *mut *mut std::ffi::c_char,
        size: *mut usize,
        kind: *const std::ffi::c_char,
        keys: *mut *mut std::ffi::c_char,
        values: *mut *mut std::ffi::c_char,
        error: *mut *mut glib::ffi::GError,
    ) -> i32;
}
pub(super) fn icon_png(name: &str, size: i32) -> Option<Vec<u8>> {
    let name = name.to_owned();
    let load = move || unsafe {
        let name = std::ffi::CString::new(name).ok()?;
        let icon = g_icon_new_for_string(name.as_ptr(), std::ptr::null_mut());
        if icon.is_null() {
            return None;
        }
        let theme = gtk_icon_theme_get_default();
        let info =
            if theme.is_null() { std::ptr::null_mut() } else { gtk_icon_theme_lookup_by_gicon(theme, icon, size, 16) };
        glib::gobject_ffi::g_object_unref(icon.cast());
        if info.is_null() {
            return None;
        }
        let pixbuf = gtk_icon_info_load_icon(info, std::ptr::null_mut());
        glib::gobject_ffi::g_object_unref(info.cast());
        if pixbuf.is_null() {
            return None;
        }
        let mut bytes = std::ptr::null_mut();
        let mut length = 0;
        let ok = gdk_pixbuf_save_to_bufferv(
            pixbuf,
            &mut bytes,
            &mut length,
            c"png".as_ptr(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        );
        glib::gobject_ffi::g_object_unref(pixbuf.cast());
        if ok == 0 || bytes.is_null() {
            return None;
        }
        let result = std::slice::from_raw_parts(bytes.cast::<u8>(), length).to_vec();
        glib::ffi::g_free(bytes.cast());
        Some(result)
    };
    let context = glib::MainContext::default();
    if context.is_owner() {
        return load();
    }
    let (tx, rx) = std::sync::mpsc::channel();
    context.invoke(move || {
        let _ = tx.send(load());
    });
    rx.recv_timeout(Duration::from_secs(2)).ok().flatten()
}

/// The paired native window is authoritative for a portal window's identity.
/// Name a linked portal window stream after its window (see `refresh_identity`), on every desktop
/// that can link one: the name is part of the key its crops are saved under.
pub fn decorate_source(source: &mut kimochi_capture::Source) {
    let Some(value) = linked_identity(&source.id) else { return };
    if let Some(title) = value["title"].as_str().filter(|title| !title.trim().is_empty()) {
        source.name = title.to_owned();
    }
    if let Some(name) = value["appName"].as_str() {
        source.app = Some(name.to_owned());
    }
}

/// Resolve only the matched native app, never a guessed title-to-app association.
pub fn paired_app_icon_png(name: &str, target: isize) -> Option<Vec<u8>> {
    let identity = status()["tracked"].clone();
    if identity["appName"].as_str() != Some(name) && identity["title"].as_str() != Some(name) {
        return None;
    }
    icon_png(identity["iconName"].as_str()?, target.clamp(16, 256) as i32)
}

#[cfg(test)]
mod pointer_tests {
    use serde_json::json;

    #[test]
    fn monitors_come_from_the_shell_status_with_their_work_areas() {
        let status = serde_json::json!({"monitors": [
            {"x": 0, "y": 0, "width": 1728, "height": 1117,
             "workArea": {"x": 66, "y": 32, "width": 1662, "height": 1085}},
            {"x": 1728, "y": 0, "width": 1920, "height": 1080},
            {"x": 0, "y": 0, "width": 0, "height": 0}
        ]});
        let monitors = super::monitors_in(&status);
        assert_eq!(monitors.len(), 2);
        let (bounds, work) = monitors[0];
        assert_eq!((bounds.width, bounds.height), (1728., 1117.));
        assert_eq!((work.x, work.y, work.width, work.height), (66., 32., 1662., 1085.));
        // A monitor without a work area uses its bounds.
        assert_eq!(monitors[1].1.x, 1728.);
        assert!(super::monitors_in(&serde_json::json!({"available": false})).is_empty());
    }

    #[test]
    fn a_shell_pointer_sample_carries_position_buttons_and_modifiers() {
        let sample = super::sample(&json!({"x": 480.5, "y": 493, "down": true, "shift": true,
            "ctrl": false, "alt": true, "meta": false, "over": true, "blocked": false}))
        .unwrap();
        assert_eq!((sample.x, sample.y, sample.down), (480.5, 493., true));
        assert!(sample.modifiers.shift && sample.modifiers.alt && !sample.modifiers.ctrl && !sample.modifiers.meta);
        // Older or partial payloads: missing flags are up, a missing position is no sample.
        let bare = super::sample(&json!({"x": 1, "y": 2})).unwrap();
        assert!(!bare.down && !bare.modifiers.shift);
        assert!(super::sample(&json!({"y": 2})).is_none());
    }
}
