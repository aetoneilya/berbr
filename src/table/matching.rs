//! Joining the raw inputs into a table: which worktrees, MRs and tickets belong
//! to which task, what is left loose, and each task's derived state. No I/O, so
//! the rules are tested on hand-built inputs.

use super::{Agent, LooseTicket, Mr, Source, Table, TaskRow, Ticket, Tree, branch_finished};
use crate::client::gitlab::MrState;
use crate::client::herdr;
use crate::client::sessions::Session;
use crate::vault::task::{SessionRef, Task, TaskState};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

/// Everything the table is built from, as fetched.
pub struct Inputs {
    pub mains: Vec<PathBuf>,
    pub tasks: Vec<Task>,
    pub tickets: HashMap<String, Ticket>,
    pub mrs: Vec<Mr>,
    /// Without agents, MR and `finished` yet: matching fills them in.
    pub trees: Vec<Tree>,
    pub agents: Vec<herdr::Agent>,
    pub workspaces: Vec<herdr::Workspace>,
    /// Agent sessions by id.
    pub sessions: HashMap<String, Session>,
    /// Configured and legacy worktree roots of every repo.
    pub roots: Vec<PathBuf>,
    /// Jira and GitLab both answered in full: task states can be derived.
    pub complete: bool,
    pub jira: Source,
    pub gitlab: Source,
    pub github: Source,
    pub warnings: Vec<String>,
    pub jira_host: String,
}

pub fn assemble(inputs: Inputs) -> Table {
    let Inputs {
        mains,
        tasks,
        tickets,
        mrs,
        mut trees,
        agents,
        workspaces,
        sessions,
        roots,
        complete,
        jira,
        gitlab,
        github,
        mut warnings,
        jira_host,
    } = inputs;

    for tree in &mut trees {
        tree.agents = agents_in(&tree.wt.path, &agents, &sessions);
        let branch = tree.wt.branch.as_deref();
        // The latest MR of this branch, including merged and closed ones.
        tree.mr = mrs
            .iter()
            .enumerate()
            .filter(|(_, m)| Some(m.mr.source_branch()) == branch)
            // the same branch name in another repo is another branch
            .filter(|(_, m)| tree.project.as_deref() == Some(m.source_project()))
            .max_by_key(|(_, m)| {
                if m.mr.github {
                    (
                        m.opened(),
                        m.mr.created_at.as_deref().unwrap_or_default(),
                        m.mr.iid(),
                    )
                } else {
                    (false, "", m.mr.iid())
                }
            })
            .map(|(i, _)| i);
        // a branch named without a ticket key still carries one in its MR title
        if tree.keys.is_empty()
            && let Some(i) = tree.mr
        {
            tree.keys = mrs[i].keys.clone();
        }
        tree.finished = match (tree.mr, tree.changes, tree.unpushed) {
            (Some(i), Some(0), Some(unpushed)) => {
                branch_finished(&mrs[i].mr, unpushed, tree.head.as_deref())
            }
            _ => false,
        };
    }

    let mut owners: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, task) in tasks.iter().enumerate() {
        for key in &task.tickets {
            owners.entry(key.as_str()).or_default().push(i);
        }
    }
    let mut conflicts: Vec<(String, Vec<String>)> = owners
        .iter()
        .filter(|(_, idx)| idx.len() > 1)
        .map(|(key, idx)| {
            (
                key.to_string(),
                idx.iter().map(|&i| tasks[i].name.clone()).collect(),
            )
        })
        .collect();
    conflicts.sort();
    let mut owned: HashSet<String> = owners.keys().map(|k| k.to_string()).collect();

    let mut spaces = HashMap::new();
    for task in &tasks {
        let space = match crate::vault::task::task_space_in(task, &workspaces, &tasks) {
            Ok(space) => space.map(|s| s.workspace_id.clone()),
            Err(warning) => {
                warnings.push(warning);
                None
            }
        };
        spaces.insert(task.name.clone(), space);
        for reference in task
            .note
            .strings("worktrees")
            .into_iter()
            .chain(task.sessions.iter().map(|s| s.worktree.clone()))
        {
            if !Path::new(&reference).is_absolute()
                && trees.iter().filter(|t| t.wt.name() == reference).count() > 1
            {
                warnings.push(format!(
                    "{}: ambiguous worktree {reference}; save its full path",
                    task.name
                ));
            }
        }
    }
    let mut rows: Vec<TaskRow> = tasks
        .into_iter()
        .map(|task| {
            let space = spaces.remove(&task.name).flatten();
            task_row(task, &trees, &mrs, space, &owned)
        })
        .collect();
    // a key found on the work of several tasks is none of theirs to write down:
    // which one it is for is mine to say
    let mut finders: HashMap<String, usize> = HashMap::new();
    for key in rows.iter().flat_map(|r| &r.found_tickets) {
        *finders.entry(key.clone()).or_default() += 1;
    }
    for row in &mut rows {
        (row.shared_tickets, row.found_tickets) = std::mem::take(&mut row.found_tickets)
            .into_iter()
            .partition(|key| finders[key] > 1);
    }

    for row in &mut rows {
        row.agents = agents_outside(
            &row.task.name,
            row.space.as_deref(),
            &agents,
            &trees,
            &sessions,
        );
    }
    for row in rows.iter_mut().filter(|r| !r.task.done) {
        row.new_sessions = discover_sessions(row, &trees, &roots, &sessions);
        if complete {
            row.state = Some(derive_state(row, &tickets, &mrs, &trees));
        }
    }

    // worktrees already in a task through its herdr workspace are not loose
    let in_tasks: HashSet<usize> = rows.iter().flat_map(|r| r.trees.iter().copied()).collect();
    let free_trees: Vec<usize> = (0..trees.len()).filter(|i| !in_tasks.contains(i)).collect();

    // a ticket on a task's worktree or MR is that task's, listed in the note or not
    owned.extend(rows.iter().flat_map(|r| r.tickets().cloned()));
    let canonical_owned: Vec<String> = owned
        .iter()
        .filter_map(|key| tickets.get(key).map(|t| t.key.clone()))
        .collect();
    owned.extend(canonical_owned);
    let mut loose_keys: Vec<String> = Vec::new();
    let mut push_key = |key: &String| {
        if !owned.contains(key) && !loose_keys.contains(key) {
            loose_keys.push(key.clone());
        }
    };
    free_trees
        .iter()
        .flat_map(|&i| &trees[i].keys)
        .for_each(&mut push_key);
    mrs.iter()
        .filter(|m| m.opened())
        .flat_map(|m| &m.keys)
        .for_each(&mut push_key);
    let mut mine: Vec<&Ticket> = tickets
        .values()
        .filter(|t| t.mine || (crate::client::issue::github_parts(&t.key).is_some() && !t.closed()))
        .collect();
    mine.sort_by(|a, b| a.key.cmp(&b.key));
    mine.into_iter().for_each(|t| push_key(&t.key));

    let mut loose: Vec<LooseTicket> = loose_keys
        .into_iter()
        .map(|key| LooseTicket {
            trees: free_trees
                .iter()
                .copied()
                .filter(|&i| trees[i].keys.contains(&key))
                .collect(),
            mrs: (0..mrs.len())
                .filter(|&i| mrs[i].keys.contains(&key))
                .collect(),
            key,
            state: None,
        })
        .collect();
    for l in &mut loose {
        l.state = loose_state(l, &trees, &mrs);
    }

    let other_trees = free_trees
        .iter()
        .copied()
        .filter(|&i| trees[i].keys.is_empty())
        .collect();
    let tree_branches: HashSet<_> = trees
        .iter()
        .filter_map(|t| Some((t.project.as_deref()?, t.wt.branch.as_deref()?)))
        .collect();
    let other_mrs = (0..mrs.len())
        .filter(|&i| {
            mrs[i].opened()
                && mrs[i].keys.is_empty()
                && !tree_branches.contains(&(mrs[i].source_project(), mrs[i].mr.source_branch()))
        })
        .collect();

    // active work first, newest first within a state
    rows.sort_by(|a, b| (task_rank(a), &b.task.created).cmp(&(task_rank(b), &a.task.created)));
    // indices into the sorted rows
    link_parents(&mut rows);
    // worked on before in review before nothing done, newest first within each
    let loose_rank = |l: &LooseTicket| match l.state {
        Some(TaskState::Review) => 1,
        Some(_) => 0,
        None => 2,
    };
    let created = |l: &LooseTicket| {
        tickets
            .get(&l.key)
            .map(|t| t.created.clone())
            .unwrap_or_default()
    };
    loose.sort_by(|a, b| (loose_rank(a), created(b)).cmp(&(loose_rank(b), created(a))));

    Table {
        mains,
        tasks: rows,
        loose,
        other_trees,
        other_mrs,
        conflicts,
        tickets,
        mrs,
        trees,
        sessions,
        jira,
        gitlab,
        github,
        warnings,
        jira_host,
    }
}

