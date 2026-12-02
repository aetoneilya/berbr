//! Adapter for the desktop Herdr App and its separate herdr-core backend.
//! Keep the legacy client contract so CLI and TUI can use either backend.
use super::{HerdrError, Result};
use serde_json::{Value, json};
use std::cell::RefCell;
use std::process::Command;
use std::sync::{Arc, Mutex};

type Answer = std::result::Result<Vec<Value>, String>;
#[derive(Default)]
struct Inventory {
    spaces: Option<Answer>,
    agents: Option<Answer>,
    tab_spaces: std::collections::HashMap<String, String>,
}
type Context = Arc<Mutex<Inventory>>;
thread_local! { static CURRENT: RefCell<Option<Context>> = const { RefCell::new(None) }; }

pub(crate) struct Operation {
    previous: Option<Context>,
}
impl Drop for Operation {
    fn drop(&mut self) {
        CURRENT.with(|slot| *slot.borrow_mut() = self.previous.take());
    }
}
pub(crate) fn operation() -> Operation {
    let previous = CURRENT.with(|slot| {
        let old = slot.borrow().clone();
        if old.is_none() {
            *slot.borrow_mut() = Some(Arc::default());
        }
        old
    });
    Operation { previous }
}

pub(crate) fn inherit<R: Send>(f: impl FnOnce() -> R + Send) -> impl FnOnce() -> R + Send {
    let context = CURRENT.with(|slot| slot.borrow().clone());
    move || {
        let previous = CURRENT.with(|slot| slot.replace(context));
        let _scope = Operation { previous };
        f()
    }
}

pub(super) fn invalidate() {
    CURRENT.with(|slot| {
        if let Some(cache) = slot.borrow().as_ref() {
            let mut cache = cache.lock().unwrap_or_else(|e| e.into_inner());
            cache.spaces = None;
            cache.agents = None;
        }
    });
}

fn remember_tab_space(tab: &str, space: &str) {
    if tab.is_empty() || space.is_empty() {
        return;
    }
    CURRENT.with(|slot| {
        if let Some(cache) = slot.borrow().as_ref() {
            cache
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .tab_spaces
                .insert(tab.to_string(), space.to_string());
        }
    });
}

fn remembered_tab_space(tab: &str) -> Option<String> {
    CURRENT.with(|slot| {
        slot.borrow().as_ref().and_then(|cache| {
            cache
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .tab_spaces
                .get(tab)
                .cloned()
        })
    })
}

fn space_of_tab(tab_id: &str) -> Result<Option<String>> {
    if let Some(space) = remembered_tab_space(tab_id) {
        return Ok(Some(space));
    }
    for space in spaces()? {
        if tabs(&space).any(|tab| text(tab, "id") == tab_id) {
            return Ok(Some(text(&space, "id").to_string()));
        }
    }
    Ok(None)
}

fn cached(agents: bool, fetch: impl FnOnce() -> Result<Vec<Value>>) -> Result<Vec<Value>> {
    let context = CURRENT.with(|slot| slot.borrow().clone());
    let Some(context) = context else {
        return fetch();
    };
    let mut cache = context.lock().unwrap_or_else(|e| e.into_inner());
    let value = if agents {
        &mut cache.agents
    } else {
        &mut cache.spaces
    };
    value
        .get_or_insert_with(|| fetch().map_err(|e| e.to_string()))
        .clone()
        .map_err(HerdrError::NonZeroExit)
}

pub(super) fn enabled() -> bool {
    enabled_from_env(
        std::env::var("BERBR_BACKEND").ok().as_deref(),
        std::env::var("HC_TERMINAL_SOCKET").ok().as_deref(),
        std::env::var("HERDR_ENV").ok().as_deref(),
    )
}

fn enabled_from_env(backend: Option<&str>, socket: Option<&str>, herdr_env: Option<&str>) -> bool {
    backend == Some("herdr-app")
        || (socket.is_some_and(|s| !s.is_empty()) && herdr_env != Some("1"))
}

