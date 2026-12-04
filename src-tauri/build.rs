fn main() {
    // `kimochi-ext` (main.rs `ext_ipc_plugin`): the extension windows' commands as a plugin, so
    // capabilities can grant them to Hachidori's loopback origin, which Tauri treats as remote and
    // never lets reach app commands. Its default permission allows them all; which window may
    // call which is checked in the plugin itself (loopback.rs `plugin_command_allowed`).
    tauri_build::try_build(
        tauri_build::Attributes::new().plugin(
            "kimochi-ext",
            tauri_build::InlinedPlugin::new()
                .commands(&[
                    "ext_relay",
                    "ext_relay_listen",
                    "ext_relay_bytes",
                    "ext_relay_ws_info",
                    "report",
                    "anki_connect_relay",
                    "ext_migration_begin",
                    "ext_migration_put",
                    "ext_migration_exported",
                    "ext_migration_manifest",
                    "ext_migration_get",
                    "ext_migration_done",
                    "ext_migration_failed",
                ])
                .default_permission(tauri_build::DefaultPermissionRule::AllowAllCommands),
        ),
    )
    .expect("tauri-build failed");
    // The upstream Swift bridge assumes XcodeDefault.xctoolchain. CLT puts
    // compatibility archives beside its own swiftc instead. Discover, don't
    // change xcode-select globally or depend on an unaccepted Xcode license.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        // Swift-backed crates link `@rpath/libswift_*.dylib`, which lives in the OS at
        // /usr/lib/swift. Without this rpath a bare `cargo run` / `tauri dev` binary fails
        // at launch with "Library not loaded: @rpath/libswift_Concurrency.dylib".
        println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
        if let Ok(out) = std::process::Command::new("xcrun").args(["--find", "swiftc"]).output() {
            if out.status.success() {
                let path = std::path::PathBuf::from(String::from_utf8_lossy(&out.stdout).trim());
                if let Some(usr) = path.parent().and_then(|p| p.parent()) {
                    let lib = usr.join("lib/swift/macosx");
                    if lib.is_dir() {
                        println!("cargo:rustc-link-search=native={}", lib.display());
                    }
                }
            }
        }
    }
    println!("cargo:rerun-if-env-changed=DEVELOPER_DIR");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        build_apple_translate();
    }
}

/// Apple's on-device translation (`swift/apple_translate.swift`, called by
/// `src/reader/apple_translate.rs`) as a static library. The Translation framework is weak-linked
/// and kept out of Swift's autolinking, so the app still launches on macOS 14, which has none.
fn build_apple_translate() {
    let source = "swift/apple_translate.swift";
    println!("cargo:rerun-if-changed={source}");
    let out = std::path::PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR"));
    let arch = match std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
        Ok("aarch64") => "arm64",
        Ok("x86_64") => "x86_64",
        other => panic!("apple_translate: unsupported macOS architecture {other:?}"),
    };
    let library = out.join("libkimochi_apple_translate.a");
    let status = std::process::Command::new("xcrun")
        .args(["swiftc", "-parse-as-library", "-emit-library", "-static", "-O", "-swift-version", "5"])
        .args(["-module-name", "KimochiAppleTranslate"])
        .args(["-target", &format!("{arch}-apple-macos14.0")])
        .args(["-Xfrontend", "-disable-autolink-framework", "-Xfrontend", "Translation"])
        .arg(source)
        .arg("-o")
        .arg(&library)
        .status()
        .expect("apple_translate: could not run swiftc (install Xcode or the Command Line Tools)");
    assert!(status.success(), "apple_translate: swiftc failed");
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-lib=static=kimochi_apple_translate");
    println!("cargo:rustc-link-arg=-Wl,-weak_framework,Translation");
}
