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

/// The command line that runs `flatpak run <app id>`, for launchers outside the sandbox (Steam's
/// shortcut, Gaming Mode's): `None` outside a Flatpak.
pub fn run_command() -> Option<Vec<String>> {
    if !in_flatpak() {
        return None;
    }
    let id = std::env::var("FLATPAK_ID").unwrap_or_else(|_| "dev.kimochi.app".into());
    Some(vec!["flatpak".into(), "run".into(), id])
}

/// The X display as the rest of the computer names it (`:0` in Gaming Mode). Flatpak gives the
/// sandbox the same display under a number of its own, so Kimochi's Gaming Mode launcher passes
/// the real one in `KIMOCHI_HOST_DISPLAY`; outside a Flatpak it is `DISPLAY`.
pub fn host_display() -> Option<String> {
    let set = |key: &str| std::env::var(key).ok().filter(|v| !v.is_empty());
    if in_flatpak() {
        if let Some(display) = set("KIMOCHI_HOST_DISPLAY") {
            return Some(display);
        }
    }
    set("DISPLAY")
}

/// The host side of the sandbox, for what Kimochi does to other programs: Text hooking reads a
/// Wine game's process and prefix and starts Windows programs beside it; adding Kimochi to Steam
/// runs Steam's own tools.
///
/// The sandbox has a process namespace of its own, so the host's processes are not in its
/// `/proc`, and it runs in a user namespace of its own, so even through the host's `/proc` the
/// kernel keeps it out of their environments, executables and root folders (they are ptrace
/// checks, which a different user namespace fails). Programs on the host are started through
/// `flatpak-spawn --host` (the `org.freedesktop.Flatpak` permission). What must be read *as* the
/// host is opened by a small Python program run there the same way (the relay), which passes
/// the open file back over a socket: once open, a file is Kimochi's to read like any other, and
/// a folder opened there (a process's root, the host's `/`) is a path Kimochi can open files
/// under (`/proc/self/fd/<n>/…`).
#[cfg(target_os = "linux")]
pub mod host {
    use std::collections::HashMap;
    use std::io;
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
    use std::path::{Path, PathBuf};
    use std::process::{Child, Command, Stdio};
    use std::sync::{Mutex, OnceLock};

    /// The relay, run with `python3 -c` on the host. It answers one JSON request per packet on the
    /// socket it is given (`open`, `readlink`, `list`, `kill`), attaching what it opened, and exits
    /// when the socket closes: when Kimochi's process ends, however it ends. A process it stopped
    /// (`SIGSTOP`) and was not asked to continue is continued then, if it is still the same
    /// process (its start time), so a Kimochi that crashed never leaves Steam or a game stopped.
    const RELAY: &str = r#"
import array, base64, json, os, signal, socket, sys
s = socket.socket(fileno=int(sys.argv[1]))
modes = {"path": os.O_PATH, "read": os.O_RDONLY, "dir": os.O_PATH | os.O_DIRECTORY}
held = {}
def started(pid):
    try:
        with open("/proc/%d/stat" % pid) as f:
            return f.read().rsplit(")", 1)[1].split()[19]
    except OSError:
        return None
def leave(*_):
    for pid, start in held.items():
        if start is not None and started(pid) == start:
            try:
                os.kill(pid, signal.SIGCONT)
            except OSError:
                pass
    os._exit(0)
for number in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT):
    signal.signal(number, leave)