fn output_of(bin: &str, args: &[&str]) -> Result<Vec<u8>> {
    let out = crate::log::command(bin, Command::new(bin).args(args))?;
    if !out.status.success() {
        let stdout = String::from_utf8_lossy(&out.stdout);
        let stderr = String::from_utf8_lossy(&out.stderr);
        let response = serde_json::from_slice::<Value>(&out.stdout).ok();
        let message = response
            .as_ref()
            .and_then(|v| {
                v["error"]
                    .as_str()
                    .or_else(|| v["error"]["message"].as_str())
            })
            .unwrap_or(&stdout)
            .trim();
        let detail = match (message, stderr.trim()) {
            ("", "") => format!("process exited with {}", out.status),
            ("", stderr) => stderr.to_string(),
            (message, "") => message.to_string(),
            (message, stderr) if message == stderr => message.to_string(),
            (message, stderr) => format!("{message}\n{stderr}"),
        };
        return Err(HerdrError::NonZeroExit(format!("{bin}: {detail}")));
    }
    Ok(out.stdout)
}

fn read(bin: &str, args: &[&str]) -> Result<Value> {
    Ok(serde_json::from_slice(&output_of(bin, args)?)?)
}

fn act(command: &str, args: Value) -> Result<Value> {
    let result = read("herdr-app", &["do", command, &args.to_string()]);
    if matches!(
        command,
        "space.new"
            | "tab.new"
            | "pane.split"
            | "space.rename"
            | "tab.rename"
            | "space.close"
            | "tab.close"
            | "pane.close"
    ) {
        invalidate();
    }
    result
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn spaces() -> Result<Vec<Value>> {
    cached(false, read_spaces)
}

fn read_spaces() -> Result<Vec<Value>> {
    let state = read("herdr-app", &["ls"])?;
    let spaces = state
        .get("spaces")
        .and_then(Value::as_array)
        .ok_or_else(|| HerdrError::NonZeroExit("herdr-app ls: missing spaces".into()))?;
    // Local projects only. Never query remote machines just to draw a board.
    Ok(spaces
        .iter()
        .filter(|s| s["machine"].is_null())
        .cloned()
        .collect())
}

fn tabs(space: &Value) -> impl Iterator<Item = &Value> {
    space["tabs"].as_array().into_iter().flatten()
}

fn terminals(tab: &Value) -> impl Iterator<Item = &Value> {
    tab["terminals"].as_array().into_iter().flatten()
}

fn agents() -> Result<Vec<Value>> {
    let spaces = spaces()?;
    cached(true, || {
        let jobs: Vec<_> = spaces
            .iter()
            .flat_map(|space| {
                tabs(space).flat_map(move |tab| {
                    terminals(tab)
                        .filter(|t| t["app"].as_str().is_some())
                        .map(move |term| (space.clone(), tab.clone(), term.clone()))
                })
            })
            .collect();
        let jobs = match read("hc", &["ls", "--json"]) {
            Ok(inventory) => with_child_agents(&spaces, jobs, &inventory),
            Err(_) => jobs,
        };
        let details: Vec<_> = super::super::parallel(&jobs, 8, |(_, _, term)| {
            read("hc", &["get", text(term, "terminal"), "--json"])
        });
        let codex_pids: Vec<u64> = details
            .iter()
            .zip(&jobs)
            .filter_map(|(detail, (_, _, term))| {
                if text(term, "app") != "codex" {
                    return None;
                }
                detail.as_ref().and_then(|r| r.as_ref().ok())?["foreground"]["pid"].as_u64()
            })
            .collect();
        let codex_sessions = open_codex_sessions_by_pid(&codex_pids);
        details
            .into_iter()
            .zip(&jobs)
            .filter_map(|(result, (space, tab, term))| {
                let result = result.unwrap_or_else(|| {
                    Err(HerdrError::NonZeroExit("hc detail read panicked".into()))
                });
                let detail = match result {
                    Ok(detail) => detail,
                    Err(_) if term["_berbr_child"] == true => return None,
                    Err(err) => return Some(Err(err)),
                };
                let address = text(term, "terminal");
                let sessions = if text(term, "app") == "codex" {
                    detail["foreground"]["pid"]
                        .as_u64()
                        .and_then(|pid| codex_sessions.get(&pid).cloned())
                        .unwrap_or_default()
                } else {
                    Vec::new()
                };
                Some(Ok(json!({
                    "name": detail["labels"]["berbr.name"].as_str().or(detail["name"].as_str()),
                    "agent_status": term["status"].as_str().unwrap_or("unknown"), "cwd": detail["foreground"]["cwd"].as_str().or(detail["cwd"].as_str()),
                    "pane_id": address, "tab_id": tab["id"], "workspace_id": space["id"],
                    "agent": term["app"], "agent_session": session_arg(&detail).or_else(|| sessions.first().cloned()).map(|id| json!({"value":id})),
                    "session_aliases":sessions,
                    "created_ms":detail["created_ms"],
                    "role":terminal_role(&detail), "parent":detail["parent"],
                    "role_explicit":matches!(detail["labels"]["berbr.role"].as_str(), Some("primary" | "helper" | "reviewer" | "temporary")),
                    "has_pane":term["_berbr_child"] != true,
                    "berbr_task": detail["labels"]["berbr.task"]
                })))
            })
            .collect()
    })
}

/// Child terminals may have no pane of their own. Keep their real ancestry so
/// sessions can be classified without using their title or agent name.
fn with_child_agents(
    spaces: &[Value],
    mut jobs: Vec<(Value, Value, Value)>,
    inventory: &Value,
) -> Vec<(Value, Value, Value)> {
    let mut places: std::collections::HashMap<String, (Value, Value)> = jobs
        .iter()
        .map(|(space, tab, term)| {
            (
                text(term, "terminal").to_string(),
                (space.clone(), tab.clone()),
            )
        })
        .collect();
    for space in spaces {
        for tab in tabs(space) {
            for term in terminals(tab) {
                let address = text(term, "terminal");
                if !address.is_empty() {
                    places
                        .entry(address.to_string())
                        .or_insert_with(|| (space.clone(), tab.clone()));
                }
            }
        }
    }
    let mut listed: std::collections::HashSet<String> = jobs
        .iter()
        .map(|(_, _, term)| text(term, "terminal").to_string())
        .collect();
    loop {
        let mut added = false;
        for child in inventory["terminals"].as_array().into_iter().flatten() {
            let address = text(child, "address");
            if address.is_empty() || child["state"] != "live" {
                continue;
            }
            let Some((space, tab)) = places.get(text(child, "parent")).cloned() else {
                continue;
            };
            if !places.contains_key(address) {
                places.insert(address.into(), (space.clone(), tab.clone()));
                added = true;
            }
            if !listed.contains(address)
                && matches!(
                    child["agent"].as_str(),
                    Some("claude" | "claude-code" | "codex")
                )
            {
                listed.insert(address.into());
                jobs.push((
                    space,
                    tab,
                    json!({"terminal":address, "app":child["agent"],
                    "status":child["status"], "_berbr_child":true}),
                ));
                added = true;
            }
        }
        if !added {
            return jobs;
        }
    }
}

fn terminal_role(detail: &Value) -> Option<&'static str> {
    match detail["labels"]["berbr.role"].as_str() {
        Some("primary") => return Some("primary"),
        Some("helper" | "reviewer" | "temporary") => return Some("helper"),
        _ => {}
    }
    if detail["parent"]
        .as_str()
        .is_some_and(|parent| !parent.is_empty())
    {
        Some("helper")
    } else if detail.get("parent").is_some_and(Value::is_null) {
        Some("primary")
    } else {
        None
    }
}

