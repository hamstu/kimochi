//! Stats entries, and the one way stats are read and written from outside the app's windows.
//!
//! An entry is reading told rather than read line by line: "45 minutes, 9,000 characters of this
//! game, starting at 20:10", from the `kimochi stats` command or another app through the local
//! stats API (stats_api.rs). Both go through this module, so they check and store the same way
//! and can never drift apart; the Stats tab (`reading_history_stats`) counts entries through it too.
//!
//! Entries live in the reading history (reading_history.rs) as `entry` events: appended, never
//! rewritten, synced with the rest of the history, and ignored by app versions from before them
//! (their `tidy` drops an op it does not know). Changing an entry appends its new state under the
//! same uid; deleting appends a `delete`. Uids are `entry:<id>`, apart from every line's.
//!
//! Every entry belongs to a Log session (a game or book): one named in a write that does not exist
//! yet is made by the Log, without switching to it (the caller's `ensure`).
use crate::reading_history::{self as history, Bucket, Event};
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::Mutex;

const UID_PREFIX: &str = "entry:";
pub const MAX_CHARS: u64 = 1_000_000;
pub const MAX_LINES: u64 = 100_000;
pub const MAX_DURATION_SEC: u64 = 24 * 3600;
pub const MAX_NAME: usize = 200;
pub const MAX_NOTE: usize = 500;
pub const MAX_ID: usize = 64;
pub const MAX_CLIENT: usize = 64;
pub const MAX_LIMIT: usize = 10_000;
/// 2000-01-01: nothing earlier is a reading session anyone is telling us about.
const EARLIEST_MS: u64 = 946_684_800_000;
/// How far ahead of this computer's clock a start may be (another device's clock, a time zone slip).
const FUTURE_SLACK_MS: u64 = 24 * 3_600_000;

/// Writes check, then append: one at a time, so two writes of one new id cannot both create it.
static WRITE: Mutex<()> = Mutex::new(());

/// An entry as it is read back.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub id: String,
    /// The Log session's id.
    pub session: String,
    /// Its name now.
    pub session_name: String,
    /// When the reading started, epoch ms.
    pub started_at: u64,
    /// The same, as local ISO 8601 with its offset.
    pub started: String,
    /// Minutes east of UTC where it was read.
    pub tz: i32,
    pub duration_ms: u64,
    pub chars: u64,
    pub lines: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client: Option<String>,
    pub created_at: u64,
    pub updated_at: u64,
}

/// A Log session: its id and name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionRef {
    pub id: String,
    pub name: String,
}

/// Makes the Log session called `name` if there is none (the Log owns its sessions).
pub type Ensure<'a> = &'a dyn Fn(&str) -> Result<SessionRef, String>;

// ------------------------------------------------------------------------------ validation

/// The fields of a write, checked. `None`: not given.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Fields {
    pub session: Option<String>,
    /// Epoch ms, and the offset it was written with, when it had one.
    pub started_at: Option<(u64, Option<i32>)>,
    pub duration_ms: Option<u64>,
    pub chars: Option<u64>,
    pub lines: Option<u64>,
    /// `Some(None)` clears it.
    pub note: Option<Option<String>>,
    pub tz: Option<i32>,
}

const FIELDS: &[&str] = &["id", "session", "startedAt", "durationSec", "chars", "lines", "note", "tz"];

fn invalid(message: impl std::fmt::Display) -> String {
    format!("invalid: {message}")
}

/// A count: a whole number from 0 to `max`.
fn count(body: &Map<String, Value>, key: &str, max: u64) -> Result<Option<u64>, String> {
    match body.get(key) {
        None => Ok(None),
        Some(Value::Number(n)) => match n.as_u64() {
            Some(v) if v <= max => Ok(Some(v)),
            _ => Err(invalid(format_args!("{key} must be a whole number from 0 to {max}"))),
        },
        Some(_) => Err(invalid(format_args!("{key} must be a number"))),
    }
}

/// Text from people: trimmed, one line, no control characters, at most `max` characters.
pub fn clean_text(value: &str, key: &str, max: usize) -> Result<String, String> {
    let text = value.trim();
    if text.chars().any(char::is_control) {
        return Err(invalid(format_args!("{key} may not contain control characters or line breaks")));
    }
    if text.chars().count() > max {
        return Err(invalid(format_args!("{key} is longer than {max} characters")));
    }
    Ok(text.to_string())
}

/// An entry id from outside: letters, digits and `. _ : -`, starting with a letter or digit.
pub fn check_id(id: &str) -> Result<(), String> {
    let ok = !id.is_empty()
        && id.len() <= MAX_ID
        && id.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
        && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '-'));
    if ok {
        Ok(())
    } else {
        Err(invalid(format_args!(
            "an id is 1 to {MAX_ID} letters, digits, '.', '_', ':' or '-', starting with a letter or digit"
        )))
    }
}

