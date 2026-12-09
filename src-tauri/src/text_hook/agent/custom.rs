//! The reader's own Agent scripts: `.js` files in `<app data>/agent-scripts/`, matched to games by
//! the lines of their `==UserScript==` header, and run as the collection's are (its `libLoader.js`
//! loads them, and a `require('./libMono.js')` not found beside the script reads the collection's).
//!
//! ```text
//! // ==UserScript==
//! // @name     My game
//! // @exe      MyGame.exe        the executable's file name (any case)
//! // @steam    1234560           its Steam app id
//! // @window   マイゲーム          its exact window title (compared as the collection's titles are)
//! // @platform switch            for an emulated game, with @id (a title id or disc serial)
//! // @id       0100A3A00CC7E000
//! // @lang     ja
//! // ==/UserScript==
//! ```
//!
//! Each match line may be repeated; a script with none runs for no game. Files whose names start
//! with `lib`, or that have no header, are helpers a script may `require`, not scripts. Off unless
//! the reader turns them on (`textHookerCustomScripts`), and a matching script of theirs comes
//! before the collection's. Nothing here is fetched from anywhere: only what the reader put there.
//!
//! The folder is listed again whenever games are matched (each file parsed once per change), and
//! a script is read again each time it is started, so an edited script needs only a new hook.
use super::index::{self, Game, Script};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

/// The folder's name, in the app's data folder.
pub const FOLDER: &str = "agent-scripts";
/// The example written into the folder when it is made (under a name that does not run).
pub const EXAMPLE: &str = include_str!("example-unity-text.js");
pub const EXAMPLE_FILE: &str = "example-unity-text.js.example";

/// The platforms a script may name (as the collection's index does).
const PLATFORMS: &[&str] = &["pc", "switch", "psp", "ps2", "ps3", "vita", "3ds", "pc98"];

/// One file of the folder, as Settings lists it.
#[derive(Debug, Clone, Serialize)]
pub struct Entry {
    pub file: String,
    /// A script that can run; `None` for a helper or a file with a problem.
    #[serde(skip)]
    pub script: Option<&'static Script>,
    pub title: Option<String>,
    pub platform: Option<String>,
    /// What it matches, as the header says it (`exe: Game.exe`, `steam: 123`).
    pub matches: Vec<String>,
    /// Why it never runs.
    pub error: Option<String>,
    /// A file a script may `require` (a `lib*.js`, or one without a header).
    pub helper: bool,
    #[serde(skip)]
    exes: Vec<String>,
    #[serde(skip)]
    windows: Vec<String>,
}

/// The `@key value` lines of a script's header, each key with all its values.
fn header(source: &str) -> Option<HashMap<String, Vec<String>>> {
    let start = source.find("==UserScript==")?;
    let end = source[start..].find("==/UserScript==").map(|at| start + at)?;
    let mut keys: HashMap<String, Vec<String>> = HashMap::new();
    for line in source[start..end].lines() {
        let line = line.trim_start().trim_start_matches('/').trim();
        let Some(rest) = line.strip_prefix('@') else { continue };
        let (key, value) = rest.split_once(char::is_whitespace).unwrap_or((rest, ""));
        let value = value.trim();
        if !value.is_empty() {
            keys.entry(key.to_ascii_lowercase()).or_default().push(value.to_string());
        }
    }
    Some(keys)
}

/// What a file says it is.
pub fn parse(path: &Path, source: &str) -> Entry {
    let file = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let mut entry = Entry {
        file: file.clone(),
        script: None,
        title: None,
        platform: None,
        matches: Vec::new(),
        error: None,
        helper: false,
        exes: Vec::new(),
        windows: Vec::new(),
    };
    let keys = match header(source) {
        Some(keys) if !file.to_ascii_lowercase().starts_with("lib") => keys,
        _ => {
            entry.helper = true;
            return entry;
        }
    };
    let all = |key: &str| keys.get(key).cloned().unwrap_or_default();
    let first = |key: &str| keys.get(key).and_then(|v| v.first().cloned());
    let title = first("name").unwrap_or_else(|| file.trim_end_matches(".js").to_string());
    let platform = first("platform").map(|p| p.to_ascii_lowercase()).unwrap_or_else(|| "pc".into());
    entry.title = Some(title.clone());
    entry.platform = Some(platform.clone());
    if !PLATFORMS.contains(&platform.as_str()) {
        entry.error = Some(format!("@platform {platform} is not one of {}", PLATFORMS.join(", ")));
        return entry;
    }
    let mut steam = Vec::new();
    for value in all("steam") {
        match value.parse::<u64>() {
            Ok(id) => steam.push(id),
            Err(_) => {
                entry.error = Some(format!("@steam {value} is not a Steam app id"));
                return entry;
            }
        }
    }
    let ids: Vec<String> =
        all("id").iter().map(|id| id.to_uppercase().replace(|c: char| !c.is_ascii_alphanumeric(), "")).collect();
    entry.exes = all("exe").iter().map(|exe| exe.to_lowercase()).collect();
    entry.windows = all("window").iter().map(|w| index::normalise(w)).filter(|w| !w.is_empty()).collect();
    entry.matches = [
        all("exe").into_iter().map(|v| format!("exe: {v}")).collect::<Vec<_>>(),
        steam.iter().map(|v| format!("steam: {v}")).collect(),
        all("window").into_iter().map(|v| format!("window: {v}")).collect(),
        ids.iter().map(|v| format!("id: {v}")).collect(),
    ]
    .concat();
    if entry.matches.is_empty() {
        entry.error = Some("No @exe, @steam, @window or @id line, so it runs for no game".into());
        return entry;
    }
    entry.script = Some(Box::leak(Box::new(Script {
        file,
        title,
        platform,
        ids,
        steam,
        lang: first("lang"),
        version: first("version"),
        author: first("author"),
        generic: false,
        path: Some(path.to_path_buf()),
    })));
    entry
}