/// Resumed conversations name their exact ID in the owning CLI's argv. Fresh
/// agents without an ID are reconciled with their worktree's recent sessions.
fn session_arg(detail: &Value) -> Option<String> {
    if let Some(id) = detail["labels"]["berbr.session"]
        .as_str()
        .filter(|id| !id.is_empty())
    {
        return Some(crate::client::agent::AgentKind::native_id(id).into());
    }
    let args = detail["foreground"]["argv"]
        .as_array()
        .or_else(|| detail["argv"].as_array())?;
    args.windows(2).find_map(|pair| {
        let flag = pair[0].as_str()?;
        let id = pair[1].as_str()?;
        (["--resume", "-r", "--session-id", "resume"].contains(&flag)
            && !id.is_empty()
            && !id.starts_with('-'))
        .then(|| id.to_string())
    })
}

/// Codex --no-daemon keeps its rollout files open. Compaction can change the
/// rollout ID without restarting the terminal, so retain all runtime aliases.
/// One batched `lsof` scan covers every live Codex PID in the snapshot.
fn open_codex_sessions_by_pid(pids: &[u64]) -> std::collections::HashMap<u64, Vec<String>> {
    use std::io::{BufRead, Read};
    let mut unique: Vec<u64> = pids.to_vec();
    unique.sort_unstable();
    unique.dedup();
    if unique.is_empty() {
        return std::collections::HashMap::new();
    }
    let Some(root) = std::env::var_os("CODEX_HOME")
        .map(std::path::PathBuf::from)
        .or_else(|| dirs::home_dir().map(|p| p.join(".codex")))
        .map(|p| p.join("sessions"))
    else {
        return std::collections::HashMap::new();
    };
    let pid_arg = unique
        .iter()
        .map(u64::to_string)
        .collect::<Vec<_>>()
        .join(",");
    // -n and -P disable reverse-DNS and port-name resolution on Codex's open
    // network sockets; without them, slow or offline DNS stalls snapshots past
    // Herdr.app's 30 s command timeout.
    let Ok(output) = crate::log::command(
        "lsof",
        Command::new("lsof").args(["-n", "-P", "-a", "-p", &pid_arg, "-Fp", "-Fn"]),
    ) else {
        return std::collections::HashMap::new();
    };
    let mut by_pid: std::collections::HashMap<u64, Vec<String>> = std::collections::HashMap::new();
    let mut file_id_cache: std::collections::HashMap<std::path::PathBuf, Option<String>> =
        std::collections::HashMap::new();
    let mut current_pid: Option<u64> = None;
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        if let Some(pid) = line.strip_prefix('p').and_then(|s| s.parse::<u64>().ok()) {
            current_pid = Some(pid);
            continue;
        }
        let Some(pid) = current_pid else {
            continue;
        };
        let Some(path) = line
            .strip_prefix('n')
            .map(std::path::Path::new)
            .filter(|path| {
                path.starts_with(&root) && path.extension().is_some_and(|ext| ext == "jsonl")
            })
        else {
            continue;
        };
        let session_id = file_id_cache
            .entry(path.to_path_buf())
            .or_insert_with(|| {
                let mut first = String::new();
                std::io::BufReader::new(std::fs::File::open(path).ok()?)
                    .take(65_536)
                    .read_line(&mut first)
                    .ok()?;
                let value = serde_json::from_str::<Value>(&first).ok()?;
                (value["type"] == "session_meta")
                    .then(|| value["payload"]["id"].as_str().map(str::to_string))
                    .flatten()
            })
            .clone();
        if let Some(id) = session_id {
            let ids = by_pid.entry(pid).or_default();
            if !ids.iter().any(|known| known == &id) {
                ids.push(id);
            }
        }
    }
    by_pid
}