/// A client's name, as it is kept with its entries.
pub fn check_client(client: &str) -> Result<String, String> {
    let name = clean_text(client, "the client name", MAX_CLIENT)?;
    Ok(if name.is_empty() { "api".into() } else { name })
}

/// A time zone, minutes east of UTC.
fn check_tz(tz: i64) -> Result<i32, String> {
    if (-720..=840).contains(&tz) {
        Ok(tz as i32)
    } else {
        Err(invalid("tz is minutes east of UTC, from -720 to 840"))
    }
}

/// `startedAt`: epoch milliseconds, or RFC 3339 / ISO 8601 with an offset.
pub fn parse_time(value: &Value) -> Result<(u64, Option<i32>), String> {
    let (ms, offset) = match value {
        Value::Number(n) => (n.as_u64().ok_or_else(|| invalid("startedAt must be epoch milliseconds"))?, None),
        Value::String(s) => {
            let time = chrono::DateTime::parse_from_rfc3339(s.trim()).map_err(|_| {
                invalid("startedAt must be epoch milliseconds or a date and time like 2026-11-28T20:10:00+09:00")
            })?;
            let ms = u64::try_from(time.timestamp_millis()).map_err(|_| invalid("startedAt is before 1970"))?;
            (ms, Some(time.offset().local_minus_utc() / 60))
        }
        _ => return Err(invalid("startedAt must be a number or a string")),
    };
    if ms < EARLIEST_MS {
        return Err(invalid("startedAt is before the year 2000 (epoch seconds instead of milliseconds?)"));
    }
    if ms > now_ms() + FUTURE_SLACK_MS {
        return Err(invalid("startedAt is in the future"));
    }
    Ok((ms, offset))
}

/// A write's body, checked. Unknown fields are refused, so a misspelt one is not lost quietly.
pub fn parse_fields(body: &Value) -> Result<Fields, String> {
    let body = body.as_object().ok_or_else(|| invalid("the body must be a JSON object"))?;
    if let Some(unknown) = body.keys().find(|k| !FIELDS.contains(&k.as_str())) {
        return Err(invalid(format_args!("unknown field {unknown:?}; the fields are {}", FIELDS.join(", "))));
    }
    let session = match body.get("session") {
        None => None,
        Some(Value::String(s)) => {
            let name = clean_text(s, "session", MAX_NAME)?;
            if name.is_empty() {
                return Err(invalid("session may not be empty"));
            }
            Some(name)
        }
        Some(_) => return Err(invalid("session must be a string (the session's name or id)")),
    };
    let started_at = body.get("startedAt").map(parse_time).transpose()?;
    let duration_ms = match body.get("durationSec") {
        None => None,
        Some(Value::Number(n)) => {
            let sec = n.as_f64().filter(|s| s.is_finite() && *s >= 0.0 && *s <= MAX_DURATION_SEC as f64);
            Some(
                (sec.ok_or_else(|| {
                    invalid(format_args!("durationSec must be from 0 to {MAX_DURATION_SEC} (24 hours)"))
                })? * 1000.0)
                    .round() as u64,
            )
        }
        Some(_) => return Err(invalid("durationSec must be a number of seconds")),
    };
    let note = match body.get("note") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::String(s)) => {
            let note = clean_text(s, "note", MAX_NOTE)?;
            Some((!note.is_empty()).then_some(note))
        }
        Some(_) => return Err(invalid("note must be a string or null")),
    };
    let tz = match body.get("tz") {
        None => None,
        Some(Value::Number(n)) => Some(check_tz(n.as_i64().ok_or_else(|| invalid("tz must be a whole number"))?)?),
        Some(_) => return Err(invalid("tz must be a number")),
    };
    Ok(Fields {
        session,
        started_at,
        duration_ms,
        chars: count(body, "chars", MAX_CHARS)?,
        lines: count(body, "lines", MAX_LINES)?,
        note,
        tz,
    })
}

/// The id a body names, if it names one.
pub fn body_id(body: &Value) -> Result<Option<String>, String> {
    match body.get("id") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(id)) => {
            check_id(id)?;
            Ok(Some(id.clone()))
        }
        Some(_) => Err(invalid("id must be a string")),
    }
}

// ------------------------------------------------------------------------------ time

pub fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

/// This computer's zone at `ms`, minutes east of UTC.
pub fn local_tz_at(ms: u64) -> i32 {
    use chrono::{Local, Offset, TimeZone};
    Local.timestamp_millis_opt(ms as i64).single().map_or(0, |t| t.offset().fix().local_minus_utc() / 60)
}

/// A reading day (`YYYY-MM-DD`), checked.
pub fn check_day(day: &str, key: &str) -> Result<String, String> {
    chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d")
        .map(|d| d.format("%Y-%m-%d").to_string())
        .map_err(|_| invalid(format_args!("{key} must be a date like 2026-11-28")))
}

// ------------------------------------------------------------------------------ sessions

