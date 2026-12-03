//! Apple's on-device translation for Log lines (Settings → Translation & AI → "On this Mac"):
//! the Translation framework through `swift/apple_translate.swift`, which build.rs compiles in.
//! Offline once the language is downloaded in System Settings. From the language being read to
//! English. macOS 26 or later; elsewhere the commands answer that it is unavailable.

/// The pair's state on this computer: `installed` (translates now), `supported` (download it in
/// System Settings first), `unsupported`, or `unavailable` (not macOS 26 or later).
#[tauri::command]
pub async fn apple_translation_status(state: tauri::State<'_, crate::state::Shared>) -> Result<String, String> {
    let source = crate::language::current(&state.settings).code.clone();
    imp::status(&source).await
}

#[tauri::command]
pub async fn apple_translate(state: tauri::State<'_, crate::state::Shared>, text: String) -> Result<String, String> {
    if text.trim().is_empty() {
        return Err("nothing to translate".into());
    }
    let source = crate::language::current(&state.settings).code.clone();
    imp::translate(&text, &source).await
}

/// Opens System Settings at Language & Region, where translation languages are downloaded.
#[tauri::command]
pub fn apple_translation_open_settings() -> Result<(), String> {
    imp::open_settings()
}

const TARGET: &str = "en";

#[cfg(target_os = "macos")]
mod imp {
    use std::ffi::{c_char, c_void, CStr, CString};
    use tokio::sync::oneshot;

    type Done = extern "C" fn(*mut c_void, i32, *const c_char);

    extern "C" {
        fn kimochi_apple_translation_status(source: *const c_char, target: *const c_char, ctx: *mut c_void, done: Done);
        fn kimochi_apple_translate(
            text: *const c_char,
            source: *const c_char,
            target: *const c_char,
            ctx: *mut c_void,
            done: Done,
        );
    }

    // Shared with apple_translate.swift's `Code`.
    const OK: i32 = 0;
    const NOT_INSTALLED: i32 = 3;

    type Reply = oneshot::Sender<(i32, String)>;

    /// Swift calls this exactly once per request, from one of its threads.
    extern "C" fn done(ctx: *mut c_void, code: i32, text: *const c_char) {
        // SAFETY: `ctx` is the `Box<Reply>` leaked by `call`, handed back exactly once.
        let reply = unsafe { Box::from_raw(ctx as *mut Reply) };
        let text = if text.is_null() {
            String::new()
        } else {
            // SAFETY: Swift passes a NUL-terminated UTF-8 string valid for this call.
            unsafe { CStr::from_ptr(text) }.to_string_lossy().into_owned()
        };
        let _ = reply.send((code, text));
    }

    fn c(value: &str) -> Result<CString, String> {
        CString::new(value).map_err(|_| "text holds a NUL character".to_string())
    }

    async fn call(start: impl FnOnce(*mut c_void)) -> Result<(i32, String), String> {
        let (tx, rx) = oneshot::channel::<(i32, String)>();
        let ctx = Box::into_raw(Box::new(tx)) as *mut c_void;
        start(ctx);
        rx.await.map_err(|_| "Apple translation gave no answer".to_string())
    }

    pub async fn status(source: &str) -> Result<String, String> {
        let (source, target) = (c(source)?, c(super::TARGET)?);
        // SAFETY: the strings outlive the call (Swift copies them before returning); `done` takes `ctx`.
        let (_, status) =
            call(|ctx| unsafe { kimochi_apple_translation_status(source.as_ptr(), target.as_ptr(), ctx, done) })
                .await?;
        Ok(status)
    }

    pub async fn translate(text: &str, source: &str) -> Result<String, String> {
        let (text, source, target) = (c(text)?, c(source)?, c(super::TARGET)?);
        // SAFETY: as in `status`.
        let (code, answer) =
            call(|ctx| unsafe { kimochi_apple_translate(text.as_ptr(), source.as_ptr(), target.as_ptr(), ctx, done) })
                .await?;
        match code {
            OK => Ok(answer),
            NOT_INSTALLED => {
                Err("Download the language in System Settings → General → Language & Region → Translation Languages"
                    .into())
            }
            _ => Err(answer),
        }
    }

    pub fn open_settings() -> Result<(), String> {
        std::process::Command::new("open")
            .arg("x-apple.systempreferences:com.apple.Localization-Settings.extension")
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("could not open System Settings: {e}"))
    }
}

#[cfg(not(target_os = "macos"))]
mod imp {
    pub async fn status(_source: &str) -> Result<String, String> {
        Ok("unavailable".into())
    }

    pub async fn translate(_text: &str, _source: &str) -> Result<String, String> {
        Err("Translating on this computer is only available on macOS".into())
    }

    pub fn open_settings() -> Result<(), String> {
        Err("only available on macOS".into())
    }

    // Keeps TARGET used off macOS.
    const _: &str = super::TARGET;
}
