// The mod's own log, next to berbr's (`berbr logs` shows both): what the mod ran
// and how it went, including what fails before berbr even starts. Commands that
// change something are always written; snapshots only in debug mode, which
// follows berbr's (`debug = true` in its config, or BERBR_DEBUG=1).
// Mods may write only under the app home, and fs has no append: the file is
// rewritten, one write at a time, and cut to its newer half past the limit.
import { readFile, writeFile, mkdir } from "fs/promises";
import { appHome, shared, setShared } from "herdr";

const LIMIT = 512 * 1024;
const STALE_WRITE_MS = 1500;
let writing = null;
let writingSince = 0;
let nextId = 0;
let pendingLines = [];
let debug = false;

// Shared too: forms run in their own views and never load a snapshot.
export function setDebug(on) {
  debug = Boolean(on);
  if (Boolean(shared("berbr.debug")) !== debug) setShared("berbr.debug", debug);
}
export function debugEnabled() { return debug || Boolean(shared("berbr.debug")); }
export function logDir() { return `${appHome()}/logs`; }
export function logPath() { return `${logDir()}/berbr-mod.log`; }

function startDrain() {
  const startedAt = writingSince = Date.now();
  const run = (async () => {
    while (pendingLines.length) {
      const batch = pendingLines.slice();
      const lastId = batch.at(-1).id;
      writingSince = Date.now();
      try {
        await mkdir(logDir(), {recursive:true});
        let current = "";
        try { current = await readFile(logPath(), "utf8"); } catch (_) { /* first line */ }
        let next = current + batch.map(item => item.text).join("");
        if (next.length > LIMIT) {
          const nl = next.indexOf("\n", next.length - Math.floor(LIMIT / 2));
          next = nl >= 0 && nl + 1 < next.length ? next.slice(nl + 1) : next.slice(next.length - LIMIT);
        }
        await writeFile(logPath(), next);
      } catch (_) { /* failed writes are dropped */ }
      pendingLines = pendingLines.filter(item => item.id > lastId);
    }
  })().finally(() => {
    if (writing === run || writingSince === startedAt) writing = null;
  });
  writing = run;
  return run;
}

function drainQueue() {
  if (!pendingLines.length) return writing ?? Promise.resolve();
  // Closing an overlay cancels its host fs calls AND timers without settling
  // their promises; start a fresh drain from a live view once `writing` goes stale.
  if (writing && Date.now() - writingSince < STALE_WRITE_MS) return writing;
  return startDrain();
}

/** Flushes any buffered lines left behind when an overlay closed mid-write. */
export function flushLog() {
  return pendingLines.length ? drainQueue() : (writing ?? Promise.resolve());
}

/** Appends a timestamped line; resolves once written. A failed write is dropped. */
export function log(text) {
  const clean = String(text).replace(/\r\n/g, "\n").replace(/\r/g, "\\r").replace(/\n/g, "\n    ");
  pendingLines.push({id:++nextId, text:`${new Date().toISOString()} ${clean}\n`});
  if (pendingLines.length > 512) pendingLines.splice(0, pendingLines.length - 512);
  return drainQueue();
}

/** Strips global flags (`-p`/`--project`, `--agent`) to find `[subcommand, ...rest]`. */
export function parseCliArgs(args = []) {
  let i = 0;
  while (i < args.length) {
    const arg = String(args[i]);
    if (["-p", "--project", "--agent"].includes(arg)) { i += 2; continue; }
    if (arg.startsWith("--project=") || arg.startsWith("--agent=")) { i += 1; continue; }
    break;
  }
  return {sub:args[i] ?? "", rest:args.slice(i + 1)};
}

export function subcommand(args = []) {
  return parseCliArgs(args).sub || args[0] || "berbr";
}

function isReadCommand(args) {
  const {sub, rest} = parseCliArgs(args);
  if (["app-snapshot", "doctor", "context", "logs", "completions", "tui"].includes(sub)) return true;
  if (sub === "artifacts") return rest.includes("--list");
  if (sub === "done" || sub === "migrate") return rest.includes("--dry-run");
  if (sub === "task") return ["list", "show"].includes(rest[0]);
  if (sub === "status") return rest.includes("--no-write");
  if (sub === "settings") {
    return !rest.some(a => ["--default-agent", "--task-naming-agent", "--generation-agent", "--task-naming-model", "--generation-model"]
      .some(flag => a === flag || String(a).startsWith(`${flag}=`)));
  }
  return false;
}

/** One berbr run: always unless it is a read, then only in debug mode. */
export function logRun(args, {cwd, ms, code = null, error = null, retried = null} = {}) {
  const read = isReadCommand(args);
  if (read && !debugEnabled() && !error && (code === 0 || code === null) && !retried) return writing ?? Promise.resolve();
  const where = cwd ? ` in ${cwd}` : "";
  const retry = retried ? ` (its folder is gone; ran from ${retried.to ?? "no folder"})` : "";
  const outcome = error ? `could not run: ${error}` : code === 0 ? "ok" : `exited ${code}`;
  return log(`berbr ${JSON.stringify(args)}${where}${retry} ${outcome} ${ms}ms`);
}