while True:
    try:
        packet = s.recv(65536)
    except OSError:
        packet = b""
    if not packet:
        leave()
    fds = []
    try:
        request = json.loads(packet)
        op, path = request["op"], request.get("path", "")
        if op == "open":
            fds = [os.open(path, modes[request["mode"]] | os.O_CLOEXEC)]
            answer = {}
        elif op == "readlink":
            answer = {"target": base64.b64encode(os.readlink(os.fsencode(path))).decode()}
        elif op == "list":
            answer = {"names": [base64.b64encode(n).decode() for n in os.listdir(os.fsencode(path))]}
        elif op == "kill":
            pid, number = int(request["pid"]), int(request["signal"])
            start = started(pid)
            os.kill(pid, number)
            if number == signal.SIGSTOP:
                held[pid] = start
            elif number in (signal.SIGCONT, signal.SIGKILL):
                held.pop(pid, None)
            answer = {}
        else:
            raise OSError(22, "unknown request " + op)
        answer["ok"] = True
    except OSError as e:
        answer = {"ok": False, "errno": e.errno or 5, "error": str(e)}
    ancillary = [(socket.SOL_SOCKET, socket.SCM_RIGHTS, array.array("i", fds))] if fds else []
    s.sendmsg([json.dumps(answer).encode()], ancillary)
    for fd in fds:
        os.close(fd)
