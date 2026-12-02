//! A local log to find out afterwards what went wrong. Commands that change
//! something (done, select, start, …) are always written; with debug on
//! (`BERBR_DEBUG=1`, or `debug = true` in the config) also read-only commands,
//! every git and herdr call, every HTTP request and the trace spans.
//!
//! `~/.berbr/logs/berbr.log`; `BERBR_LOG_DIR` overrides. Kept to three files of about 1 MiB. Never holds
//! tokens or response bodies: commands, paths, statuses and timings only.

use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

const MAX_BYTES: u64 = 1024 * 1024;
const KEEP: usize = 3;

static DEBUG: AtomicBool = AtomicBool::new(false);
static ENV_DEBUG: std::sync::LazyLock<bool> =
    std::sync::LazyLock::new(|| flag(std::env::var_os("BERBR_DEBUG")));
/// One writer at a time within the process; lines are whole appends across them.
static WRITE: Mutex<()> = Mutex::new(());
/// The command being run, once `begin` named it.
static RUN: Mutex<Option<Run>> = Mutex::new(None);

struct Run {
    args: String,
    cwd: String,
    start: Instant,
    logged: bool,
}

fn flag(value: Option<std::ffi::OsString>) -> bool {
    value.is_some_and(|v| !v.is_empty() && v != "0")
}

/// Turns debug on for the rest of the process; the environment always can.
pub fn set_debug(on: bool) {
    if on {
        DEBUG.store(true, Ordering::Relaxed);
    }
}

pub fn debug_enabled() -> bool {
    *ENV_DEBUG || DEBUG.load(Ordering::Relaxed)
}

pub fn dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("BERBR_LOG_DIR").filter(|d| !d.is_empty()) {
        return PathBuf::from(dir);
    }
    // unit tests remove real worktrees; their lines stay out of the person's log
    if cfg!(test) {
        return std::env::temp_dir().join("berbr-test-logs");
    }
    crate::config::berbr_home().join("logs")
}

pub fn path() -> PathBuf {
    dir().join("berbr.log")
}

/// Appends one timestamped line; a log that cannot be written is no error.
pub fn write(text: &str) {
    let _lock = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let _ = append(text);
}

fn append(text: &str) -> std::io::Result<()> {
    append_to(&dir(), text, MAX_BYTES)
}

fn append_to(dir: &std::path::Path, text: &str, max_bytes: u64) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join("berbr.log.lock"))?;
    lock.lock()?;
    let path = dir.join("berbr.log");
    if std::fs::metadata(&path).is_ok_and(|m| m.len() >= max_bytes) {
        rotate(&path);
    }
    let clean = text
        .replace("\r\n", "\n")
        .replace('\r', "\\r")
        .replace('\n', "\n    ");
    let line = format!(
        "{} [{}] {clean}\n",
        chrono::Local::now().format("%Y-%m-%dT%H:%M:%S%.3f%:z"),
        std::process::id(),
    );
    std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)?
        .write_all(line.as_bytes())
}

/// berbr.log → .1 → .2; the oldest goes.
fn rotate(path: &std::path::Path) {
    let numbered = |n: usize| PathBuf::from(format!("{}.{n}", path.display()));
    for n in (1..KEEP).rev() {
        let from = if n == 1 {
            path.to_path_buf()
        } else {
            numbered(n - 1)
        };
        let _ = std::fs::rename(from, numbered(n));
    }
}

/// Writes the line only with debug on; `text` is built only then.
pub fn debug(text: impl FnOnce() -> String) {
    if debug_enabled() {
        write(&text());
    }
}

/// Names the command now running. `change`: it may change something, so it is
/// logged always, and its start too — a run that hangs or is killed (Herdr.app
/// stops mod commands after 30 s) leaves at least that.
pub fn begin(change: bool) {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let run = Run {
        args: format!("{args:?}"),
        cwd: std::env::current_dir()
            .map(|d| d.display().to_string())
            .unwrap_or_else(|e| format!("({e})")),
        start: Instant::now(),
        logged: change || debug_enabled(),
    };
    if run.logged {
        write(&format!("start {} in {}", run.args, run.cwd));
    }
    *RUN.lock().unwrap_or_else(|e| e.into_inner()) = Some(run);
}

/// How the command named by `begin` ended.
pub fn finish(result: &Result<(), String>) {
    let Some(run) = RUN.lock().unwrap_or_else(|e| e.into_inner()).take() else {
        return;
    };
    if !run.logged && !debug_enabled() && result.is_ok() {
        return;
    }
    let ms = run.start.elapsed().as_millis();
    match result {
        Ok(()) => write(&format!("ok {ms}ms {}", run.args)),
        Err(e) => write(&format!("failed {ms}ms {} in {}: {e}", run.args, run.cwd)),
    }
}

/// Panics are written before the default hook prints them.
pub fn install_panic_hook() {
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let args: Vec<String> = std::env::args().skip(1).collect();
        write(&format!("panic in {args:?}: {info}"));
        default(info);
    }));
}

/// An external command, timed; logged with debug on.
pub fn command(
    program: &str,
    cmd: &mut std::process::Command,
) -> std::io::Result<std::process::Output> {
    if !debug_enabled() {
        return cmd.output();
    }
    let start = Instant::now();
    let output = cmd.output();
    let ms = start.elapsed().as_millis();
    let args: Vec<String> = cmd
        .get_args()
        .map(|a| a.to_string_lossy().to_string())
        .collect();
    match &output {
        Ok(out) if out.status.success() => write(&format!("{program} {args:?} ok {ms}ms")),
        Ok(out) => write(&format!(
            "{program} {args:?} {} {ms}ms: {}",
            out.status,
            String::from_utf8_lossy(&out.stderr).trim()
        )),
        Err(e) => write(&format!("{program} {args:?} could not run {ms}ms: {e}")),
    }
    output
}