pub(super) fn task_trees(task: &Task, trees: &[Tree], space: Option<&str>) -> Vec<usize> {
    let has_key = |keys: &[String]| keys.iter().any(|k| task.tickets.contains(k));
    let in_space = |tree: &Tree| {
        space.is_some_and(|s| {
            tree.agents
                .iter()
                .any(|a| a.workspace == s && a.role.as_deref() != Some("helper"))
        })
    };
    let from_session = |tree: &Tree| {
        task.sessions
            .iter()
            .any(|s| tree_reference_matches(&s.worktree, tree, trees))
    };
    let saved_worktrees = task.note.strings("worktrees");
    let row_trees: Vec<usize> = (0..trees.len())
        .filter(|&i| {
            has_key(&trees[i].keys)
                || saved_worktrees
                    .iter()
                    .any(|r| tree_reference_matches(r, &trees[i], trees))
                || in_space(&trees[i])
                || from_session(&trees[i])
                || (task.note.string("id").as_deref() == Some(task.name.as_str())
                    && tree_reference_matches(&task.name, &trees[i], trees))
        })
        .collect();
    row_trees
}

/// The task with its worktrees and MRs. A worktree belongs to the task by its
/// branch's ticket key, a saved session, or an agent in the task's workspace;
/// an MR by a ticket key, or by the branch of one of those worktrees.
fn task_row(
    task: Task,
    trees: &[Tree],
    mrs: &[Mr],
    space: Option<String>,
    owned: &HashSet<String>,
) -> TaskRow {
    let has_key = |keys: &[String]| keys.iter().any(|k| task.tickets.contains(k));
    let row_trees = task_trees(&task, trees, space.as_deref());
    let branches: Vec<_> = row_trees
        .iter()
        .filter_map(|&i| Some((trees[i].project.as_deref()?, trees[i].wt.branch.as_deref()?)))
        .collect();
    let row_mrs: Vec<usize> = (0..mrs.len())
        .filter(|&i| {
            has_key(&mrs[i].keys)
                || branches.contains(&(mrs[i].source_project(), mrs[i].mr.source_branch()))
        })
        .collect();
    // keys on its worktrees and MRs that no note lists are the task's too
    let mut found_tickets: Vec<String> = Vec::new();
    let excluded = task.excluded_tickets();
    if !task.done {
        let keys = row_trees
            .iter()
            .flat_map(|&i| &trees[i].keys)
            .chain(row_mrs.iter().flat_map(|&i| &mrs[i].keys));
        for key in keys {
            let listed = task.tickets.contains(key) || owned.contains(key);
            if !listed && !excluded.contains(key) && !found_tickets.contains(key) {
                found_tickets.push(key.clone());
            }
        }
    }
    TaskRow {
        task,
        trees: row_trees,
        mrs: row_mrs,
        found_tickets,
        shared_tickets: Vec::new(),
        new_sessions: Vec::new(),
        space,
        agents: Vec::new(),
        state: None,
        parent: None,
    }
}

fn tree_reference_matches(reference: &str, tree: &Tree, trees: &[Tree]) -> bool {
    if Path::new(reference).is_absolute() {
        return Path::new(reference) == tree.wt.path;
    }
    tree.wt.name() == reference && trees.iter().filter(|t| t.wt.name() == reference).count() == 1
}

/// `active` or `review` for a ticket with a live worktree or an open MR, None
/// when nothing is done on it yet.
fn loose_state(loose: &LooseTicket, trees: &[Tree], mrs: &[Mr]) -> Option<TaskState> {
    let live: Vec<&Tree> = loose
        .trees
        .iter()
        .map(|&i| &trees[i])
        .filter(|t| !t.finished)
        .collect();
    let open = loose.mrs.iter().any(|&i| mrs[i].opened());
    match (live.is_empty(), open) {
        (true, false) => None,
        (_, true) if live.iter().all(|t| t.clean()) => Some(TaskState::Review),
        _ => Some(TaskState::Active),
    }
}