"#;

    struct Relay {
        socket: OwnedFd,
        child: Child,
    }

    impl Drop for Relay {
        fn drop(&mut self) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }

    fn relay() -> &'static Mutex<Option<Relay>> {
        static RELAY_SLOT: OnceLock<Mutex<Option<Relay>>> = OnceLock::new();
        RELAY_SLOT.get_or_init(|| Mutex::new(None))
    }

    fn start() -> io::Result<Relay> {
        let mut pair = [0 as RawFd; 2];
        if unsafe { libc::socketpair(libc::AF_UNIX, libc::SOCK_SEQPACKET | libc::SOCK_CLOEXEC, 0, pair.as_mut_ptr()) }
            != 0
        {
            return Err(io::Error::last_os_error());
        }
        let (ours, theirs) = unsafe { (OwnedFd::from_raw_fd(pair[0]), OwnedFd::from_raw_fd(pair[1])) };
        let fd = theirs.as_raw_fd();
        let mut command = Command::new("flatpak-spawn");
        command
            // No --watch-bus: the relay ends when its socket closes, and continues what it stopped
            // on the way out, which a kill from outside would skip.
            .args(["--host", &format!("--forward-fd={fd}"), "python3", "-c", RELAY, &fd.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        // Only flatpak-spawn inherits the relay's end (and passes it on as the same number).
        unsafe {
            use std::os::unix::process::CommandExt;
            command.pre_exec(move || {
                if libc::fcntl(fd, libc::F_SETFD, 0) != 0 {
                    return Err(io::Error::last_os_error());
                }
                Ok(())
            });
        }
        let child = command.spawn()?;
        drop(theirs);
        Ok(Relay { socket: ours, child })
    }

    /// One request to the relay: its answer and the file it opened, if any. Starts the relay
    /// the first time, and again if it stopped.
    fn ask(request: serde_json::Value) -> io::Result<(serde_json::Value, Option<OwnedFd>)> {
        let mut slot = relay().lock().unwrap_or_else(|e| e.into_inner());
        for attempt in 0..2 {
            if slot.as_mut().is_none_or(|r| r.child.try_wait().ok().flatten().is_some()) {
                *slot = Some(start()?);
            }
            let relay = slot.as_mut().expect("started above");
            match exchange(relay.socket.as_raw_fd(), &request) {
                Ok(answer) => return Ok(answer),
                Err(e) if attempt == 0 => {
                    let mut said = String::new();
                    if let Some(mut stderr) = relay.child.stderr.take() {
                        let _ = relay.child.kill();
                        let _ = std::io::Read::read_to_string(&mut stderr, &mut said);
                    }
                    log::warn!("host relay: {e}; {}", said.trim());
                    *slot = None;
                }
                Err(e) => return Err(e),
            }
        }
        Err(io::Error::other("unreachable"))
    }

    fn exchange(socket: RawFd, request: &serde_json::Value) -> io::Result<(serde_json::Value, Option<OwnedFd>)> {
        let packet = request.to_string();
        if unsafe { libc::send(socket, packet.as_ptr().cast(), packet.len(), libc::MSG_NOSIGNAL) } < 0 {
            return Err(io::Error::last_os_error());
        }
        let mut buf = vec![0u8; 65536];
        let mut control = [0u64; 8];
        let mut iov = libc::iovec { iov_base: buf.as_mut_ptr().cast(), iov_len: buf.len() };
        let mut msg: libc::msghdr = unsafe { std::mem::zeroed() };
        msg.msg_iov = &mut iov;
        msg.msg_iovlen = 1;
        msg.msg_control = control.as_mut_ptr().cast();
        msg.msg_controllen = std::mem::size_of_val(&control) as _;
        let n = unsafe { libc::recvmsg(socket, &mut msg, libc::MSG_CMSG_CLOEXEC) };
        if n < 0 {
            return Err(io::Error::last_os_error());
        }
        if n == 0 {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "the host relay stopped"));
        }
        let mut fd = None;
        unsafe {
            let mut cmsg = libc::CMSG_FIRSTHDR(&msg);
            while !cmsg.is_null() {
                if (*cmsg).cmsg_level == libc::SOL_SOCKET && (*cmsg).cmsg_type == libc::SCM_RIGHTS {
                    let raw = std::ptr::read_unaligned(libc::CMSG_DATA(cmsg).cast::<RawFd>());
                    fd = Some(OwnedFd::from_raw_fd(raw));
                }
                cmsg = libc::CMSG_NXTHDR(&msg, cmsg);
            }
        }
        let answer: serde_json::Value = serde_json::from_slice(&buf[..n as usize]).map_err(io::Error::other)?;
        if answer["ok"] != true {
            let errno = answer["errno"].as_i64().unwrap_or(5) as i32;
            let error = io::Error::from_raw_os_error(errno);
            return Err(io::Error::new(error.kind(), answer["error"].as_str().unwrap_or("failed").to_string()));
        }
        Ok((answer, fd))
    }

    fn relay_error(e: io::Error) -> io::Error {
        if matches!(e.kind(), io::ErrorKind::UnexpectedEof | io::ErrorKind::BrokenPipe) {
            io::Error::new(
                e.kind(),
                format!("Kimochi's Flatpak could not reach the rest of the computer (it needs python3 there): {e}"),
            )
        } else {
            e
        }
    }

    fn path_str(path: &Path) -> io::Result<&str> {
        path.to_str().ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "not a UTF-8 path"))
    }

    /// `path` on the host, opened there: `mode` is `read` (a file to read), `path` or `dir`.
    pub fn open(path: &Path, mode: &str) -> io::Result<OwnedFd> {
        let (_, fd) =
            ask(serde_json::json!({ "op": "open", "path": path_str(path)?, "mode": mode })).map_err(relay_error)?;
        fd.ok_or_else(|| io::Error::other("the host relay sent no file"))
    }

    /// The whole of a file on the host (a process's `environ`).
    pub fn read(path: &Path) -> io::Result<Vec<u8>> {
        let mut file = std::fs::File::from(open(path, "read")?);
        let mut bytes = Vec::new();
        std::io::Read::read_to_end(&mut file, &mut bytes)?;
        Ok(bytes)
    }

    /// A symbolic link on the host, as the host reads it (`/proc/<pid>/exe`, `/proc/self/ns/mnt`).
    pub fn read_link(path: &Path) -> io::Result<PathBuf> {
        use base64::Engine as _;
        use std::os::unix::ffi::OsStringExt;
        let (answer, _) = ask(serde_json::json!({ "op": "readlink", "path": path_str(path)? })).map_err(relay_error)?;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(answer["target"].as_str().unwrap_or_default())
            .map_err(io::Error::other)?;
        Ok(PathBuf::from(std::ffi::OsString::from_vec(bytes)))
    }

    /// The names in a folder on the host that only the host may list (`/proc/<pid>/fd`).
    pub fn list(path: &Path) -> io::Result<Vec<std::ffi::OsString>> {
        use base64::Engine as _;
        use std::os::unix::ffi::OsStringExt;
        let (answer, _) = ask(serde_json::json!({ "op": "list", "path": path_str(path)? })).map_err(relay_error)?;
        Ok(answer["names"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|name| base64::engine::general_purpose::STANDARD.decode(name.as_str()?).ok())
            .map(std::ffi::OsString::from_vec)
            .collect())
    }

    /// Sends `signal` to a host process (the sandbox cannot signal outside its own namespace).
    /// A process stopped this way is continued if this Kimochi process ends before it does so.
    pub fn kill(pid: u32, signal: i32) -> io::Result<()> {
        ask(serde_json::json!({ "op": "kill", "pid": pid, "signal": signal })).map_err(relay_error).map(|_| ())
    }

    /// Folders opened on the host, kept open for the paths under them (`/proc/self/fd/<n>`).
    fn folders() -> &'static Mutex<HashMap<String, OwnedFd>> {
        static FOLDERS: OnceLock<Mutex<HashMap<String, OwnedFd>>> = OnceLock::new();
        FOLDERS.get_or_init(Default::default)
    }

    fn folder(key: String, path: &Path, fresh: bool) -> io::Result<PathBuf> {
        let mut folders = folders().lock().unwrap_or_else(|e| e.into_inner());
        if fresh || !folders.contains_key(&key) {
            let fd = open(path, "dir")?;
            folders.insert(key.clone(), fd);
        }
        Ok(PathBuf::from(format!("/proc/self/fd/{}", folders[&key].as_raw_fd())))
    }

    /// The host's `/`, as a folder Kimochi can open files under: `path` on the host is this joined
    /// with `path` (without its leading `/`).
    pub fn root() -> io::Result<PathBuf> {
        folder("/".into(), Path::new("/"), false)
    }

    /// Process `pid`'s root folder (`/proc/<pid>/root` on the host), opened again each time so a
    /// reused id never shows another process's files.
    pub fn process_root(pid: u32) -> io::Result<PathBuf> {
        folder(format!("pid:{pid}"), Path::new(&format!("/proc/{pid}/root")), true)
    }

    /// Process `pid`'s root folder as last opened by [`process_root`].
    pub fn last_process_root(pid: u32) -> io::Result<PathBuf> {
        folder(format!("pid:{pid}"), Path::new(&format!("/proc/{pid}/root")), false)
    }

    /// `path` on the host, as Kimochi opens it.
    pub fn path(path: &Path) -> io::Result<PathBuf> {
        Ok(under(&root()?, path))
    }

    /// `path` (absolute) under the opened folder `root`.
    pub fn under(root: &Path, path: &Path) -> PathBuf {
        root.join(path.strip_prefix("/").unwrap_or(path))
    }

    /// `command` run on the host (`flatpak-spawn --host`), with the environment it sets and
    /// without the variables it removes; its standard streams are whatever the caller gives the
    /// command returned. It stops when Kimochi does.
    pub fn command(command: &Command) -> Command {
        let mut host = Command::new("flatpak-spawn");
        host.args(["--host", "--watch-bus"]);
        if let Some(dir) = command.get_current_dir() {
            host.arg(format!("--directory={}", dir.display()));
        }
        let mut removed = Vec::new();
        for (key, value) in command.get_envs() {
            match value {
                Some(value) => {
                    let mut arg = std::ffi::OsString::from("--env=");
                    arg.push(key);
                    arg.push("=");
                    arg.push(value);
                    host.arg(arg);
                }
                None => removed.push(key.to_os_string()),
            }
        }
        if !removed.is_empty() {
            host.arg("env");
            for key in removed {
                host.arg("-u").arg(key);
            }
        }
        host.arg(command.get_program()).args(command.get_args());
        host
    }
}