/// Where each space is now, as the app's sidebar sees it: the live folder of
/// its first terminal, else the folder it was made in; with that terminal.
pub(super) fn space_places() -> Result<Vec<(String, String, Option<String>)>> {
    Ok(spaces()?
        .iter()
        .map(|space| {
            let live = tabs(space).flat_map(terminals).find_map(|term| {
                let address = text(term, "terminal");
                let detail = read("hc", &["get", address, "--json"]).ok()?;
                detail["foreground"]["cwd"]
                    .as_str()
                    .or(detail["cwd"].as_str())
                    .filter(|cwd| !cwd.is_empty())
                    .map(|cwd| (cwd.to_string(), address.to_string()))
            });
            let (place, terminal) = match live {
                Some((cwd, address)) => (cwd, Some(address)),
                None => (text(space, "folder").to_string(), None),
            };
            (text(space, "id").to_string(), place, terminal)
        })
        .collect())
}

pub(super) fn focus_known(space: &str, tab: &str, terminal: &str) -> Result<()> {
    act("space.select", json!({"id":space}))?;
    if !tab.is_empty() {
        act("tab.select", json!({"id":tab}))?;
    }
    act("agent.focus", json!({"terminal":terminal}))?;
    Ok(())
}

pub(super) fn focus_pane(space: &str, tab: &str, terminal: &str) -> Result<()> {
    act("space.select", json!({"id":space}))?;
    if !tab.is_empty() {
        act("tab.select", json!({"id":tab}))?;
    }
    act("pane.focus", json!({"terminal":terminal}))?;
    Ok(())
}