/// active, review, idea, finished, then done tasks.
fn task_rank(row: &TaskRow) -> u8 {
    if row.task.done {
        return 5;
    }
    match row.current_state() {
        Some(TaskState::Active) => 0,
        Some(TaskState::Review) => 1,
        Some(TaskState::Finished) => 3,
        Some(TaskState::Idea) | None => 2,
    }
}

/// | state      | condition                                                          |
/// |------------|--------------------------------------------------------------------|
/// | `finished` | every ticket closed, every MR merged or closed, no local changes   |
/// | `review`   | MRs opened or merged, at least one opened, worktrees clean         |
/// | `active`   | a worktree, an open MR or a ticket in progress                     |
/// | `idea`     | nothing of the above                                               |
fn derive_state(
    row: &TaskRow,
    tickets: &HashMap<String, Ticket>,
    mrs: &[Mr],
    trees: &[Tree],
) -> TaskState {
    let task_tickets: Vec<Option<&Ticket>> = row.tickets().map(|k| tickets.get(k)).collect();
    let row_mrs: Vec<&Mr> = row.mrs.iter().map(|&i| &mrs[i]).collect();
    let row_trees: Vec<&Tree> = row.trees.iter().map(|&i| &trees[i]).collect();

    let tickets_closed = task_tickets.iter().all(|t| t.is_some_and(Ticket::closed));
    let any_work = !task_tickets.is_empty() || !row_mrs.is_empty();
    let mrs_closed = row_mrs.iter().all(|m| !m.opened());
    let no_changes = row_trees.iter().all(|t| t.changes == Some(0));
    if any_work && tickets_closed && mrs_closed && no_changes {
        return TaskState::Finished;
    }

    let mrs_in_review = row_mrs.iter().any(|m| m.opened())
        && row_mrs
            .iter()
            .all(|m| matches!(m.mr.state(), MrState::Opened | MrState::Merged));
    if mrs_in_review && row_trees.iter().all(|t| t.clean()) {
        return TaskState::Review;
    }

    let in_progress = task_tickets
        .iter()
        .flatten()
        .any(|t| t.category == super::Category::InProgress);
    if !row_trees.is_empty() || row_mrs.iter().any(|m| m.opened()) || in_progress {
        return TaskState::Active;
    }
    TaskState::Idea
}

/// Sessions that worked in one of the task's worktrees — current ones, or ones
/// its note already lists sessions for — and are not in the note yet.
fn discover_sessions(
    row: &TaskRow,
    trees: &[Tree],
    roots: &[PathBuf],
    sessions: &HashMap<String, Session>,
) -> Vec<SessionRef> {
    let mut paths: HashSet<PathBuf> = row
        .trees
        .iter()
        .map(|&i| trees[i].wt.path.clone())
        .collect();
    paths.extend(
        row.task
            .note
            .strings("worktrees")
            .into_iter()
            .filter(|p| Path::new(p).is_absolute())
            .map(PathBuf::from),
    );
    for saved in &row.task.sessions {
        let scoped: Vec<_> = paths
            .iter()
            .filter(|p| p.file_name().is_some_and(|n| n == saved.worktree.as_str()))
            .collect();
        if Path::new(&saved.worktree).is_absolute() {
            paths.insert(saved.worktree.clone().into());
        } else if scoped.is_empty() && roots.len() == 1 {
            paths.insert(roots[0].join(&saved.worktree));
        }
    }

    let mut found: Vec<SessionRef> = sessions
        .values()
        .filter(|s| !row.task.sessions.iter().any(|known| known.id == s.id))
        .filter_map(|s| {
            let worktree = roots
                .iter()
                .flat_map(|root| {
                    s.worktrees_under(root)
                        .into_iter()
                        .map(move |name| (root.join(&name), name))
                })
                .find(|(path, _)| paths.contains(path))?
                .0
                .to_string_lossy()
                .into_owned();
            Some(SessionRef {
                id: s.id.clone(),
                worktree,
                date: s.date.clone(),
            })
        })
        .collect();
    found.sort_by(|a, b| a.date.cmp(&b.date).then_with(|| a.id.cmp(&b.id)));
    found
}

/// Agents working in `dir`: where their session last worked, else the
/// pane's cwd — agents started in the main checkout move into worktrees.
pub(super) fn agents_in(
    dir: &Path,
    agents: &[herdr::Agent],
    sessions: &HashMap<String, Session>,
) -> Vec<Agent> {
    agents
        .iter()
        .filter(|a| {
            let last_cwd = a.session(sessions).and_then(|s| s.last_cwd.as_deref());
            match last_cwd {
                Some(cwd) => Path::new(cwd).starts_with(dir),
                None => a.runs_in(dir),
            }
        })
        .map(|a| Agent::from_herdr(a, sessions))
        .collect()
}

/// Each task's `parent` note, when it is a task too; none that would make a
/// loop.
fn link_parents(rows: &mut [TaskRow]) {
    let by_name: HashMap<String, usize> = rows
        .iter()
        .enumerate()
        .map(|(i, r)| (r.task.name.trim().to_lowercase(), i))
        .collect();
    let named: Vec<Option<usize>> = rows
        .iter()
        .enumerate()
        .map(|(i, r)| {
            let parent = by_name.get(&r.task.parent.as_ref()?.trim().to_lowercase())?;
            (*parent != i).then_some(*parent)
        })
        .collect();
    for (i, row) in rows.iter_mut().enumerate() {
        // up the chain: back to itself is a loop
        let mut seen = vec![i];
        let mut at = named[i];
        while let Some(p) = at {
            if seen.contains(&p) {
                break;
            }
            seen.push(p);
            at = named[p];
        }
        row.parent = named[i].filter(|_| at.is_none());
    }
}