/// Other programs' processes, as the host sees them: `/proc` and signals directly, or from
/// Kimochi's Flatpak through [`host`] (the host's `/proc` for what anyone may read, the relay for
/// what only the host may: environments, executables, open files, signals).
#[cfg(target_os = "linux")]
pub mod procfs {
    use std::io;
    use std::path::{Path, PathBuf};

    /// The host's `/proc`, to list processes and read what any process may (`stat`, `comm`).
    pub fn dir() -> PathBuf {
        if super::in_flatpak() {
            if let Ok(path) = super::host::path(Path::new("/proc")) {
                return path;
            }
        }
        PathBuf::from("/proc")
    }

    /// `/proc/<pid>/<name>` read as the host (`environ`).
    pub fn read(pid: u32, name: &str) -> io::Result<Vec<u8>> {
        let path = PathBuf::from(format!("/proc/{pid}/{name}"));
        if super::in_flatpak() {
            super::host::read(&path)
        } else {
            std::fs::read(path)
        }
    }

    /// The link `/proc/<pid>/<name>` read as the host (`exe`, `fd/3`, `ns/mnt`).
    pub fn read_link(pid: u32, name: &str) -> io::Result<PathBuf> {
        let path = PathBuf::from(format!("/proc/{pid}/{name}"));
        if super::in_flatpak() {
            super::host::read_link(&path)
        } else {
            std::fs::read_link(path)
        }
    }