/// Every file of the folder, parsed once per change to it (a changed file leaks its old script,
/// a few strings per edit, so a session holding it keeps it).
pub fn scan(dir: &Path) -> Vec<Entry> {
    type Cache = HashMap<PathBuf, (Option<SystemTime>, u64, Entry)>;
    static CACHE: OnceLock<Mutex<Cache>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let Ok(read) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut files: Vec<PathBuf> = read
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file() && p.extension().is_some_and(|e| e.eq_ignore_ascii_case("js")))
        .collect();
    files.sort();
    let mut map = cache.lock().unwrap_or_else(|e| e.into_inner());
    map.retain(|path, _| files.contains(path));
    files
        .into_iter()
        .map(|path| {
            let meta = std::fs::metadata(&path).ok();
            let (modified, size) = (meta.as_ref().and_then(|m| m.modified().ok()), meta.map_or(0, |m| m.len()));
            if let Some((m, s, entry)) = map.get(&path) {
                if *m == modified && *s == size {
                    return entry.clone();
                }
            }
            let entry = match std::fs::read(&path) {
                Ok(bytes) => parse(&path, &String::from_utf8_lossy(&bytes)),
                Err(e) => Entry {
                    file: path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
                    script: None,
                    title: None,
                    platform: None,
                    matches: Vec::new(),
                    error: Some(format!("Could not read it: {e}")),
                    helper: false,
                    exes: Vec::new(),
                    windows: Vec::new(),
                },
            };
            map.insert(path, (modified, size, entry.clone()));
            entry
        })
        .collect()
}

/// Whether `entry` is the script for `game`.
fn matches(entry: &Entry, script: &Script, game: &Game) -> bool {
    let exe = game.exe.to_string_lossy().replace('\\', "/");
    let exe_name = exe.rsplit('/').next().unwrap_or_default().to_lowercase();
    if entry.exes.contains(&exe_name) {
        return true;
    }
    let window = index::normalise(game.window_title.unwrap_or_default());
    match index::emulator_platform(game.exe) {
        Some(platform) => {
            if script.platform != platform {
                return false;
            }
            let ids = index::ids_in(game.window_title.unwrap_or_default());
            script.ids.iter().any(|id| ids.contains(id))
                || entry.windows.iter().any(|w| w.chars().count() >= 4 && window.contains(w.as_str()))
        }
        None => {
            script.platform == "pc"
                && (game.steam.is_some_and(|id| script.steam.contains(&id)) || entry.windows.contains(&window))
        }
    }
}

/// The reader's script for `game` in `dir`, if one matches.
pub fn find(dir: &Path, game: &Game) -> Option<&'static Script> {
    let entries = scan(dir);
    let found: Vec<&'static Script> = entries.iter().filter_map(|e| e.script.filter(|s| matches(e, s, game))).collect();
    index::best_for_language(found, game.language)
}