/// Standalone spaces and dedicated tabs in Herdr App whose pane terminals all
/// run inside `worktree` (including plain shells and tabs whose agent exited).
pub(super) fn worktree_views_to_close(
    worktree: &std::path::Path,
    kept: Option<&str>,
) -> (Vec<(String, String)>, Vec<String>) {
    let Ok(spaces) = spaces() else {
        return (Vec::new(), Vec::new());
    };
    let agent_cwds: std::collections::HashMap<String, String> = agents()
        .unwrap_or_default()
        .into_iter()
        .filter(|a| a["has_pane"] == true)
        .filter_map(|a| {
            Some((
                a["pane_id"].as_str()?.to_string(),
                a["cwd"].as_str()?.to_string(),
            ))
        })
        .collect();
    let target = worktree
        .canonicalize()
        .unwrap_or_else(|_| worktree.to_path_buf());
    let in_target = |dir: &str| {
        if dir.is_empty() {
            return false;
        }
        let path = std::path::Path::new(dir);
        path.starts_with(worktree)
            || path.starts_with(&target)
            || path
                .canonicalize()
                .is_ok_and(|canon| canon.starts_with(&target))
    };
    let mut close_spaces = Vec::new();
    let mut close_tabs = Vec::new();
    for space in &spaces {
        let space_id = text(space, "id");
        if space_id.is_empty() || Some(space_id) == kept {
            continue;
        }
        let space_tabs: Vec<&Value> = tabs(space).collect();
        let mut owned_tabs = Vec::new();
        let mut all_tabs_owned = true;
        for tab in &space_tabs {
            let tab_id = text(tab, "id");
            let terms: Vec<&Value> = terminals(tab).collect();
            if tab_id.is_empty() || terms.is_empty() {
                all_tabs_owned = false;
                continue;
            }
            let tab_owned = terms.iter().all(|term| {
                let address = text(term, "terminal");
                if let Some(cwd) = agent_cwds.get(address) {
                    return in_target(cwd);
                }
                if !address.is_empty()
                    && let Ok(detail) = read("hc", &["get", address, "--json"])
                    && let Some(cwd) = detail["foreground"]["cwd"]
                        .as_str()
                        .or(detail["cwd"].as_str())
                        .filter(|s| !s.is_empty())
                {
                    return in_target(cwd);
                }
                let fallback = text(tab, "folder");
                if !fallback.is_empty() {
                    in_target(fallback)
                } else {
                    false
                }
            });
            if tab_owned {
                owned_tabs.push(tab_id.to_string());
            } else {
                all_tabs_owned = false;
            }
        }
        if in_target(text(space, "folder")) && all_tabs_owned {
            close_spaces.push((space_id.to_string(), text(space, "name").to_string()));
        } else {
            close_tabs.extend(owned_tabs);
        }
    }
    close_tabs.dedup();
    (close_spaces, close_tabs)
}

fn agent(target: &str) -> Result<Value> {
    let found: Vec<_> = agents()?
        .into_iter()
        .filter(|a| text(a, "pane_id") == target || text(a, "name") == target)
        .collect();
    match found.as_slice() {
        [agent] => Ok(agent.clone()),
        _ => Err(HerdrError::NonZeroExit(format!(
            "agent {target}: missing or ambiguous"
        ))),
    }
}