/// The Log's sessions, `(id, name)`, in its order.
pub fn log_sessions(dir: &Path) -> Vec<SessionRef> {
    let manifest = crate::profile::read_json(&dir.join("sessions.json")).unwrap_or(Value::Null);
    manifest["sessions"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|s| {
            Some(SessionRef { id: s["id"].as_str()?.to_string(), name: s["name"].as_str()?.trim().to_string() })
        })
        .collect()
}

/// The Log session `query` names: by id, else by name (any case).
pub fn find_session(dir: &Path, query: &str) -> Option<SessionRef> {
    let sessions = log_sessions(dir);
    let query = query.trim();
    let wanted = query.to_lowercase();
    sessions
        .iter()
        .find(|s| s.id == query)
        .or_else(|| sessions.iter().find(|s| s.name.to_lowercase() == wanted))
        .cloned()
}

// ------------------------------------------------------------------------------ reading

fn fold(events: &[Event], names: &HashMap<String, String>) -> Vec<Entry> {
    let mut order: Vec<String> = Vec::new();
    let mut entries: HashMap<String, Entry> = HashMap::new();
    for event in events {
        let Some(id) = event.uid.strip_prefix(UID_PREFIX) else { continue };
        match event.op.as_str() {
            "delete" => {
                entries.remove(id);
            }
            "entry" => {
                let (Some(ts), Some(chars), Some(duration_ms)) = (event.ts, event.chars, event.duration_ms) else {
                    continue;
                };
                let tz = event.tz.unwrap_or(0);
                let created_at = entries.get(id).map_or(event.at, |e| e.created_at);
                if !entries.contains_key(id) {
                    order.push(id.to_string());
                }
                let session = event.session.clone().unwrap_or_default();
                let session_name = names
                    .get(&session)
                    .cloned()
                    .or_else(|| event.session_name.clone())
                    .filter(|n| !n.is_empty())
                    .unwrap_or_else(|| "Untitled".into());
                entries.insert(
                    id.to_string(),
                    Entry {
                        id: id.to_string(),
                        session,
                        session_name,
                        started_at: ts,
                        started: history::iso_local(ts, tz),
                        tz,
                        duration_ms,
                        chars,
                        lines: event.lines.unwrap_or(0),
                        note: event.note.clone(),
                        client: event.client.clone(),
                        created_at,
                        updated_at: event.at,
                    },
                );
            }
            _ => {}
        }
    }
    let mut out: Vec<Entry> = order.into_iter().filter_map(|id| entries.remove(&id)).collect();
    out.sort_by(|a, b| a.started_at.cmp(&b.started_at).then_with(|| a.id.cmp(&b.id)));
    out
}

fn names(dir: &Path) -> HashMap<String, String> {
    log_sessions(dir).into_iter().filter(|s| !s.name.is_empty()).map(|s| (s.id, s.name)).collect()
}

/// Every entry in profile folder `dir`, by when it started.
pub fn entries(dir: &Path) -> Vec<Entry> {
    fold(&history::events(dir), &names(dir))
}

pub fn find(dir: &Path, id: &str) -> Option<Entry> {
    entries(dir).into_iter().find(|e| e.id == id)
}

/// What to read: a session (id or name), reading days `from` to `to` (both included), at most
/// `limit` rows (the newest).
#[derive(Debug, Clone, Default)]
pub struct Query {
    pub session: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub limit: Option<usize>,
}

impl Query {
    /// Checked: dates are dates, `from` is not after `to`, the limit is sensible.
    pub fn checked(self) -> Result<Self, String> {
        let from = self.from.as_deref().map(|d| check_day(d, "from")).transpose()?;
        let to = self.to.as_deref().map(|d| check_day(d, "to")).transpose()?;
        if let (Some(from), Some(to)) = (&from, &to) {
            if from > to {
                return Err(invalid("from is after to"));
            }
        }
        if let Some(limit) = self.limit {
            if limit == 0 || limit > MAX_LIMIT {
                return Err(invalid(format_args!("limit must be from 1 to {MAX_LIMIT}")));
            }
        }
        let session = self.session.as_deref().map(|s| clean_text(s, "session", MAX_NAME)).transpose()?;
        Ok(Query { session: session.filter(|s| !s.is_empty()), from, to, limit: self.limit })
    }

    fn in_range(&self, day: &str) -> bool {
        self.from.as_deref().is_none_or(|from| day >= from) && self.to.as_deref().is_none_or(|to| day <= to)
    }
}

/// The session id `query` means among the Log's sessions and the history's: by id, else by name.
fn session_id(dir: &Path, query: &str, known: &[(String, String)]) -> Result<String, String> {
    if let Some(found) = find_session(dir, query) {
        return Ok(found.id);
    }
    let wanted = query.to_lowercase();
    known
        .iter()
        .find(|(id, name)| id == query || name.to_lowercase() == wanted)
        .map(|(id, _)| id.clone())
        .ok_or_else(|| format!("gone: no session called {query:?}"))
}