/// Makes the folder if it is not there, with the example in it the first time.
pub fn ensure(dir: &Path) -> Result<(), String> {
    if dir.is_dir() {
        return Ok(());
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("Could not make {}: {e}", dir.display()))?;
    let _ = std::fs::write(dir.join(EXAMPLE_FILE), EXAMPLE);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn game<'a>(exe: &'a Path, title: &'a str, steam: Option<u64>) -> Game<'a> {
        Game { exe, window_title: Some(title), steam, language: "ja" }
    }

    #[test]
    fn a_header_says_what_a_script_matches() {
        let source = "// ==UserScript==\n// @name  My Game\n// @exe   MyGame.exe\n// @exe   MyGame_x86.exe\n// @steam 42\n// @window マイゲーム\n// ==/UserScript==\nconsole.log(1)";
        let entry = parse(Path::new("/s/mine.js"), source);
        assert!(entry.error.is_none(), "{:?}", entry.error);
        let script = entry.script.unwrap();
        assert_eq!(script.title, "My Game");
        assert_eq!(script.platform, "pc");
        assert_eq!(script.steam, vec![42]);
        assert_eq!(script.path.as_deref(), Some(Path::new("/s/mine.js")));
        assert_eq!(entry.matches, ["exe: MyGame.exe", "exe: MyGame_x86.exe", "steam: 42", "window: マイゲーム"]);
    }

    #[test]
    fn scripts_without_a_match_and_helpers_never_run() {
        let none = parse(Path::new("x.js"), "// ==UserScript==\n// @name X\n// ==/UserScript==\n");
        assert!(none.script.is_none());
        assert!(none.error.unwrap().contains("@exe"));
        let bad = parse(Path::new("x.js"), "// ==UserScript==\n// @steam abc\n// ==/UserScript==\n");
        assert!(bad.error.unwrap().contains("Steam app id"));
        let platform = parse(Path::new("x.js"), "// ==UserScript==\n// @platform gba\n// @id X\n// ==/UserScript==\n");
        assert!(platform.error.unwrap().contains("gba"));
        assert!(parse(Path::new("util.js"), "module.exports = {}").helper);
        assert!(parse(Path::new("libMine.js"), "// ==UserScript==\n// @exe a.exe\n// ==/UserScript==\n").helper);
    }

    #[test]
    fn the_example_runs_for_no_game_until_it_is_renamed_and_edited() {
        // Its header parses, with the placeholder exe only.
        let entry = parse(Path::new("example.js"), EXAMPLE);
        assert_eq!(entry.matches, ["exe: YourGame.exe"]);
        assert!(EXAMPLE_FILE.ends_with(".example"));
    }

    #[test]
    fn games_are_matched_by_exe_steam_window_or_emulator_id() {
        let dir = std::env::temp_dir().join(format!("kimochi-custom-scripts-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        ensure(&dir).unwrap();
        assert!(dir.join(EXAMPLE_FILE).is_file(), "the example is written with the folder");
        std::fs::write(dir.join("a.js"), "// ==UserScript==\n// @exe Pumpkin Panic.exe\n// ==/UserScript==\n").unwrap();
        std::fs::write(dir.join("b.js"), "// ==UserScript==\n// @steam 2983250\n// ==/UserScript==\n").unwrap();
        std::fs::write(dir.join("c.js"), "// ==UserScript==\n// @window ＣＬＡＮＮＡＤ\n// ==/UserScript==\n").unwrap();
        std::fs::write(
            dir.join("d.js"),
            "// ==UserScript==\n// @platform switch\n// @id 0100a3a00cc7e000\n// ==/UserScript==\n",
        )
        .unwrap();
        std::fs::write(dir.join("libHelper.js"), "module.exports = 1").unwrap();
        let entries = scan(&dir);
        assert_eq!(entries.len(), 5, "only .js files: the example is not one");
        let exe = PathBuf::from(r"C:\Games\Pumpkin Panic\pumpkin panic.EXE");
        assert_eq!(find(&dir, &game(&exe, "whatever", None)).unwrap().file, "a.js");
        let air = PathBuf::from("D:/Steam/steamapps/common/AIR/SiglusEngine.exe");
        assert_eq!(find(&dir, &game(&air, "AIR", Some(2983250))).unwrap().file, "b.js");
        let clannad = PathBuf::from("C:/Games/CLANNAD/RealLive.exe");
        assert_eq!(find(&dir, &game(&clannad, "CLANNAD", None)).unwrap().file, "c.js");
        assert!(find(&dir, &game(&clannad, "CLANNAD Side Stories", None)).is_none(), "a PC title matches exactly");
        let eden = PathBuf::from("C:/Eden/eden.exe");
        assert_eq!(find(&dir, &game(&eden, "Eden | 0100A3A00CC7E000 | CLANNAD", None)).unwrap().file, "d.js");
        // An edit is seen at the next look.
        std::fs::write(dir.join("a.js"), "// ==UserScript==\n// @exe Other.exe\n// ==/UserScript==\n// longer now")
            .unwrap();
        assert!(find(&dir, &game(&exe, "whatever", None)).is_none());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
