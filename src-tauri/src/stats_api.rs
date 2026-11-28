//! Stats reads and writes for the `kimochi stats` command (cli/server.rs), over the one store in
//! stats_store.rs: the open profile, the Log (which makes a new game's session), the reading rules
//! and the windows (told when an entry changes).
use crate::stats_store::{self as store, By, Entry, Query, Rules, SessionRef};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;

// ------------------------------------------------------------------------------ backend

type DirFn = dyn Fn() -> Result<PathBuf, String> + Send + Sync;
type EnsureFn = dyn Fn(&Path, &str) -> Result<SessionRef, String> + Send + Sync;
type RulesFn = dyn Fn() -> Rules + Send + Sync;
type ChangedFn = dyn Fn() + Send + Sync;

/// Where stats are read and written, for the command line and the API alike.
#[derive(Clone)]
pub struct Backend {
    /// The open profile's folder.
    pub dir: Arc<DirFn>,
    /// Makes a Log session by name (the Log owns them).
    pub ensure: Arc<EnsureFn>,
    /// The reading rules (Settings → Stats).
    pub rules: Arc<RulesFn>,
    /// Tells the windows the stats changed.
    pub changed: Arc<ChangedFn>,
}

impl Backend {
    /// The running app's: its profile, its Log, its settings, its windows.
    pub fn app(app: &tauri::AppHandle) -> Self {
        let for_ensure = app.clone();
        let for_rules = app.clone();
        let for_changed = app.clone();
        Backend {
            dir: Arc::new(|| crate::account::active_profile_dir().ok_or_else(|| "busy: no profile is open yet".into())),
            ensure: Arc::new(move |_dir, name| crate::cli::server::ensure_log_session(&for_ensure, name)),
            rules: Arc::new(move || {
                use tauri::Manager;
                let settings = for_rules.try_state::<crate::state::Shared>().map(|s| s.settings.all());
                store::rules_from(&settings.unwrap_or(Value::Null))
            }),
            changed: Arc::new(move || {
                use tauri::Emitter;
                let _ = for_changed.emit("reading-history:changed", json!({ "kind": "entry" }));
            }),
        }
    }

    fn write<T>(&self, run: impl FnOnce(&Path, store::Ensure) -> Result<T, String>) -> Result<T, String> {
        let dir = (self.dir)()?;
        let ensure = |name: &str| (self.ensure)(&dir, name);
        let result = run(&dir, &ensure)?;
        (self.changed)();
        Ok(result)
    }

    /// Make an entry from a request body (`id` optional).
    pub fn create(&self, body: &Value, client: &str) -> Result<Entry, String> {
        let id = store::body_id(body)?;
        let fields = store::parse_fields(body)?;
        self.write(|dir, ensure| store::create(dir, id, fields, client, ensure))
    }

    /// Make or replace entry `id`. Says whether it was new.
    pub fn put(&self, id: &str, body: &Value, client: &str) -> Result<(Entry, bool), String> {
        if store::body_id(body)?.is_some_and(|given| given != id) {
            return Err("invalid: the body's id is not the path's".into());
        }
        let fields = store::parse_fields(body)?;
        self.write(|dir, ensure| store::put(dir, id, fields, client, ensure))
    }

    pub fn update(&self, id: &str, body: &Value, client: &str) -> Result<Entry, String> {
        if store::body_id(body)?.is_some_and(|given| given != id) {
            return Err("invalid: an entry's id cannot change".into());
        }
        let fields = store::parse_fields(body)?;
        self.write(|dir, ensure| store::update(dir, id, fields, client, ensure))
    }

    pub fn delete(&self, id: &str) -> Result<Entry, String> {
        self.write(|dir, _| store::delete(dir, id))
    }

    pub fn entry(&self, id: &str) -> Result<Entry, String> {
        store::check_id(id)?;
        store::find(&(self.dir)()?, id).ok_or_else(|| format!("gone: no entry {id:?}"))
    }

    pub fn entries(&self, query: Query) -> Result<Vec<Entry>, String> {
        let query = query.checked()?;
        store::list(&(self.dir)()?, &query, (self.rules)().2)
    }

    pub fn totals(&self, query: Query, by: By) -> Result<Value, String> {
        let query = query.checked()?;
        store::totals(&(self.dir)()?, (self.rules)(), store::local_tz_at(store::now_ms()), &query, by)
    }

    pub fn sessions(&self) -> Result<Value, String> {
        Ok(store::sessions(&(self.dir)()?, (self.rules)(), store::local_tz_at(store::now_ms())))
    }
}