/// The entries `query` asks for, oldest first (the newest `limit` of them).
pub fn list(dir: &Path, query: &Query, day_start: i64) -> Result<Vec<Entry>, String> {
    let all = entries(dir);
    let session = match &query.session {
        Some(q) => {
            let known: Vec<(String, String)> =
                all.iter().map(|e| (e.session.clone(), e.session_name.clone())).collect();
            Some(session_id(dir, q, &known)?)
        }
        None => None,
    };
    let mut out: Vec<Entry> = all
        .into_iter()
        .filter(|e| session.as_ref().is_none_or(|s| &e.session == s))
        .filter(|e| query.in_range(&history::reading_day(e.started_at, e.tz, day_start)))
        .collect();
    if let Some(limit) = query.limit {
        out.drain(..out.len().saturating_sub(limit));
    }
    Ok(out)
}

/// The reading rules (Settings → Stats): the most one line may count, ms; whether skipped lines
/// count nothing; the hour a reading day starts.
pub type Rules = (u64, bool, i64);

/// The rules as `settings` (the whole settings document) has them.
pub fn rules_from(settings: &Value) -> Rules {
    let reader = &settings["superTexthooker"];
    history::stats_rules(
        reader["afkThresholdSec"].as_u64(),
        reader["skipFastLines"].as_bool(),
        reader["dayStartHour"].as_u64().map(|h| h.min(23) as u8),
    )
}

/// Entries as the Stats tab's buckets: each in the reading day and local hour it started.
fn entry_buckets(entries: &[Entry], day_start: i64) -> Vec<Bucket> {
    entries
        .iter()
        .map(|e| Bucket {
            day: history::reading_day(e.started_at, e.tz, day_start),
            session: e.session.clone(),
            hour: (((e.started_at as i64 + i64::from(e.tz) * 60_000).rem_euclid(86_400_000)) / 3_600_000) as u8,
            chars: e.chars,
            ms: e.duration_ms,
            lines: e.lines.min(u64::from(u32::MAX)) as u32,
            last: e.started_at + e.duration_ms,
        })
        .collect()
}

/// The lines read (credited by the rules) and the entries, summed by reading day, session and
/// local hour, with every session's name: what `reading_history_stats` gives the Stats tab.
/// `local_tz`: this computer's zone, for lines from before the history kept zones.
pub fn all_buckets(dir: &Path, rules: Rules, local_tz: i32) -> (Vec<Bucket>, Vec<(String, String)>) {
    let (ceiling_ms, skip_fast, day_start) = rules;
    let lines = history::credited_lines(dir, ceiling_ms, skip_fast);
    let (line_buckets, line_names) = history::buckets(&lines, day_start, local_tz);
    let entries = entries(dir);
    if entries.is_empty() {
        return (line_buckets, line_names);
    }
    let mut names: BTreeMap<String, String> = line_names.into_iter().collect();
    for entry in &entries {
        names.insert(entry.session.clone(), entry.session_name.clone());
    }
    let mut sums: BTreeMap<(String, String, u8), Bucket> = BTreeMap::new();
    for bucket in line_buckets.into_iter().chain(entry_buckets(&entries, day_start)) {
        match sums.entry((bucket.day.clone(), bucket.session.clone(), bucket.hour)) {
            std::collections::btree_map::Entry::Occupied(mut sum) => {
                let sum = sum.get_mut();
                sum.chars += bucket.chars;
                sum.ms += bucket.ms;
                sum.lines += bucket.lines;
                sum.last = sum.last.max(bucket.last);
            }
            std::collections::btree_map::Entry::Vacant(slot) => {
                slot.insert(bucket);
            }
        }
    }
    (sums.into_values().collect(), names.into_iter().collect())
}

/// How totals are grouped.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum By {
    Day,
    Session,
    /// Each session on each day: a day's reading game by game.
    DaySession,
}

impl By {
    pub fn parse(by: &str) -> Result<Self, String> {
        Ok(match by {
            "day" | "days" => By::Day,
            "session" | "sessions" | "game" | "games" => By::Session,
            "day-session" | "day,session" => By::DaySession,
            other => return Err(invalid(format_args!("by is day, session or day-session, not {other:?}"))),
        })
    }

    fn name(self) -> &'static str {
        match self {
            By::Day => "day",
            By::Session => "session",
            By::DaySession => "day-session",
        }
    }
}

#[derive(Default)]
struct Sum {
    chars: u64,
    ms: u64,
    lines: u64,
    last: u64,
}

impl Sum {
    fn add(&mut self, b: &Bucket) {
        self.chars += b.chars;
        self.ms += b.ms;
        self.lines += u64::from(b.lines);
        self.last = self.last.max(b.last);
    }

    fn json(&self) -> Map<String, Value> {
        let mut map = Map::new();
        map.insert("chars".into(), json!(self.chars));
        map.insert("ms".into(), json!(self.ms));
        map.insert("lines".into(), json!(self.lines));
        map
    }
}