/// Writes bytes to stdout without panicking when a reader closes the pipe early.
pub fn write_stdout(bytes: &[u8]) -> Result<bool, String> {
    let mut out = std::io::stdout().lock();
    match out.write_all(bytes).and_then(|()| out.flush()) {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::BrokenPipe => Ok(false),
        Err(e) => Err(e.to_string()),
    }
}

/// Writes one line to stdout, ignoring `BrokenPipe` so closed pipes never panic.
pub fn write_line(text: &str) -> bool {
    let mut out = std::io::stdout().lock();
    match out
        .write_all(text.as_bytes())
        .and_then(|()| out.write_all(b"\n"))
    {
        Ok(()) => true,
        Err(e) if e.kind() == std::io::ErrorKind::BrokenPipe => false,
        Err(_) => false,
    }
}

#[macro_export]
macro_rules! outln {
    () => {{
        let _ = $crate::log::write_line("");
    }};
    ($($arg:tt)*) => {{
        let _ = $crate::log::write_line(&format!($($arg)*));
    }};
}

/// The last `lines` lines of `path`, or why there are none.
pub fn tail(path: &std::path::Path, lines: usize) -> String {
    match std::fs::read(path) {
        Ok(bytes) => {
            let text = String::from_utf8_lossy(&bytes);
            let all: Vec<&str> = text.lines().collect();
            all[all.len().saturating_sub(lines)..].join("\n")
        }
        Err(e) => format!("({e})"),
    }
}

/// The last `lines` lines across `path` and its rotated `.1`..`.{KEEP-1}` files.
pub fn tail_rotated(path: &std::path::Path, lines: usize) -> String {
    let Ok(bytes) = std::fs::read(path) else {
        return tail(path, lines);
    };
    let mut collected: Vec<String> = String::from_utf8_lossy(&bytes)
        .lines()
        .map(str::to_string)
        .collect();
    for n in 1..KEEP {
        if collected.len() >= lines {
            break;
        }
        let rotated = PathBuf::from(format!("{}.{n}", path.display()));
        let Ok(older) = std::fs::read(&rotated) else {
            break;
        };
        let older_text = String::from_utf8_lossy(&older);
        let older_lines: Vec<&str> = older_text.lines().collect();
        let need = lines - collected.len();
        let mut prefix: Vec<String> = older_lines[older_lines.len().saturating_sub(need)..]
            .iter()
            .map(|s| (*s).to_string())
            .collect();
        prefix.append(&mut collected);
        collected = prefix;
    }
    collected[collected.len().saturating_sub(lines)..].join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rotation_keeps_three_files_and_the_newest_lines() {
        let dir = crate::table::fixtures::temp_dir();
        let path = dir.join("berbr.log");
        std::fs::write(&path, "first\n").unwrap();
        rotate(&path);
        std::fs::write(&path, "second\n").unwrap();
        rotate(&path);
        std::fs::write(&path, "third\n").unwrap();
        rotate(&path);
        std::fs::write(&path, "fourth\n").unwrap();
        let read = |name: &str| std::fs::read_to_string(dir.join(name)).unwrap();
        assert_eq!(read("berbr.log"), "fourth\n");
        assert_eq!(read("berbr.log.1"), "third\n");
        assert_eq!(read("berbr.log.2"), "second\n");
        assert!(!dir.join("berbr.log.3").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn tail_gives_the_last_lines_or_the_reason() {
        let dir = crate::table::fixtures::temp_dir();
        let path = dir.join("berbr.log");
        std::fs::write(&path, "a\nb\nc\n").unwrap();
        assert_eq!(tail(&path, 2), "b\nc");
        assert_eq!(tail(&path, 10), "a\nb\nc");
        assert!(tail(&dir.join("missing"), 2).starts_with('('));
        std::fs::write(dir.join("berbr.log.1"), b"older-1\nolder-\xff-2\n").unwrap();
        std::fs::write(&path, "newest\n").unwrap();
        let rotated = tail_rotated(&path, 3);
        assert!(rotated.starts_with("older-1\nolder-"), "{rotated}");
        assert!(rotated.ends_with("\nnewest"), "{rotated}");
        append_to(&dir, "line\rwith\r\ncarriage", MAX_BYTES).unwrap();
        let written = std::fs::read_to_string(&path).unwrap();
        assert!(!written.contains('\r'), "{written:?}");
        assert!(written.contains("line\\rwith\n    carriage"), "{written}");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn debug_flag_values() {
        assert!(!flag(None));
        assert!(!flag(Some("".into())));
        assert!(!flag(Some("0".into())));
        assert!(flag(Some("1".into())));
    }

    #[test]
    fn concurrent_append_and_rotation_preserves_full_rotated_files() {
        let dir = crate::table::fixtures::temp_dir();
        let max_bytes = 256;
        // Multiple writers racing across the rotation boundary without holding the
        // in-process mutex must still serialize via berbr.log.lock, never creating
        // a 1-line rotated file.
        std::thread::scope(|scope| {
            for worker in 0..4 {
                let dir = &dir;
                scope.spawn(move || {
                    for i in 0..25 {
                        append_to(dir, &format!("worker-{worker}-entry-{i:02}"), max_bytes)
                            .unwrap();
                    }
                });
            }
        });
        for rotated in ["berbr.log.1", "berbr.log.2"] {
            let meta = std::fs::metadata(dir.join(rotated)).unwrap();
            assert!(
                meta.len() >= max_bytes,
                "{rotated} rotated prematurely at {} bytes (< {max_bytes})",
                meta.len()
            );
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