    /// What process `pid` has open (`/proc/<pid>/fd/*`), as paths.
    pub fn open_files(pid: u32) -> Vec<PathBuf> {
        let fd = PathBuf::from(format!("/proc/{pid}/fd"));
        if super::in_flatpak() {
            let names = super::host::list(&fd).unwrap_or_default();
            return names.iter().filter_map(|name| super::host::read_link(&fd.join(name)).ok()).collect();
        }
        std::fs::read_dir(fd)
            .map(|fds| fds.flatten().filter_map(|fd| std::fs::read_link(fd.path()).ok()).collect())
            .unwrap_or_default()
    }

    /// Whether signals go through the host relay (Kimochi's Flatpak), where a pidfd cannot reach.
    pub fn relayed() -> bool {
        super::in_flatpak()
    }

    /// Sends `signal` to process `pid` (from the Flatpak through the host; a process stopped
    /// that way is continued if this Kimochi process ends first). 0, or -1 with errno set.
    pub fn kill(pid: u32, signal: i32) -> i32 {
        if super::in_flatpak() {
            return match super::host::kill(pid, signal) {
                Ok(()) => 0,
                Err(e) => {
                    unsafe { *libc::__errno_location() = e.raw_os_error().unwrap_or(libc::EIO) };
                    -1
                }
            };
        }
        unsafe { libc::kill(pid as libc::pid_t, signal) }
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use std::process::Command;

    #[test]
    fn a_host_command_carries_its_environment_and_removals_through_flatpak_spawn() {
        let mut command = Command::new("/usr/bin/wine");
        command.env_remove("LD_PRELOAD").env("WINEPREFIX", "/home/u/.wine").arg("C:\\k\\hookd.exe").current_dir("/tmp");
        let host = super::host::command(&command);
        assert_eq!(host.get_program(), "flatpak-spawn");
        let args: Vec<_> = host.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        assert_eq!(
            args,
            [
                "--host",
                "--watch-bus",
                "--directory=/tmp",
                "--env=WINEPREFIX=/home/u/.wine",
                "env",
                "-u",
                "LD_PRELOAD",
                "/usr/bin/wine",
                "C:\\k\\hookd.exe",
            ]
        );
    }

    #[test]
    fn host_paths_go_under_the_opened_root() {
        let root = std::path::Path::new("/proc/self/fd/9");
        assert_eq!(super::host::under(root, "/tmp/x".as_ref()), std::path::Path::new("/proc/self/fd/9/tmp/x"));
        assert_eq!(super::host::under(root, "/".as_ref()), root);
    }
}