pub(super) fn tab_of(address: &str) -> Result<Option<String>> {
    for space in spaces()? {
        for tab in tabs(&space) {
            if terminals(tab)
                .any(|term| text(term, "terminal") == address || text(term, "pane") == address)
            {
                return Ok(Some(text(tab, "id").to_string()));
            }
        }
    }
    Ok(None)
}

fn pane_of(address: &str) -> Result<String> {
    for space in spaces()? {
        for tab in tabs(&space) {
            for term in terminals(tab) {
                if text(term, "terminal") == address {
                    return Ok(text(term, "pane").to_string());
                }
            }
        }
    }
    Err(HerdrError::NonZeroExit(format!(
        "no app pane for {address}"
    )))
}

fn close_pane(address: &str) -> Result<Value> {
    let pane = pane_of(address)?;
    let error = match act("pane.close", json!({"pane": pane})) {
        Ok(result) => return Ok(result),
        Err(error) => error,
    };
    // Closing the last pane escalates to space.close, but pane.close exposes
    // no confirmed argument. Stop only this terminal instead: Herdr removes
    // its pane when it observes the explicit kill, including an empty space.
    // Never confirm a tab/space close: a concurrent split could add a sibling.
    if !matches!(&error, HerdrError::NonZeroExit(message)
        if message == "herdr-app: space.close ends its terminals: pass confirmed: true")
    {
        return Err(error);
    }
    let stopped = output_of("hc", &["kill", address]);
    invalidate();
    stopped?;
    Ok(json!({}))
}

fn arg<'a>(args: &'a [&str], name: &str) -> Result<&'a str> {
    args.windows(2)
        .find(|a| a[0] == name)
        .map(|a| a[1])
        .ok_or_else(|| HerdrError::NonZeroExit(format!("missing {name}")))
}

/// App commands focus new terminals. Restore the caller after background creation.
fn create(command: &str, args: Value) -> Result<Value> {
    let before = read("herdr-app", &["status"])?;
    let result = act(command, args)?;
    if before["space"].as_str().is_some() {
        let restore = || -> Result<()> {
            act("space.select", json!({"id": before["space"]}))?;
            act("tab.select", json!({"id": before["tab"]}))?;
            if before["focused_pane"].as_str().is_some() {
                act("pane.focus", json!({"pane": before["focused_pane"]}))?;
            }
            Ok(())
        };
        restore().map_err(|e| {
            HerdrError::NonZeroExit(format!(
                "created tab: {}; terminal: {}; could not restore caller: {e}",
                result["tab"], result["terminal"]
            ))
        })?;
    }
    Ok(result)
}