/// Agents of the task `task` that work in none of `trees`: those in its herdr
/// workspace `space`, and those labelled with it elsewhere (Herdr App: a task
/// without a worktree runs as a pane in the project's space).
pub(super) fn agents_outside(
    task: &str,
    space: Option<&str>,
    agents: &[herdr::Agent],
    trees: &[Tree],
    sessions: &HashMap<String, Session>,
) -> Vec<Agent> {
    agents
        .iter()
        .filter(|a| Some(a.workspace_id.as_str()) == space || a.task_label() == Some(task))
        .filter(|a| {
            !trees
                .iter()
                .flat_map(|t| &t.agents)
                .any(|t| t.pane == a.pane_id)
        })
        .map(|a| Agent::from_herdr(a, sessions))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::super::fixtures::*;
    use super::*;
    use crate::table::{Category, write_back};
    use crate::vault::note::Note;

    #[test]
    fn a_task_owns_the_agents_of_its_space_and_those_labelled_with_it_elsewhere() {
        let agent = |pane: &str, space: &str, task: Option<&str>| -> herdr::Agent {
            serde_json::from_value(serde_json::json!({
                "name": pane, "agent_status": "idle", "cwd": "/main", "pane_id": pane,
                "tab_id": "tab", "workspace_id": space, "agent_session": null,
                "berbr_task": task
            }))
            .unwrap()
        };
        let agents = [
            agent("own", "task-space", None),
            agent("labelled", "project-space", Some("demo-0")),
            agent("other-task", "project-space", Some("demo-1")),
            agent("project-shell", "project-space", None),
        ];
        let panes = |space| {
            agents_outside("demo-0", space, &agents, &[], &HashMap::new())
                .into_iter()
                .map(|a| a.pane)
                .collect::<Vec<_>>()
        };
        assert_eq!(panes(Some("task-space")), ["own", "labelled"]);
        assert_eq!(panes(None), ["labelled"]);
    }

    #[test]
    fn numbered_task_keeps_its_tree_without_live_agents_after_a_title_change() {
        let task = task_note(
            "demo-0",
            "id: demo-0\ntitle: Новое название\n",
            "2026-11-02",
        );
        assert_eq!(task.name, "demo-0");
        assert_eq!(task.title().as_deref(), Some("Новое название"));
        let table = table(
            vec![task],
            vec![],
            vec![],
            vec![tree("demo-0", "me/demo-0")],
        );
        assert_eq!(table.tasks[0].trees, vec![0]);
        assert!(
            table.tasks[0]
                .task
                .display_name()
                .contains("Новое название")
        );
        let view = crate::table::view::build(
            &table,
            &crate::table::view::Options {
                filter: "Новое название",
                ..Default::default()
            },
        );
        assert!(
            view.iter()
                .any(|node| matches!(node.kind, crate::table::view::Kind::Task(0)))
        );
    }

    #[test]
    fn worktree_joins_task_by_key_in_branch() {
        let table = table(
            vec![task("a2i", &["DEMO-1"]), task("other", &["DEMO-2"])],
            vec![],
            vec![],
            vec![
                tree("a2i-config", "demo/DEMO-1-config"),
                tree("misc", "demo/misc"),
            ],
        );
        let row = table.task_row("a2i");
        assert_eq!(row.trees, vec![table.tree_index("a2i-config")]);
        assert!(table.task_row("other").trees.is_empty());
        assert_eq!(table.other_trees, vec![table.tree_index("misc")]);
    }

    #[test]
    fn saved_sessions_keep_a_worktree_and_its_mr_with_the_task_without_live_agents() {
        for id in ["old-claude-session", "codex:old-codex-session"] {
            for with_mr in [false, true] {
                let saved_task = task_note(
                    "herdr plugin",
                    &format!("sessions: [\"{id} herdr-plugin 2026-10-28\"]"),
                    "2026-10-28",
                );
                // No live workspace, agent, or transcript; only the note remembers it.
                let table = table(
                    vec![saved_task, task("other", &[])],
                    vec![],
                    if with_mr {
                        vec![mr(10, "herdr-plugin", "Plugin support", "opened")]
                    } else {
                        vec![]
                    },
                    vec![
                        tree("herdr-plugin", "herdr-plugin"),
                        tree("herdr-plugin-old", "old"),
                    ],
                );
                let row = table.task_row("herdr plugin");
                assert_eq!(row.trees, vec![table.tree_index("herdr-plugin")]);
                assert_eq!(row.mrs, if with_mr { vec![0] } else { vec![] });
                assert_eq!(
                    row.state,
                    Some(if with_mr {
                        TaskState::Review
                    } else {
                        TaskState::Active
                    })
                );
                assert!(row.space.is_none());
                assert!(table.task_row("other").trees.is_empty());
                assert_eq!(
                    table.other_trees,
                    vec![table.tree_index("herdr-plugin-old")]
                );
                assert!(table.other_mrs.is_empty());
            }
        }
    }

    #[test]
    fn worktree_joins_task_through_an_agent_of_its_workspace() {
        let mut inputs = inputs(
            vec![task("a2i", &["DEMO-1"])],
            vec![],
            vec![],
            vec![
                tree("quick-fix", "demo/quick-fix"),
                tree("elsewhere", "demo/x"),
            ],
        );
        inputs.workspaces = vec![workspace("w1", "A2I "), workspace("w2", "other")];
        inputs.agents = vec![
            agent("fixer", "quick-fix", "w1"),
            agent("x", "elsewhere", "w2"),
        ];
        let table = assemble(inputs);
        let row = table.task_row("a2i");
        assert_eq!(row.space.as_deref(), Some("w1"));
        assert_eq!(row.trees, vec![table.tree_index("quick-fix")]);
        // a worktree in a task is not loose, key or not
        assert_eq!(table.other_trees, vec![table.tree_index("elsewhere")]);
        let fixer = &table.tree(table.tree_index("quick-fix")).agents[0];
        assert_eq!(
            (fixer.name.as_str(), fixer.status),
            ("fixer", crate::table::AgentStatus::Working)
        );
    }

    #[test]
    fn helper_inherited_space_does_not_reassign_another_tasks_worktree() {
        let mut input = inputs(
            vec![
                task("coordinator", &[]),
                task_note("owner", "worktrees: [owner]", "2026-10-01"),
            ],
            vec![],
            vec![],
            vec![tree("owner", "feature")],
        );
        input.workspaces = vec![workspace("w1", "coordinator")];
        let mut helper = agent("helper", "owner", "w1");
        helper
            .extra
            .insert("role".into(), serde_json::json!("helper"));
        input.agents = vec![helper];
        let table = assemble(input);
        assert!(table.task_row("coordinator").trees.is_empty());
        assert_eq!(
            table.task_row("owner").trees,
            vec![table.tree_index("owner")]
        );
    }

    #[test]
    fn an_agent_outside_the_worktrees_stays_with_the_task_of_its_workspace() {
        let mut inputs = inputs(
            vec![task("video", &[]), task("a2i", &["DEMO-1"])],
            vec![],
            vec![],
            vec![tree("a2i-config", "demo/DEMO-1-config")],
        );
        inputs.workspaces = vec![workspace("w1", "video"), workspace("w2", "a2i")];
        inputs.agents = vec![
            agent("research", "main", "w1"),
            agent("coder", "a2i-config", "w2"),
            agent("lost", "main", "w3"),
        ];
        let mut table = assemble(inputs);
        let names = |table: &Table, task: &str| -> Vec<String> {
            let row = table.task_row(task);
            row.agents.iter().map(|a| a.name.clone()).collect()
        };
        assert_eq!(names(&table, "video"), vec!["research"]);
        // the one in a worktree shows there, not twice
        assert!(names(&table, "a2i").is_empty());

        table.update_agents(&[agent("research", "main", "w1"), agent("next", "main", "w2")]);
        assert_eq!(names(&table, "video"), vec!["research"]);
        assert_eq!(names(&table, "a2i"), vec!["next"]);
    }

    #[test]
    fn unnamed_agents_get_the_name_of_their_worktree_or_task() {
        let mut inputs = inputs(
            vec![task("video search", &[]), task("Анализ", &["DEMO-7"])],
            vec![],
            vec![],
            vec![tree("a2i-config", "demo/DEMO-1-config")],
        );
        inputs.workspaces = vec![workspace("w1", "video search"), workspace("w2", "Анализ")];
        let unnamed = |tree: &str, space: &str, pane: &str| herdr::Agent {
            name: None,
            pane_id: format!("{space}:{pane}"),
            ..agent(pane, tree, space)
        };
        inputs.agents = vec![
            agent("a2i-config", "a2i-config", "w9"),
            unnamed("a2i-config", "w9", "p2"),
            unnamed("main", "w1", "p1"),
            unnamed("main", "w2", "p1"),
        ];
        let table = assemble(inputs);
        let tabs = |labels: &[(&str, &str)]| {
            labels
                .iter()
                .map(|(t, l)| (t.to_string(), l.to_string()))
                .collect()
        };
        assert_eq!(
            table.agent_names(&tabs(&[("w9:t", "a2i review"), ("w1:t", "1")])),
            vec![
                ("w9:p2".to_string(), "a2i-review".to_string()),
                ("w1:p1".to_string(), "video-search".to_string()),
                ("w2:p1".to_string(), "demo-7".to_string()),
            ]
        );
        assert_eq!(table.agent_names(&tabs(&[]))[0].1, "a2i-config-2");
    }

    #[test]
    fn latest_terminal_mr_recognizes_squash_merge_but_not_later_commits() {
        let mut merged = mr(11, "DEMO-1-a", "squashed", "merged");
        merged.mr = serde_json::from_value(serde_json::json!({
            "iid": 11, "source_branch": "DEMO-1-a", "title": "squashed", "state": "merged",
            "web_url": "https://gitlab/mr/11", "sha": "head-at-merge"
        }))
        .unwrap();
        let mut squashed = tree("squashed", "DEMO-1-a");
        squashed.unpushed = Some(3);
        squashed.head = Some("head-at-merge".into());
        let mut ahead = tree("ahead", "DEMO-1-a");
        ahead.unpushed = Some(4);
        ahead.head = Some("later-commit".into());
        let table = table(
            vec![],
            vec![],
            vec![mr(10, "DEMO-1-a", "old", "opened"), merged],
            vec![squashed, ahead],
        );
        for tree in &table.trees {
            assert_eq!(tree.mr, Some(table.mr_index(11)));
        }
        assert!(table.tree(table.tree_index("squashed")).finished);
        assert!(!table.tree(table.tree_index("ahead")).finished);
    }

    #[test]
    fn a_worktree_takes_the_mr_of_its_own_repo_only() {
        let mut other = tree("other", "demo/DEMO-1-x");
        other.project = Some("ai/other".to_string());
        let mut same = tree("same", "demo/DEMO-1-x");
        same.project = Some("demo/service".to_string());
        let table = table(
            vec![],
            vec![],
            vec![mr(10, "demo/DEMO-1-x", "DEMO-1 x", "opened")],
            vec![other, same],
        );
        assert_eq!(table.tree(table.tree_index("other")).mr, None);
        assert_eq!(
            table.tree(table.tree_index("same")).mr,
            Some(table.mr_index(10))
        );
    }

    #[test]
    fn mr_joins_by_key_or_by_the_branch_of_a_task_worktree() {
        let table = table(
            vec![task("a2i", &["DEMO-1"])],
            vec![],
            vec![
                mr(10, "demo/DEMO-1-a", "first", "opened"),
                mr(11, "demo/b", "DEMO-1: by title", "merged"),
                mr(12, "demo/quick-fix", "no key", "opened"),
                mr(13, "demo/unrelated", "no key either", "opened"),
            ],
            vec![
                tree("a", "demo/DEMO-1-a"),
                tree("quick-fix", "demo/quick-fix"),
            ],
        );
        // the keyless worktree is not the task's: its MR isn't either
        let row = table.task_row("a2i");
        assert_eq!(row.mrs, vec![table.mr_index(10), table.mr_index(11)]);
        assert_eq!(
            table.tree(table.tree_index("a")).mr,
            Some(table.mr_index(10))
        );
        assert_eq!(table.other_mrs, vec![table.mr_index(13)]);

        let mut inputs = inputs(
            vec![task("a2i", &["DEMO-1"])],
            vec![],
            vec![mr(12, "demo/quick-fix", "no key", "opened")],
            vec![tree("quick-fix", "demo/quick-fix")],
        );
        inputs.workspaces = vec![workspace("w1", "a2i")];
        inputs.agents = vec![agent("fixer", "quick-fix", "w1")];
        let table = assemble(inputs);
        assert_eq!(table.task_row("a2i").mrs, vec![0]);
        assert!(table.other_mrs.is_empty());
    }

    #[test]
    fn detached_ticket_is_not_rediscovered_on_owned_work() {
        let mut owner = task("a2i", &["DEMO-1"]);
        owner.note.set(
            "excluded_tickets",
            serde_yaml::to_value(["DEMO-2"]).unwrap(),
        );
        let table = table(
            vec![owner],
            vec![],
            vec![mr(10, "demo/DEMO-1-DEMO-2", "DEMO-2 change", "opened")],
            vec![tree("a", "demo/DEMO-1-DEMO-2")],
        );
        let row = table.task_row("a2i");
        assert_eq!(row.tickets().cloned().collect::<Vec<_>>(), ["DEMO-1"]);
        assert_eq!(row.trees.len(), 1);
        assert_eq!(row.mrs.len(), 1);
    }

    #[test]
    fn keys_on_a_task_s_work_are_found_tickets_unless_another_note_lists_them() {
        let mut table = table(
            vec![task("a2i", &["DEMO-1"]), task("b", &["DEMO-3"])],
            vec![],
            vec![mr(10, "demo/DEMO-1-DEMO-2", "DEMO-3 too", "opened")],
            vec![tree("a", "demo/DEMO-1-and-DEMO-4")],
        );
        // DEMO-3 is b's: the MR is b's too, but a2i does not take the key over
        assert_eq!(table.task_row("a2i").found_tickets, vec!["DEMO-4"]);
        assert!(table.task_row("b").found_tickets.is_empty());
        // DEMO-2 is on the work of both: shown in both, written into neither
        assert_eq!(table.task_row("a2i").shared_tickets, vec!["DEMO-2"]);
        assert_eq!(table.task_row("b").shared_tickets, vec!["DEMO-2"]);
        assert!(table.loose_keys().is_empty());

        write_back(&mut table);
        let tickets = |name: &str| {
            let path = &table.task_row(name).task.note.path;
            Task::from_note(Note::read(path).unwrap()).tickets
        };
        assert_eq!(tickets("a2i"), vec!["DEMO-1", "DEMO-4"]);
        assert_eq!(tickets("b"), vec!["DEMO-3"]);
    }

    #[test]
    fn loose_tickets_are_worked_on_or_assigned() {
        let mut finished = tree("old", "demo/DEMO-9-old");
        finished.unpushed = Some(0);
        let table = table(
            vec![],
            vec![
                ticket("DEMO-5", Category::InProgress, true),
                ticket("DEMO-6", Category::New, true),
                ticket("DEMO-7", Category::Done, false),
                ticket("DEMO-9", Category::Done, false),
            ],
            vec![
                mr(20, "demo/DEMO-7", "x", "opened"),
                mr(21, "demo/DEMO-9-old", "y", "merged"),
            ],
            vec![tree("five", "demo/DEMO-5-five"), finished],
        );
        assert!(table.tree(table.tree_index("old")).finished);
        // worked on first (in review after active), then nothing done
        assert_eq!(
            table.loose_keys(),
            vec!["DEMO-5", "DEMO-7", "DEMO-9", "DEMO-6"]
        );
        let states: Vec<Option<TaskState>> = table.loose.iter().map(|l| l.state).collect();
        assert_eq!(
            states,
            vec![Some(TaskState::Active), Some(TaskState::Review), None, None]
        );
    }

    fn state_of(tickets: Vec<Ticket>, mrs: Vec<Mr>, trees: Vec<Tree>, keys: &[&str]) -> TaskState {
        let table = table(vec![task("t", keys)], tickets, mrs, trees);
        table.tasks[0].state.unwrap()
    }

    #[test]
    fn derives_task_state() {
        use Category::*;
        // every ticket closed, every MR merged, nothing local
        assert_eq!(
            state_of(
                vec![ticket("DEMO-1", Done, false)],
                vec![mr(1, "DEMO-1-a", "x", "merged")],
                vec![],
                &["DEMO-1"]
            ),
            TaskState::Finished
        );
        // an open MR, the others merged, worktrees clean
        assert_eq!(
            state_of(
                vec![ticket("DEMO-1", InProgress, true)],
                vec![
                    mr(1, "DEMO-1-a", "x", "merged"),
                    mr(2, "DEMO-1-b", "y", "opened")
                ],
                vec![tree("a", "DEMO-1-b")],
                &["DEMO-1"]
            ),
            TaskState::Review
        );
        // local changes keep it active
        let mut busy = tree("a", "DEMO-1-b");
        busy.changes = Some(3);
        assert_eq!(
            state_of(
                vec![ticket("DEMO-1", New, true)],
                vec![mr(2, "DEMO-1-b", "y", "opened")],
                vec![busy],
                &["DEMO-1"]
            ),
            TaskState::Active
        );
        // a ticket in progress with nothing else
        assert_eq!(
            state_of(
                vec![ticket("DEMO-1", InProgress, true)],
                vec![],
                vec![],
                &["DEMO-1"]
            ),
            TaskState::Active
        );
        assert_eq!(
            state_of(
                vec![ticket("DEMO-1", New, true)],
                vec![],
                vec![],
                &["DEMO-1"]
            ),
            TaskState::Idea
        );
        assert_eq!(state_of(vec![], vec![], vec![], &[]), TaskState::Idea);
        // not recomputed when a service did not answer
        let mut partial = inputs(vec![task("t", &[])], vec![], vec![], vec![]);
        partial.complete = false;
        assert_eq!(assemble(partial).tasks[0].state, None);
    }

    #[test]
    fn tasks_go_by_state_then_newest_first() {
        let done = task_note("done", "done: true", "2026-10-09");
        let table = table(
            vec![
                task_note("idea-old", "state: idea", "2026-09-01"),
                done,
                task_note("active-old", "tickets: [DEMO-1]", "2026-09-01"),
                task_note("idea-new", "", "2026-10-05"),
                task_note("active-new", "tickets: [DEMO-2]", "2026-10-02"),
                task_note("review", "tickets: [DEMO-3]", "2026-08-01"),
            ],
            vec![
                ticket("DEMO-1", Category::InProgress, true),
                ticket("DEMO-2", Category::InProgress, true),
            ],
            vec![mr(1, "DEMO-3-a", "x", "opened")],
            vec![],
        );
        let names: Vec<&str> = table.tasks.iter().map(|r| r.task.name.as_str()).collect();
        assert_eq!(
            names,
            vec![
                "active-new",
                "active-old",
                "review",
                "idea-new",
                "idea-old",
                "done"
            ]
        );
    }

    #[test]
    fn discovers_sessions_held_in_task_worktrees() {
        let mut inputs = inputs(
            vec![task_note(
                "a2i",
                "tickets: [DEMO-1]\nsessions: [\"s0 gone 2026-10-01\"]",
                "2026-10-01",
            )],
            vec![],
            vec![],
            vec![tree("a", "DEMO-1-a")],
        );
        let session = |id: &str, cwd: &str| Session {
            id: id.to_string(),
            date: "2026-10-08".to_string(),
            cwds: vec![(format!("{ROOT}/{cwd}"), 1)],
            first_cwd: None,
            last_cwd: None,
            modified: 0,
            created_ms: 0,
        };
        for s in [
            session("s0", "gone"),
            session("s1", "a/sub"),
            session("s2", "gone"),
            session("s3", "b"),
        ] {
            inputs.sessions.insert(s.id.clone(), s);
        }
        let table = assemble(inputs);
        let found: Vec<(&str, &str)> = table.tasks[0]
            .new_sessions
            .iter()
            .map(|s| (s.id.as_str(), s.worktree.as_str()))
            .collect();
        // in a current worktree, or in one the note already has sessions of
        assert_eq!(
            found,
            vec![
                ("s1", "/r/.claude/worktrees/a"),
                ("s2", "/r/.claude/worktrees/gone")
            ]
        );
    }

    #[test]
    fn finished_worktrees_keep_their_task_and_discovered_sessions() {
        for state in ["merged", "closed"] {
            let mut input = inputs(
                vec![task("demo", &["DEMO-1"])],
                vec![],
                vec![mr(1, "DEMO-1-done", "Demo change", state)],
                vec![tree("done", "DEMO-1-done")],
            );
            input.sessions.insert(
                "codex:demo".into(),
                Session {
                    id: "codex:demo".into(),
                    date: "2026-10-30".into(),
                    cwds: vec![(format!("{ROOT}/done"), 1)],
                    first_cwd: None,
                    last_cwd: None,
                    modified: 1,
                    created_ms: 0,
                },
            );
            let table = assemble(input);
            assert!(table.trees[0].finished);
            assert_eq!(table.tasks[0].trees, vec![0]);
            assert_eq!(table.tasks[0].new_sessions[0].id, "codex:demo");
            assert_eq!(
                table.tasks[0].new_sessions[0].worktree,
                "/r/.claude/worktrees/done"
            );
        }
    }

    #[test]
    fn write_back_updates_managed_keys_only() {
        let mut inputs = inputs(
            vec![task_note(
                "a2i",
                "tickets: [\"[[DEMO-1]]\"]\ntags: [x]\nstate: idea\nsessions: [\"s0 a 2026-10-01\"]",
                "2026-10-01",
            )],
            vec![ticket("DEMO-1", Category::InProgress, true)],
            vec![],
            vec![tree("a", "demo/DEMO-1-DEMO-2")],
        );
        inputs.sessions.insert(
            "s1".to_string(),
            Session {
                id: "s1".to_string(),
                date: "2026-10-08".to_string(),
                cwds: vec![(format!("{ROOT}/a"), 1)],
                first_cwd: None,
                last_cwd: None,
                modified: 0,
                created_ms: 0,
            },
        );
        let mut table = assemble(inputs);
        let path = table.tasks[0].task.note.path.clone();
        assert_eq!(write_back(&mut table), vec!["a2i"]);

        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("tags: [x]"), "{text}");
        let task = Task::from_note(Note::read(&path).unwrap());
        assert_eq!(task.state, Some(TaskState::Active));
        assert_eq!(task.note.strings("tickets"), vec!["[[DEMO-1]]", "DEMO-2"]);
        let sessions: Vec<String> = task.sessions.iter().map(|s| s.entry()).collect();
        assert_eq!(
            sessions,
            vec!["s0 a 2026-10-01", "s1 /r/.claude/worktrees/a 2026-10-08"]
        );
        // the table now matches the note: nothing more to write
        assert!(write_back(&mut table).is_empty());
    }
}