/// Reading (lines and entries) summed `by` day, session or both, within `query`:
/// `{by, from, to, total: {chars, ms, lines}, rows: [...]}`. A day's rows say `day`, a session's
/// `session`, `name` and `lastRead`; rows come oldest day first, sessions most read first.
pub fn totals(dir: &Path, rules: Rules, local_tz: i32, query: &Query, by: By) -> Result<Value, String> {
    let (buckets, names) = all_buckets(dir, rules, local_tz);
    let session = query.session.as_deref().map(|q| session_id(dir, q, &names)).transpose()?;
    let names: HashMap<String, String> = names.into_iter().collect();
    let mut total = Sum::default();
    let mut rows: BTreeMap<(String, String), Sum> = BTreeMap::new();
    for bucket in &buckets {
        if session.as_ref().is_some_and(|s| &bucket.session != s) || !query.in_range(&bucket.day) {
            continue;
        }
        total.add(bucket);
        let key = match by {
            By::Day => (bucket.day.clone(), String::new()),
            By::Session => (String::new(), bucket.session.clone()),
            By::DaySession => (bucket.day.clone(), bucket.session.clone()),
        };
        rows.entry(key).or_default().add(bucket);
    }
    let mut rows: Vec<((String, String), Sum)> = rows.into_iter().collect();
    match by {
        By::Session => rows.sort_by(|a, b| b.1.chars.cmp(&a.1.chars).then_with(|| a.0.cmp(&b.0))),
        By::DaySession => rows.sort_by(|a, b| a.0 .0.cmp(&b.0 .0).then(b.1.chars.cmp(&a.1.chars))),
        By::Day => {}
    }
    if let Some(limit) = query.limit {
        match by {
            // The newest days.
            By::Day | By::DaySession => {
                rows.drain(..rows.len().saturating_sub(limit));
            }
            By::Session => rows.truncate(limit),
        }
    }
    let rows: Vec<Value> = rows
        .into_iter()
        .map(|((day, session), sum)| {
            let mut row = Map::new();
            if !day.is_empty() {
                row.insert("day".into(), json!(day));
            }
            if !session.is_empty() {
                row.insert("name".into(), json!(names.get(&session).cloned().unwrap_or_else(|| "Untitled".into())));
                row.insert("session".into(), json!(session));
            }
            row.extend(sum.json());
            if by == By::Session {
                row.insert("lastRead".into(), json!(sum.last));
            }
            Value::Object(row)
        })
        .collect();
    Ok(json!({
        "by": by.name(),
        "from": query.from,
        "to": query.to,
        "session": session,
        "total": Value::Object(total.json()),
        "rows": rows,
    }))
}

/// Every session, the Log's (in its order) then those only the history remembers (deleted from
/// the Log, or from another computer), each with its reading all time: `[{id, name, inLog,
/// chars, ms, lines, lastRead}]`. `lastRead` is null for a session with nothing read.
pub fn sessions(dir: &Path, rules: Rules, local_tz: i32) -> Value {
    let (buckets, names) = all_buckets(dir, rules, local_tz);
    let mut sums: HashMap<&str, Sum> = HashMap::new();
    for bucket in &buckets {
        sums.entry(bucket.session.as_str()).or_default().add(bucket);
    }
    let log = log_sessions(dir);
    let row = |id: &str, name: &str, in_log: bool| {
        let mut row = Map::new();
        row.insert("id".into(), json!(id));
        row.insert("name".into(), json!(if name.is_empty() { "Untitled" } else { name }));
        row.insert("inLog".into(), json!(in_log));
        let sum = sums.get(id);
        row.extend(sum.map_or_else(|| Sum::default().json(), Sum::json));
        row.insert("lastRead".into(), sum.map_or(Value::Null, |s| json!(s.last)));
        Value::Object(row)
    };
    let mut out: Vec<Value> = log.iter().map(|s| row(&s.id, &s.name, true)).collect();
    for (id, name) in &names {
        if !id.is_empty() && !log.iter().any(|s| &s.id == id) {
            out.push(row(id, name, false));
        }
    }
    Value::Array(out)
}

// ------------------------------------------------------------------------------ writing

fn new_id() -> Result<String, String> {
    let mut bytes = [0u8; 8];
    getrandom::getrandom(&mut bytes).map_err(|e| format!("native: no randomness: {e}"))?;
    Ok(format!("e-{}", bytes.iter().map(|b| format!("{b:02x}")).collect::<String>()))
}

/// The session a write names: one the Log has (by id or name), or a new one made by `ensure`.
fn resolve(dir: &Path, query: &str, ensure: Ensure) -> Result<SessionRef, String> {
    match find_session(dir, query) {
        Some(found) => Ok(found),
        None => ensure(query),
    }
}