pub(super) fn output(args: &[&str]) -> Result<Vec<u8>> {
    let result = match args {
        ["agent", "list"] => json!({"agents": agents()?}),
        ["workspace", "list"] => json!({"workspaces": spaces()?.iter().map(|s| json!({
            "workspace_id": s["id"], "label": s["name"], "worktree": null
        })).collect::<Vec<_>>()}),
        ["tab", "list"] => json!({"tabs": spaces()?.iter().flat_map(tabs).map(|t| json!({
            "tab_id": t["id"], "label": t["name"]
        })).collect::<Vec<_>>()}),
        ["workspace", "create", rest @ ..] => {
            let r = create(
                "space.new",
                json!({"name": arg(rest, "--label")?, "folder": arg(rest, "--cwd")?, "machine": ""}),
            )?;
            remember_tab_space(text(&r, "tab"), text(&r, "space"));
            json!({"tab":{"tab_id": r["tab"]},"root_pane":{"pane_id": r["terminal"]}})
        }
        ["tab", "create", rest @ ..] => {
            let space = arg(rest, "--workspace")?;
            if space.is_empty() {
                return Err(HerdrError::NonZeroExit("no task space for new tab".into()));
            }
            let r = create(
                "tab.new",
                json!({"space": space, "name": arg(rest, "--label")?, "folder": arg(rest, "--cwd")?}),
            )?;
            remember_tab_space(text(&r, "tab"), space);
            json!({"tab":{"tab_id": r["tab"]},"root_pane":{"pane_id": r["terminal"]}})
        }
        ["pane", "split", rest @ ..] => {
            let pane = pane_of(arg(rest, "--pane")?)?;
            let r = create(
                "pane.split",
                json!({"pane":pane,"direction":arg(rest,"--direction")?}),
            )?;
            json!({"pane":{"pane_id":r["terminal"]}})
        }
        ["pane", "run", address, command] => {
            // Only shells we just created may receive commands, never an active agent.
            let mut t = read("hc", &["get", address, "--json"])?;
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
            // App creation acknowledges before the shell has a foreground PID.
            // Wait only for that startup gap; a known busy process is an error.
            while t["foreground"].is_null()
                && t["status"].is_null()
                && std::time::Instant::now() < deadline
            {
                std::thread::sleep(std::time::Duration::from_millis(50));
                t = read("hc", &["get", address, "--json"])?;
            }
            let foreground = text(&t["foreground"], "name");
            if !["sh", "bash", "zsh"].contains(&foreground) || !t["status"].is_null() {
                return Err(HerdrError::NonZeroExit(format!(
                    "{address} is not an available shell (foreground: {foreground}, status: {})",
                    t["status"]
                )));
            }
            let executable = std::env::current_exe()?;
            let bin = executable.parent().unwrap_or(std::path::Path::new("."));
            let command = format!(
                "export PATH={}:\"$PATH\"; export BERBR_BACKEND=herdr-app BERBR_CONFIG={}; {command}",
                super::shell_quote(&bin.to_string_lossy()),
                super::shell_quote(&crate::config::config_path().to_string_lossy())
            );
            let sent = output_of("hc", &["send", address, &command]);
            invalidate();
            sent?;
            json!({})
        }
        ["pane", "label", address, label] => {
            let labelled = output_of("hc", &["label", address, label]);
            invalidate();
            labelled?;
            json!({})
        }
        ["pane", "close", address] => close_pane(address)?,
        ["agent", "rename", address, name] => {
            let renamed = output_of("hc", &["label", address, &format!("berbr.name={name}")]);
            invalidate();
            renamed?;
            json!({})
        }
        ["agent", "get", target] => json!({"agent": agent(target)?}),
        ["agent", "focus", target] => {
            let a = agent(target)?;
            act("agent.focus", json!({"terminal":a["pane_id"]}))?
        }
        ["agent", "read", target, rest @ ..] => {
            let a = agent(target)?;
            return output_of(
                "hc",
                &[
                    "read",
                    text(&a, "pane_id"),
                    "--lines",
                    arg(rest, "--lines")?,
                ],
            );
        }
        ["workspace", "focus", id] => act("space.select", json!({"id":id}))?,
        ["tab", "focus", id] => {
            // `create` restores the caller's space for background launches, and
            // `tab.select` alone does not switch spaces in Herdr App.
            if let Some(space) = space_of_tab(id)? {
                act("space.select", json!({"id": space}))?;
            }
            act("tab.select", json!({"id":id}))?
        }
        ["workspace", "rename", id, label] => act("space.rename", json!({"id":id,"name":label}))?,
        ["tab", "rename", id, label] => act("tab.rename", json!({"id":id,"name":label}))?,
        ["workspace", "close", id] => act("space.close", json!({"id":id,"confirmed":true}))?,
        ["tab", "close", id] => act("tab.close", json!({"id":id,"confirmed":true}))?,
        _ => {
            return Err(HerdrError::NonZeroExit(format!(
                "unsupported Herdr App operation: {}",
                args.join(" ")
            )));
        }
    };
    Ok(serde_json::to_vec(&json!({"result":result}))?)
}

#[cfg(test)]
mod tests {
    use super::enabled_from_env;