#[cfg(test)]
mod naming_tests {
    use super::*;
    use crate::table::fixtures::*;
    use crate::vault::task::task_space_matches;

    #[test]
    fn snapshot_matches_title_id_and_legacy_space_labels() {
        for label in [" DEMO-0 ", " проверить PARSER "] {
            let task = task_note(
                "demo-0",
                "id: demo-0\ntitle: Проверить Parser",
                "2026-11-01",
            );
            assert!(task_space_matches(&task, label));
            assert!(!task_space_matches(&task, "another"));
            let mut input = inputs(vec![task], vec![], vec![], vec![]);
            input.workspaces = vec![workspace("task-space", label)];
            let table = assemble(input);
            assert_eq!(table.tasks[0].space.as_deref(), Some("task-space"));
        }
        let legacy = task_note("Legacy title", "", "2026-11-01");
        assert!(task_space_matches(&legacy, " legacy TITLE "));
    }

    #[test]
    fn saved_title_slug_stays_attached_after_rename_without_agents_or_sessions() {
        let task = task_note(
            "demo-0",
            "id: demo-0\ntitle: New title\nworktrees: [old-title]",
            "2026-11-01",
        );
        let table = table(
            vec![task],
            vec![],
            vec![],
            vec![tree("old-title", "dev/old-title")],
        );
        assert_eq!(table.tasks[0].trees, vec![0]);
    }
}