fn store(dir: &Path, id: &str, e: &Entry) -> Result<(), String> {
    let event = Event {
        op: "entry".into(),
        uid: format!("{UID_PREFIX}{id}"),
        at: now_ms(),
        ts: Some(e.started_at),
        tz: Some(e.tz),
        session: Some(e.session.clone()),
        session_name: Some(e.session_name.clone()),
        chars: Some(e.chars),
        duration_ms: Some(e.duration_ms),
        lines: Some(e.lines),
        note: e.note.clone(),
        client: e.client.clone(),
        via: Some("entry".into()),
        ..Default::default()
    };
    match history::append(dir, vec![event])? {
        1 => Ok(()),
        _ => Err("native: the entry was not stored".into()),
    }
}

/// `fields` laid over `base` (or over nothing, for a new entry), checked as a whole.
fn merged(
    dir: &Path,
    id: &str,
    base: Option<&Entry>,
    fields: Fields,
    client: &str,
    ensure: Ensure,
) -> Result<Entry, String> {
    let session = match (&fields.session, base) {
        (Some(query), _) => resolve(dir, query, ensure)?,
        (None, Some(base)) => SessionRef { id: base.session.clone(), name: base.session_name.clone() },
        (None, None) => return Err(invalid("session is required (the game or book: a session's name or id)")),
    };
    let duration_ms = fields.duration_ms.or(base.map(|b| b.duration_ms)).unwrap_or(0);
    let chars = fields.chars.or(base.map(|b| b.chars)).unwrap_or(0);
    if chars == 0 && duration_ms == 0 {
        return Err(invalid("an entry needs chars or durationSec (or both)"));
    }
    let now = now_ms();
    let (started_at, offset) = match fields.started_at {
        Some(given) => given,
        // A new entry without a start is reading that has just ended.
        None => base.map_or((now.saturating_sub(duration_ms).max(EARLIEST_MS), None), |b| (b.started_at, Some(b.tz))),
    };
    let tz = fields.tz.or(offset).unwrap_or_else(|| local_tz_at(started_at));
    let lines = fields.lines.or(base.map(|b| b.lines)).unwrap_or(0);
    let note = match fields.note {
        Some(note) => note,
        None => base.and_then(|b| b.note.clone()),
    };
    Ok(Entry {
        id: id.to_string(),
        session: session.id,
        session_name: session.name,
        started_at,
        started: history::iso_local(started_at, tz),
        tz,
        duration_ms,
        chars,
        lines,
        note,
        client: Some(client.to_string()),
        created_at: base.map_or(now, |b| b.created_at),
        updated_at: now,
    })
}

/// Make an entry (`id` given, or a new one). `conflict:` when that id is taken.
pub fn create(dir: &Path, id: Option<String>, fields: Fields, client: &str, ensure: Ensure) -> Result<Entry, String> {
    let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let id = match id {
        Some(id) => {
            check_id(&id)?;
            if find(dir, &id).is_some() {
                return Err(format!("conflict: an entry with id {id:?} exists; change it with an update"));
            }
            id
        }
        None => new_id()?,
    };
    let entry = merged(dir, &id, None, fields, client, ensure)?;
    store(dir, &id, &entry)?;
    Ok(entry)
}

/// Make the entry `id`, or replace it whole (fields not given start empty). Says whether it was new.
pub fn put(dir: &Path, id: &str, fields: Fields, client: &str, ensure: Ensure) -> Result<(Entry, bool), String> {
    check_id(id)?;
    let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let existing = find(dir, id);
    let mut entry = merged(dir, id, None, fields, client, ensure)?;
    if let Some(existing) = &existing {
        entry.created_at = existing.created_at;
    }
    store(dir, id, &entry)?;
    Ok((entry, existing.is_none()))
}

/// Change the given fields of entry `id`. `gone:` when there is none.
pub fn update(dir: &Path, id: &str, fields: Fields, client: &str, ensure: Ensure) -> Result<Entry, String> {
    check_id(id)?;
    let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let base = find(dir, id).ok_or_else(|| format!("gone: no entry {id:?}"))?;
    let entry = merged(dir, id, Some(&base), fields, client, ensure)?;
    store(dir, id, &entry)?;
    Ok(entry)
}