    #[test]
    fn backend_detection_supports_manual_app_terminals_and_preserves_legacy_tui() {
        for (backend, socket, herdr_env, expected) in [
            (None, None, None, false),
            (None, Some(""), None, false),
            (None, Some("/tmp/demo-core.sock"), None, true),
            (None, Some("/tmp/demo-core.sock"), Some("0"), true),
            (None, Some("/tmp/demo-core.sock"), Some("1"), false),
            (None, None, Some("1"), false),
            (Some("other"), None, None, false),
            (Some("herdr-app"), None, None, true),
            (Some("herdr-app"), Some(""), Some("1"), true),
        ] {
            assert_eq!(
                enabled_from_env(backend, socket, herdr_env),
                expected,
                "backend={backend:?}, socket={socket:?}, HERDR_ENV={herdr_env:?}"
            );
        }
    }
}

#[cfg(test)]
mod inventory_tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn operation_inventory_is_shared_with_workers_invalidated_and_not_reused_later() {
        let calls = AtomicUsize::new(0);
        {
            let _scope = operation();
            let fetch = || {
                calls.fetch_add(1, Ordering::SeqCst);
                Ok(vec![json!({"id":"demo"})])
            };
            cached(false, fetch).unwrap();
            std::thread::scope(|scope| {
                scope
                    .spawn(inherit(|| cached(false, fetch).unwrap()))
                    .join()
                    .unwrap();
            });
            assert_eq!(calls.load(Ordering::SeqCst), 1);
            invalidate();
            cached(false, fetch).unwrap();
            assert_eq!(calls.load(Ordering::SeqCst), 2);
        }
        let _scope = operation();
        cached(false, || {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(Vec::new())
        })
        .unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 3);
    }
    #[test]
    fn explicit_resume_ids_come_from_the_foreground_cli_or_a_saved_label() {
        use serde_json::json;
        assert_eq!(
            super::session_arg(
                &json!({"foreground":{"argv":["codex","--no-daemon","resume","old-id"]}})
            ),
            Some("old-id".into())
        );
        assert_eq!(
            super::session_arg(&json!({"argv":["claude","--resume","specific-id"]})),
            Some("specific-id".into())
        );
        assert_eq!(
            super::session_arg(&json!({"argv":["codex","resume","--last"]})),
            None
        );
        assert_eq!(
            super::session_arg(&json!({"labels":{"berbr.session":"codex:known"}})),
            Some("known".into())
        );
    }
    #[test]
    fn roles_use_parent_and_explicit_metadata_never_the_title() {
        use serde_json::json;
        assert_eq!(
            super::terminal_role(&json!({"parent":"root","title":"Implement feature"})),
            Some("helper")
        );
        assert_eq!(
            super::terminal_role(&json!({"parent":null,"title":"Review changes"})),
            Some("primary")
        );
        assert_eq!(
            super::terminal_role(&json!({"parent":null,"labels":{"berbr.role":"reviewer"}})),
            Some("helper")
        );
        assert_eq!(
            super::terminal_role(&json!({"parent":"root","labels":{"berbr.role":"primary"}})),
            Some("primary")
        );
        assert_eq!(super::terminal_role(&json!({"title":"reviewer"})), None);
    }

    #[test]
    fn child_inventory_keeps_ancestry_but_not_unrelated_or_finished_terminals() {
        use serde_json::json;
        let jobs = vec![(
            json!({"id":"space"}),
            json!({"id":"tab"}),
            json!({"terminal":"root","app":"codex"}),
        )];
        let all = json!({"terminals":[
            {"address":"grandchild","parent":"child","state":"live","agent":"codex","status":"idle"},
            {"address":"child","parent":"root","state":"live","agent":"claude-code","status":"working"},
            {"address":"unrelated","parent":"other","state":"live","agent":"codex"},
            {"address":"finished","parent":"root","state":"finished","agent":"codex"}]});
        let jobs = super::with_child_agents(&[], jobs, &all);
        assert_eq!(jobs.len(), 3);
        assert_eq!(jobs[1].2["terminal"], "child");
        assert_eq!(jobs[2].2["terminal"], "grandchild");
        assert!(
            jobs.iter()
                .all(|(space, tab, _)| space["id"] == "space" && tab["id"] == "tab")
        );
    }
}