#[cfg(test)]
mod regressions {
    use super::*;
    use crate::table::fixtures::*;
    #[test]
    fn space_identity_must_win_over_title_collision() {
        let tasks = vec![
            task_note("demo-0", "id: demo-0\ntitle: Shared", "2026-11-01"),
            task_note("demo-1", "id: demo-1\ntitle: Shared", "2026-11-01"),
        ];
        let mut data = inputs(tasks, vec![], vec![], vec![]);
        data.workspaces = vec![
            workspace("space-zero", "Shared"),
            workspace("space-one", "demo-1"),
        ];
        let table = assemble(data);
        assert_eq!(table.task_row("demo-1").space.as_deref(), Some("space-one"));
    }
    #[test]
    fn task_mrs_must_be_scoped_to_repository() {
        let mut wt = tree("work", "same-branch");
        wt.project = Some("demo/alpha".into());
        let mut own = mr(1, "same-branch", "alpha", "merged");
        own.project = "demo/alpha".into();
        let mut other = mr(2, "same-branch", "DEMO-99 beta", "opened");
        other.project = "demo/beta".into();
        let table = table(
            vec![task_note("demo-0", "worktrees: [work]", "2026-11-01")],
            vec![],
            vec![own, other],
            vec![wt],
        );
        assert_eq!(
            table.task_row("demo-0").mrs,
            vec![0],
            "other repository MR and ticket are attached to this task"
        );
    }
    #[test]
    fn saved_tree_name_must_not_claim_another_repo() {
        let mut a = tree("work", "alpha");
        a.repo = "/demo/alpha".into();
        a.wt.path = "/demo/alpha/.claude/worktrees/work".into();
        let mut b = tree("work", "beta");
        b.repo = "/demo/beta".into();
        b.wt.path = "/demo/beta/.claude/worktrees/work".into();
        let table = table(
            vec![task_note("demo-0", "worktrees: [work]", "2026-11-01")],
            vec![],
            vec![],
            vec![a, b],
        );
        assert!(
            table.task_row("demo-0").trees.is_empty(),
            "ambiguous bare worktree basename must not claim any repository"
        );
    }
}