/// Delete entry `id`. `gone:` when there is none.
pub fn delete(dir: &Path, id: &str) -> Result<Entry, String> {
    check_id(id)?;
    let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let entry = find(dir, id).ok_or_else(|| format!("gone: no entry {id:?}"))?;
    let event = Event { op: "delete".into(), uid: format!("{UID_PREFIX}{id}"), at: now_ms(), ..Default::default() };
    history::append(dir, vec![event])?;
    Ok(entry)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kimochi-stats-store-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // A Log with one session, and the history's backfill already done.
        crate::profile::write_json(
            &dir.join("sessions.json"),
            &json!({"activeId": "s1", "sessions": [{"id": "s1", "name": "Sakura"}]}),
        )
        .unwrap();
        dir
    }

    /// Stands in for the Log: makes `x-<name>` sessions and remembers them in sessions.json.
    fn ensure(dir: &Path) -> impl Fn(&str) -> Result<SessionRef, String> + '_ {
        move |name: &str| {
            let path = dir.join("sessions.json");
            let mut manifest = crate::profile::read_json(&path).unwrap();
            let id = format!("x-{}", name.to_lowercase());
            manifest["sessions"].as_array_mut().unwrap().push(json!({"id": id, "name": name}));
            crate::profile::write_json(&path, &manifest).unwrap();
            Ok(SessionRef { id, name: name.into() })
        }
    }

    fn fields(body: Value) -> Fields {
        parse_fields(&body).unwrap()
    }

    const START: u64 = 1_764_324_000_000; // 2025-11-28T10:00:00Z

    #[test]
    fn bodies_are_checked() {
        let bad = [
            (json!([]), "a JSON object"),
            (json!({"chars": -1}), "whole number"),
            (json!({"chars": 1.5}), "whole number"),
            (json!({"chars": 2_000_000}), "from 0 to 1000000"),
            (json!({"chars": "12"}), "must be a number"),
            (json!({"lines": 100_001}), "lines"),
            (json!({"durationSec": -5}), "durationSec"),
            (json!({"durationSec": 90_000}), "24 hours"),
            (json!({"startedAt": 1_700_000_000}), "before the year 2000"),
            (json!({"startedAt": now_ms() + 3 * 86_400_000}), "future"),
            (json!({"startedAt": "yesterday"}), "a date and time"),
            (json!({"startedAt": "2026-11-28T20:10:00"}), "a date and time"),
            (json!({"session": ""}), "may not be empty"),
            (json!({"session": "a\nb"}), "control characters"),
            (json!({"session": "x".repeat(201)}), "longer than 200"),
            (json!({"session": 5}), "must be a string"),
            (json!({"note": "n".repeat(501)}), "longer than 500"),
            (json!({"tz": 900}), "tz"),
            (json!({"char": 5}), "unknown field \"char\""),
        ];
        for (body, says) in bad {
            let error = parse_fields(&body).unwrap_err();
            assert!(error.starts_with("invalid: ") && error.contains(says), "{body}: {error}");
        }
        let ok = fields(json!({
            "session": "  Sakura  ", "startedAt": "2025-11-28T20:10:00+09:00", "durationSec": 1800.4,
            "chars": 9000, "lines": 120, "note": null, "tz": 540
        }));
        assert_eq!(ok.session.as_deref(), Some("Sakura"));
        assert_eq!(ok.started_at, Some((1_764_328_200_000, Some(540))));
        assert_eq!(ok.duration_ms, Some(1_800_400));
        assert_eq!(ok.note, Some(None));
    }

    #[test]
    fn ids_cannot_reach_outside_their_namespace() {
        for bad in ["", "../x", "a/b", "-x", "a b", "é", &"a".repeat(65)] {
            assert!(check_id(bad).is_err(), "{bad}");
        }
        for good in ["a", "bee-123", "app:2026.11.28_1"] {
            assert!(check_id(good).is_ok(), "{good}");
        }
    }

    #[test]
    fn entries_are_made_changed_and_deleted_through_the_history() {
        let dir = temp("crud");
        let ensure = ensure(&dir);
        let made = create(
            &dir,
            None,
            fields(json!({"session": "sakura", "startedAt": START, "durationSec": 1800, "chars": 9000, "tz": 540})),
            "cli",
            &ensure,
        )
        .unwrap();
        // Matched to the Log's session by name, any case.
        assert_eq!((made.session.as_str(), made.session_name.as_str()), ("s1", "Sakura"));
        assert!(made.id.starts_with("e-"));
        assert_eq!(made.started, "2025-11-28T19:00:00.000+09:00");

        let changed =
            update(&dir, &made.id, fields(json!({"chars": 9500, "note": "chapter 3"})), "bee", &ensure).unwrap();
        assert_eq!((changed.chars, changed.duration_ms, changed.started_at), (9500, 1_800_000, START));
        assert_eq!(changed.note.as_deref(), Some("chapter 3"));
        assert_eq!(changed.created_at, made.created_at);
        assert_eq!(entries(&dir), vec![changed.clone()]);

        // A new name makes a new Log session.
        let other =
            create(&dir, Some("bee-1".into()), fields(json!({"session": "Clannad", "chars": 100})), "bee", &ensure)
                .unwrap();
        assert_eq!(other.session, "x-clannad");
        let taken =
            create(&dir, Some("bee-1".into()), fields(json!({"session": "Clannad", "chars": 1})), "bee", &ensure);
        assert!(taken.unwrap_err().starts_with("conflict: "));

        delete(&dir, &made.id).unwrap();
        assert!(delete(&dir, &made.id).unwrap_err().starts_with("gone: "));
        assert!(update(&dir, &made.id, Fields::default(), "cli", &ensure).unwrap_err().starts_with("gone: "));
        assert_eq!(entries(&dir).iter().map(|e| e.id.as_str()).collect::<Vec<_>>(), vec!["bee-1"]);

        // Put makes, then replaces whole.
        let (_, created) =
            put(&dir, "bee-2", fields(json!({"session": "Sakura", "chars": 5, "note": "x"})), "bee", &ensure).unwrap();
        assert!(created);
        let (replaced, created) =
            put(&dir, "bee-2", fields(json!({"session": "Sakura", "durationSec": 60})), "bee", &ensure).unwrap();
        assert!(!created);
        assert_eq!((replaced.chars, replaced.note), (0, None));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_write_needs_a_session_and_something_read() {
        let dir = temp("needs");
        let ensure = ensure(&dir);
        let none = create(&dir, None, fields(json!({"chars": 5})), "cli", &ensure).unwrap_err();
        assert!(none.contains("session is required"), "{none}");
        let empty = create(&dir, None, fields(json!({"session": "Sakura"})), "cli", &ensure).unwrap_err();
        assert!(empty.contains("chars or durationSec"), "{empty}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn entries_count_in_the_stats_with_the_lines() {
        let dir = temp("buckets");
        let ensure = ensure(&dir);
        let line = Event {
            op: "add".into(),
            uid: "l1".into(),
            at: START,
            ts: Some(START),
            text: Some("わたしは".into()),
            session: Some("s1".into()),
            tz: Some(540),
            ..Default::default()
        };
        history::append(&dir, vec![line]).unwrap();
        // 10:30 UTC on the 28th, the same hour as the line in Tokyo.
        let entry = fields(
            json!({"session": "Sakura", "startedAt": START + 1_800_000, "durationSec": 600, "chars": 1000, "lines": 10, "tz": 540}),
        );
        create(&dir, None, entry, "cli", &ensure).unwrap();
        let other = fields(
            json!({"session": "Clannad", "startedAt": START + 86_400_000, "durationSec": 60, "chars": 50, "tz": 540}),
        );
        create(&dir, None, other, "cli", &ensure).unwrap();

        let rules = (300_000, true, 4);
        let (buckets, names) = all_buckets(&dir, rules, 0);
        assert_eq!(buckets.len(), 2);
        assert_eq!((buckets[0].day.as_str(), buckets[0].hour, buckets[0].chars), ("2025-11-28", 19, 1004));
        assert_eq!((buckets[0].lines, buckets[0].ms), (11, 600_000 + 4 * 3_000));
        assert_eq!(names, vec![("s1".into(), "Sakura".into()), ("x-clannad".into(), "Clannad".into())]);

        let by_day = totals(&dir, rules, 0, &Query::default(), By::Day).unwrap();
        assert_eq!(by_day["total"]["chars"], 1054);
        assert_eq!(by_day["rows"].as_array().unwrap().len(), 2);
        let games = totals(&dir, rules, 0, &Query::default(), By::Session).unwrap();
        assert_eq!(games["rows"][0]["name"], "Sakura");
        assert_eq!(games["rows"][1]["session"], "x-clannad");
        let one_day = Query { from: Some("2025-11-29".into()), to: Some("2025-11-29".into()), ..Default::default() };
        let split = totals(&dir, rules, 0, &one_day, By::DaySession).unwrap();
        assert_eq!(
            split["rows"],
            json!([{"day": "2025-11-29", "session": "x-clannad", "name": "Clannad", "chars": 50, "ms": 60_000, "lines": 0}])
        );
        let only = Query { session: Some("clannad".into()), ..Default::default() };
        assert_eq!(totals(&dir, rules, 0, &only, By::Day).unwrap()["total"]["chars"], 50);
        let missing = Query { session: Some("Nope".into()), ..Default::default() };
        assert!(totals(&dir, rules, 0, &missing, By::Day).unwrap_err().starts_with("gone: "));

        let listed = list(&dir, &Query { session: Some("s1".into()), ..Default::default() }, 4).unwrap();
        assert_eq!(listed.len(), 1);
        let newest = list(&dir, &Query { limit: Some(1), ..Default::default() }, 4).unwrap();
        assert_eq!(newest[0].session, "x-clannad");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn queries_are_checked() {
        assert!(Query { from: Some("2026-13-01".into()), ..Default::default() }.checked().is_err());
        assert!(Query { from: Some("2026-11-29".into()), to: Some("2026-11-28".into()), ..Default::default() }
            .checked()
            .is_err());
        assert!(Query { limit: Some(0), ..Default::default() }.checked().is_err());
        assert!(By::parse("week").is_err());
        assert_eq!(By::parse("games").unwrap(), By::Session);
    }

    #[test]
    fn old_versions_ignore_entries_and_lines_ignore_them_too() {
        // What an app from before entries does with one: its `fold` (lines) passes over it.
        let dir = temp("compat");
        let ensure = ensure(&dir);
        create(&dir, None, fields(json!({"session": "Sakura", "chars": 10})), "cli", &ensure).unwrap();
        assert!(history::lines(&dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