#[cfg(test)]
mod scoped_identity_tests {
    use super::*;
    use crate::table::fixtures::*;

    #[test]
    fn duplicate_titles_are_refused_but_a_task_id_space_wins() {
        let tasks = vec![
            task_note("demo-0", "title: Shared", "2026-11-01"),
            task_note("demo-1", "title: Shared", "2026-11-01"),
        ];
        let mut data = inputs(tasks, vec![], vec![], vec![]);
        data.workspaces = vec![workspace("s0", "Shared")];
        let table = assemble(data);
        assert!(table.tasks.iter().all(|r| r.space.is_none()));
        assert_eq!(table.warnings.len(), 2);
        let task = task_note("demo-1", "title: Shared", "2026-11-01");
        let spaces = vec![workspace("s0", "Shared"), workspace("s1", "Shared")];
        assert!(crate::vault::task::task_space(&task, &spaces).is_err());
    }

    #[test]
    fn scoped_paths_and_session_discovery_stay_in_the_owning_repository() {
        let mut a = tree("work", "alpha");
        a.repo = "/home/dev/alpha".into();
        a.wt.path = a.repo.join(".claude/worktrees/work");
        let mut b = tree("work", "beta");
        b.repo = "/home/dev/beta".into();
        b.wt.path = b.repo.join(".claude/worktrees/work");
        let task = task_note(
            "demo-0",
            "worktrees: [/home/dev/alpha/.claude/worktrees/work]",
            "2026-11-01",
        );
        let paths = [a.wt.path.clone(), b.wt.path.clone()];
        let mut data = inputs(vec![task], vec![], vec![], vec![a, b]);
        data.roots = paths.iter().map(|p| p.parent().unwrap().into()).collect();
        for (id, path) in ["own", "foreign"].into_iter().zip(paths) {
            data.sessions.insert(
                id.into(),
                Session {
                    id: id.into(),
                    date: "2026-11-01".into(),
                    cwds: vec![(path.to_string_lossy().into_owned(), 1)],
                    first_cwd: None,
                    last_cwd: None,
                    modified: 0,
                    created_ms: 0,
                },
            );
        }
        let table = assemble(data);
        let row = table.task_row("demo-0");
        assert_eq!(row.trees, [0]);
        assert_eq!(row.new_sessions.len(), 1);
        assert_eq!(row.new_sessions[0].id, "own");
    }
}

#[cfg(test)]
mod github_tests {
    use super::*;
    use crate::table::fixtures::{mr, table, task, task_note, ticket, tree};
    use crate::table::{Category, view};

    fn pull(n: u64, target: &str, head: &str, key: &str, state: &str) -> Mr {
        let mut m = mr(n, "same", "Synthetic pull", state);
        m.project = format!("github.com/{target}");
        m.mr.github = true;
        m.mr.head_repo = Some(format!("github.com/{head}"));
        m.keys = if key.is_empty() {
            vec![]
        } else {
            vec![key.into()]
        };
        m
    }

    #[test]
    fn issue_numbers_branches_and_fork_pull_numbers_never_cross_repositories() {
        let key_a = "github.com/owner/one#1";
        let key_b = "github.com/owner/two#1";
        let mut a = tree("a", "same");
        a.project = Some("github.com/owner/one".into());
        let mut b = tree("b", "same");
        b.project = Some("github.com/owner/two".into());
        let mut fork = tree("fork", "same");
        fork.project = Some("github.com/fork/one".into());
        let table = table(
            vec![task("first", &[key_a]), task("second", &[key_b])],
            vec![],
            vec![
                pull(7, "owner/one", "owner/one", key_a, "opened"),
                pull(7, "owner/two", "owner/two", key_b, "opened"),
                pull(3, "owner/one", "fork/one", key_a, "opened"),
            ],
            vec![a, b, fork],
        );
        assert_eq!(table.trees[0].mr, Some(0));
        assert_eq!(table.trees[1].mr, Some(1));
        assert_eq!(table.trees[2].mr, Some(2));
        assert_eq!(table.task_row("first").mrs, [0, 2]);
        assert_eq!(table.task_row("second").mrs, [1]);
        assert!(table.conflicts.is_empty());
        let rows = view::build(
            &table,
            &view::Options {
                all: true,
                ..Default::default()
            },
        );
        fn ids(rows: &[view::Node]) -> Vec<String> {
            rows.iter()
                .flat_map(|n| std::iter::once(n.id.clone()).chain(ids(&n.children)))
                .collect()
        }
        let ids = ids(&rows);
        assert!(ids.contains(&"mr:github.com/owner/one#7".into()));
        assert!(ids.contains(&"mr:github.com/owner/two#7".into()));
    }

    #[test]
    fn task_without_issue_keeps_fork_pull_and_terminal_state_via_saved_checkout() {
        let note = task_note(
            "local",
            "worktrees: [/r/.claude/worktrees/fork]",
            "2026-11-01",
        );
        let mut fork = tree("fork", "same");
        fork.project = Some("github.com/fork/one".into());
        let table = table(
            vec![note],
            vec![],
            vec![pull(3, "owner/one", "fork/one", "", "merged")],
            vec![fork],
        );
        assert_eq!(table.task_row("local").mrs, [0]);
        assert_eq!(table.task_row("local").trees, [0]);
        assert!(table.trees[0].finished);
    }

    #[test]
    fn unassigned_open_github_issues_are_available_in_the_picker() {
        let key = "github.com/owner/one#1";
        let table = table(
            vec![],
            vec![ticket(key, Category::New, false)],
            vec![],
            vec![],
        );
        assert_eq!(table.loose.len(), 1);
        let nodes = view::build(
            &table,
            &view::Options {
                all: true,
                active_loose: true,
                ..Default::default()
            },
        );
        assert!(nodes.iter().any(|n| matches!(n.kind, view::Kind::Loose(_))));
    }
}
