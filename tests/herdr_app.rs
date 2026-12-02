#![cfg(unix)]
mod common;
use serde_json::Value;
use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::PathBuf,
    process::{Command, Output},
};

struct Fixture {
    root: PathBuf,
}
impl Fixture {
    fn git(&self, path: &std::path::Path, args: &[&str]) -> String {
        let out = Command::new("git")
            .arg("-C")
            .arg(path)
            .args([
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.invalid",
                "-c",
                "commit.gpgsign=false",
            ])
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap().trim().to_string()
    }
    fn new() -> Self {
        let root = common::temp_dir("berbr-app");
        for path in ["bin", "vault/tasks", "repo", "home"] {
            fs::create_dir_all(root.join(path)).unwrap();
        }
        let root = root.canonicalize().unwrap();
        let git = |args: &[&str]| {
            assert!(
                Command::new("git")
                    .arg("-C")
                    .arg(root.join("repo"))
                    .args(args)
                    .status()
                    .unwrap()
                    .success()
            )
        };
        git(&["init", "-q"]);
        git(&[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "--allow-empty",
            "-qm",
            "fixture",
        ]);
        fs::write(root.join("config.toml"),format!("[vault]\npath = {:?}\n[[project]]\nname = \"test\"\ntask_dirs = [\"tasks\"]\n[[project.repo]]\npath = {:?}\n",root.join("vault"),root.join("repo"))).unwrap();
        fs::write(
            root.join("vault/tasks/test-0.md"),
            "---\nid: test-0\ntitle: 'Task \"quotes\"'\n---\nDescription with Unicode: задача\n",
        )
        .unwrap();
        let script = r#"#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
r=Path(os.environ['BERBR_TEST_ROOT']); kind=Path(sys.argv[0]).name; a=sys.argv[1:]
with (r/'calls.jsonl').open('a') as f: f.write(json.dumps([kind,a])+'\n')
if kind=='herdr-app':
 if a==['status']: out={'space':'sp-caller','tab':'tb-caller','focused_pane':'p-caller'}
 elif a==['ls']:
  if os.environ.get('BERBR_TEST_DOWN'): sys.exit(1)
  out={'spaces':[{'id':'sp-local','name':os.environ.get('BERBR_TEST_SPACE_NAME','test-0'),'machine':None,'tabs':[{'id':'tb-local','name':'local','terminals':[{'terminal':'t1','pane':'p1','app':'codex','status':'idle'}]}]}, {'id':'prod/sp-remote','name':'remote','machine':'prod','tabs':[{'id':'prod/tb-remote','terminals':[{'terminal':'prod/t2','app':'codex','status':'working'}]}]}]}
 elif a[:2]==['do','space.new']: out={'space':'sp-created','tab':'tb-created','terminal':'t7'}
 elif a[:2]==['do','tab.new']: out={'tab':'tb-created','terminal':'t7'}
 elif a[:2]==['do','pane.split']: out={'terminal':'t7'}
 elif a[:2]==['do','space.select'] and os.environ.get('BERBR_TEST_RESTORE_FAIL'):
  print('restore denied',file=sys.stderr);sys.exit(1)
 else: out={'ok':True}
else:
 if a[:1]==['label'] and os.environ.get('BERBR_TEST_LABEL_FAIL'):
  print('fixture label failure',file=sys.stderr);sys.exit(1)
 if a[:1]==['ls'] and os.environ.get('BERBR_TEST_CHILD_CWD'):
  out={'terminals':[{'address':'child','parent':'t1','state':'live','agent':'codex','status':'working'}]}
 elif a[:1]==['get']:
  busy=os.environ.get('BERBR_TEST_BUSY') and a[1]=='t7'
  starting=False
  if os.environ.get('BERBR_TEST_STARTING') and a[1]=='t7':
   count=r/'ready-count'; n=int(count.read_text()) if count.exists() else 0; count.write_text(str(n+1)); starting=n==0
  out={'address':a[1],'cwd':os.environ.get('BERBR_TEST_AGENT_CWD',str(r/'repo')),'foreground':None if starting else {'name':'codex' if busy else 'zsh','cwd':os.environ.get('BERBR_TEST_AGENT_CWD',str(r/'repo'))},'labels':{},'status':'working' if busy else None}
  if a[1]=='child' and os.environ.get('BERBR_TEST_CHILD_CWD'):
   out.update({'cwd':os.environ['BERBR_TEST_CHILD_CWD'],'foreground':{'name':'codex','cwd':os.environ['BERBR_TEST_CHILD_CWD']},'parent':'t1'})
 else: out={}
print(json.dumps(out))
"#;
        for bin in ["herdr-app", "hc"] {
            let path = root.join("bin").join(bin);
            fs::write(&path, script).unwrap();
            fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
        }
        Self { root }
    }
    fn command(&self) -> Command {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_berbr"));
        cmd.current_dir(self.root.join("repo"))
            .env(
                "PATH",
                format!(
                    "{}:{}",
                    self.root.join("bin").display(),
                    std::env::var("PATH").unwrap()
                ),
            )
            .env("HOME", self.root.join("home"))
            .env("BERBR_HOME", self.root.join("home/.berbr"))
            .env("XDG_CACHE_HOME", self.root.join("cache"))
            .env("BERBR_CONFIG", self.root.join("config.toml"))
            .env("BERBR_BACKEND", "herdr-app")
            .env("BERBR_TEST_ROOT", &self.root)
            .env("CLAUDE_CONFIG_DIR", self.root.join("claude"))
            .env("CODEX_HOME", self.root.join("codex"))
            .env_remove("HERDR_PLUGIN_CONTEXT_JSON");
        cmd
    }
    fn calls(&self) -> Vec<Value> {
        fs::read_to_string(self.root.join("calls.jsonl"))
            .unwrap()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}
fn success(out: Output) -> Value {
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    serde_json::from_slice(&out.stdout).unwrap()
}

#[test]
fn task_artifacts_list_any_files_and_folders_and_survive_renaming_and_closing() {
    let f = Fixture::new();
    let root = f.root.join("home/.berbr/projects/test/artifacts/test-0");
    let before = fs::read(f.root.join("vault/tasks/test-0.md")).unwrap();
    let list = success(
        f.command()
            .args(["artifacts", "test-0", "--list"])
            .output()
            .unwrap(),
    );
    assert_eq!(list["path"], root.to_str().unwrap());
    assert_eq!(list["entries"], serde_json::json!([]));
    fs::create_dir(root.join("folder with spaces")).unwrap();
    for name in [
        "plan.md",
        "page.html",
        "data.csv",
        "script.sh",
        "unknown.xyz",
        ".hidden",
    ] {
        fs::write(root.join(name), "content").unwrap();
    }
    fs::write(root.join("folder with spaces/данные.csv"), "a,b").unwrap();
    let list = success(
        f.command()
            .args(["artifacts", "test-0", "--list"])
            .output()
            .unwrap(),
    );
    assert_eq!(list["entries"].as_array().unwrap().len(), 7);
    assert_eq!(list["entries"][0]["kind"], "directory");
    let nested = success(
        f.command()
            .args([
                "artifacts",
                "test-0",
                "--list",
                "--directory",
                "folder with spaces",
            ])
            .output()
            .unwrap(),
    );
    assert_eq!(
        nested["entries"][0]["relative"],
        "folder with spaces/данные.csv"
    );
    assert_eq!(
        fs::read(f.root.join("vault/tasks/test-0.md")).unwrap(),
        before
    );
    for directory in ["../", root.to_str().unwrap()] {
        assert!(
            !f.command()
                .args(["artifacts", "test-0", "--list", "--directory", directory])
                .output()
                .unwrap()
                .status
                .success()
        );
    }
    success(
        f.command()
            .args(["task", "update", "test-0", "--title", "A different title"])
            .output()
            .unwrap(),
    );
    // The normal close operation moves the note to done/. Artifact identity
    // must depend on neither its title nor its note's current directory.
    let note = f.root.join("vault/tasks/test-0.md");
    let text = fs::read_to_string(&note)
        .unwrap()
        .replace("id: test-0", "id: test-0\ndone: true");
    fs::create_dir(f.root.join("vault/tasks/done")).unwrap();
    fs::write(f.root.join("vault/tasks/done/test-0.md"), text).unwrap();
    fs::remove_file(note).unwrap();
    let out = f.command().args(["artifacts", "test-0"]).output().unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(
        String::from_utf8(out.stdout).unwrap().trim(),
        root.to_str().unwrap()
    );
    assert!(root.join("plan.md").exists());
}

#[test]
fn artifact_paths_in_snapshots_are_read_only_and_project_scoped() {
    let f = Fixture::new();
    let snapshot = success(
        f.command()
            .args(["app-snapshot", "--cached"])
            .output()
            .unwrap(),
    );
    fn task(rows: &[Value]) -> &Value {
        for row in rows {
            if row["kind"] == "task" {
                return row;
            }
            if row["children"]
                .as_array()
                .is_some_and(|rows| !rows.is_empty())
            {
                return task(row["children"].as_array().unwrap());
            }
        }
        panic!("no task");
    }
    let expected = f.root.join("home/.berbr/projects/test/artifacts/test-0");
    assert_eq!(
        task(snapshot["rows"].as_array().unwrap())["artifacts"],
        expected.to_str().unwrap()
    );
    assert!(!expected.exists());
    let config = f.root.join("config.toml");
    let mut text = fs::read_to_string(&config).unwrap();
    text.push_str("\n[[project]]\nname = 'other'\ntask_dirs = ['tasks']\n");
    fs::write(config, text).unwrap();
    let other = success(
        f.command()
            .args(["-p", "other", "artifacts", "test-0", "--list"])
            .output()
            .unwrap(),
    );
    assert_eq!(
        other["path"],
        f.root
            .join("home/.berbr/projects/other/artifacts/test-0")
            .to_str()
            .unwrap()
    );
    assert!(!expected.exists());
}

#[test]
fn agents_in_different_worktrees_resolve_one_shared_artifact_folder() {
    let f = Fixture::new();
    let repo = f.root.join("repo");
    let trees = [
        repo.join(".herdr/worktrees/first"),
        repo.join(".herdr/worktrees/second"),
    ];
    for (i, tree) in trees.iter().enumerate() {
        f.git(
            &repo,
            &[
                "worktree",
                "add",
                "-qb",
                &format!("tree-{i}"),
                tree.to_str().unwrap(),
            ],
        );
        fs::create_dir(tree.join("subdir")).unwrap();
    }
    fs::write(
        f.root.join("vault/tasks/test-0.md"),
        format!(
            "---\nid: test-0\nworktrees: [{:?}, {:?}]\n---\nContext\n",
            trees[0], trees[1]
        ),
    )
    .unwrap();
    let first = success(
        f.command()
            .current_dir(trees[0].join("subdir"))
            .args(["artifacts", "--list"])
            .output()
            .unwrap(),
    );
    let root = PathBuf::from(first["path"].as_str().unwrap());
    fs::write(root.join("plan.md"), "Shared plan").unwrap();
    let second = success(
        f.command()
            .current_dir(&trees[1])
            .args(["artifacts", "--list"])
            .output()
            .unwrap(),
    );
    assert_eq!(first["path"], second["path"]);
    assert_eq!(second["entries"][0]["name"], "plan.md");
    fs::write(
        f.root.join("vault/tasks/other.md"),
        "---\nid: other\n---\nOther task\n",
    )
    .unwrap();
    let other = success(
        f.command()
            .args(["artifacts", "other", "--list"])
            .output()
            .unwrap(),
    );
    assert_ne!(first["path"], other["path"]);
    assert_eq!(other["entries"], serde_json::json!([]));
    // Both context tools must refuse conflicting explicit bindings.
    fs::write(
        f.root.join("vault/tasks/other.md"),
        format!("---\nid: other\nworktrees: [{:?}]\n---\n", trees[0]),
    )
    .unwrap();
    let out = f
        .command()
        .current_dir(&trees[0])
        .args(["artifacts"])
        .output()
        .unwrap();
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("belongs to several tasks"));
}

#[test]
fn artifacts_reject_symlinks_in_every_managed_namespace_component() {
    use std::os::unix::fs::symlink;
    for relative in [
        "projects",
        "projects/test",
        "projects/test/artifacts",
        "projects/test/artifacts/test-0",
    ] {
        let f = Fixture::new();
        let home = f.root.join("home/.berbr");
        let link = home.join(relative);
        fs::create_dir_all(link.parent().unwrap()).unwrap();
        let foreign = f.root.join("foreign");
        fs::create_dir(&foreign).unwrap();
        fs::write(foreign.join("keep.txt"), "Other task").unwrap();
        symlink(&foreign, &link).unwrap();
        let out = f
            .command()
            .args(["artifacts", "test-0", "--list"])
            .output()
            .unwrap();
        assert!(!out.status.success(), "accepted symlink: {relative}");
        assert!(String::from_utf8_lossy(&out.stderr).contains("symlink"));
        assert!(link.symlink_metadata().unwrap().is_symlink());
        assert_eq!(fs::read_dir(foreign).unwrap().count(), 1);
    }
}

#[test]
fn artifacts_support_long_legacy_names_without_colliding() {
    let f = Fixture::new();
    let mut paths = Vec::new();
    for suffix in ["a", "b"] {
        let name = format!("{}{suffix}", "я".repeat(120));
        fs::write(
            f.root.join("vault/tasks").join(format!("{name}.md")),
            "---\n---\nLegacy\n",
        )
        .unwrap();
        let result = success(
            f.command()
                .args(["artifacts", &name, "--list"])
                .output()
                .unwrap(),
        );
        let path = PathBuf::from(result["path"].as_str().unwrap());
        assert!(path.is_dir());
        assert!(path.file_name().unwrap().to_str().unwrap().len() <= 200);
        paths.push(path);
    }
    assert_ne!(paths[0], paths[1]);
    fs::write(paths[0].join("private.txt"), "First task").unwrap();
    assert_eq!(fs::read_dir(&paths[1]).unwrap().count(), 0);
}

#[test]
fn native_snapshot_preserves_notes_and_never_queries_remote_machines() {
    let f = Fixture::new();
    let path = f.root.join("vault/tasks/test-0.md");
    let before = fs::read(&path).unwrap();
    let data = success(
        f.command()
            .args(["app-snapshot", "--cached"])
            .output()
            .unwrap(),
    );
    assert_eq!(data["version"], 3);
    assert!(data.to_string().contains("задача"));
    assert_eq!(fs::read(path).unwrap(), before);
    assert!(f.calls().iter().any(|c| c[0] == "hc" && c[1][0] == "get"));
    assert!(!f.calls().iter().any(|c| c.to_string().contains("prod/")));
}

fn find_tree(value: &Value) -> &Value {
    if value.get("kind").is_some_and(|kind| kind == "tree") {
        return value;
    }
    value
        .as_array()
        .or_else(|| value["children"].as_array())
        .into_iter()
        .flatten()
        .find_map(|child| {
            let tree = find_tree(child);
            (!tree.is_null()).then_some(tree)
        })
        .unwrap_or(&Value::Null)
}

#[test]
fn snapshot_diff_uses_merge_base_and_includes_committed_staged_and_unstaged_changes() {
    let f = Fixture::new();
    let repo = f.root.join("repo");
    f.git(&repo, &["branch", "-M", "main"]);
    fs::write(repo.join("file"), "one\ntwo\n").unwrap();
    f.git(&repo, &["add", "file"]);
    f.git(&repo, &["commit", "-qm", "base"]);
    let tree = repo.join(".claude/worktrees/work");
    f.git(
        &repo,
        &[
            "worktree",
            "add",
            "-qb",
            "TEST-1-work",
            tree.to_str().unwrap(),
        ],
    );
    fs::write(
        f.root.join("vault/tasks/test-0.md"),
        "---\nid: test-0\ntickets: [TEST-1]\n---\n",
    )
    .unwrap();
    let snapshot = || {
        success(
            f.command()
                .args(["app-snapshot", "--cached"])
                .output()
                .unwrap(),
        )
    };
    let data = snapshot();
    assert_eq!(find_tree(&data["rows"][0])["diff"], Value::Null);
    // The configured local fallback works without origin/HEAD.
    let config = f.root.join("config.toml");
    fs::write(
        &config,
        format!(
            "{}\nmain_branch = \"main\"\n",
            fs::read_to_string(&config).unwrap()
        ),
    )
    .unwrap();
    assert_eq!(
        find_tree(&snapshot()["rows"][0])["diff"],
        serde_json::json!({"adds":0,"dels":0,"files":0})
    );
    fs::write(tree.join("file"), "one\ntwo\nthree\n").unwrap();
    fs::write(tree.join("committed"), "commit\n").unwrap();
    f.git(&tree, &["add", "file", "committed"]);
    f.git(&tree, &["commit", "-qm", "branch work"]);
    fs::write(tree.join("staged"), "stage\n").unwrap();
    f.git(&tree, &["add", "staged"]);
    fs::write(tree.join("file"), "two\nthree\n").unwrap();
    fs::write(repo.join("upstream"), "upstream\n").unwrap();
    f.git(&repo, &["add", "upstream"]);
    f.git(&repo, &["commit", "-qm", "default advanced"]);
    f.git(&repo, &["update-ref", "refs/remotes/origin/main", "HEAD"]);
    f.git(
        &repo,
        &[
            "symbolic-ref",
            "refs/remotes/origin/HEAD",
            "refs/remotes/origin/main",
        ],
    );
    // origin/HEAD takes precedence over an invalid configured fallback.
    fs::write(
        &config,
        fs::read_to_string(&config)
            .unwrap()
            .replace("main_branch = \"main\"", "main_branch = \"missing\""),
    )
    .unwrap();
    assert_eq!(
        find_tree(&snapshot()["rows"][0])["diff"],
        serde_json::json!({"adds":3,"dels":1,"files":3})
    );
    f.git(&tree, &["checkout", "--detach"]);
    let data = snapshot();
    let detached = find_tree(&data["rows"]);
    assert_eq!(detached["kind"], "tree");
    assert_eq!(detached["diff"], Value::Null);
}

#[test]
fn add_existing_key_creates_named_worktree_without_prompts_or_focus() {
    for kind in ["codex", "claude"] {
        let f = Fixture::new();
        let repo = f.root.join("repo");
        let caller = repo.join(".claude/worktrees/caller");
        f.git(
            &repo,
            &[
                "worktree",
                "add",
                "-qb",
                "TEST-1-caller",
                caller.to_str().unwrap(),
            ],
        );
        let note = f.root.join("vault/tasks/test-0.md");
        fs::write(
            &note,
            "---\nid: test-0\ntickets: [TEST-1]\n---\nKeep context\n",
        )
        .unwrap();
        let before = fs::read(&note).unwrap();
        let out = f
            .command()
            .current_dir(&caller)
            .env_remove("HERDR_WORKSPACE_ID")
            .args([
                "add",
                "TEST-1",
                "--name",
                "followup",
                "--description",
                "Do the followup",
                "--agent",
                kind,
            ])
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        let tree = repo.join(".herdr/worktrees/followup");
        assert!(tree.is_dir());
        assert_eq!(
            f.git(&tree, &["branch", "--show-current"]),
            "TEST-1-followup"
        );
        let output = String::from_utf8(out.stdout).unwrap();
        assert_eq!(output.lines().count(), 1);
        assert!(output.contains(tree.to_str().unwrap()));
        assert!(output.contains("tab: tb-created; terminal: t7"));
        assert_eq!(fs::read(&note).unwrap(), before);
        let calls = f.calls();
        assert!(
            calls
                .iter()
                .any(|c| c[1][1] == "tab.new" && c[1][2].as_str().unwrap().contains("sp-local"))
        );
        assert!(
            !calls.iter().any(
                |c| c[1][1] == "tab.select" && c[1][2].as_str().unwrap().contains("tb-created")
            )
        );
        let send = calls
            .iter()
            .find(|c| c[0] == "hc" && c[1][0] == "send")
            .unwrap();
        assert!(send[1][2].as_str().unwrap().contains(kind));
        assert!(
            send[1][2]
                .as_str()
                .unwrap()
                .contains("work on the task description")
        );
        let error = f
            .command()
            .args(["add", "test-0", "TEST-1"])
            .output()
            .unwrap();
        assert!(!error.status.success());
        assert!(error.stdout.is_empty());
        let error = String::from_utf8(error.stderr).unwrap();
        assert_eq!(error.lines().count(), 1);
        assert!(error.contains("--name") && error.contains("--in"));
        let reuse = f
            .command()
            .args(["add", "test-0", "TEST-1", "--in", "followup"])
            .output()
            .unwrap();
        assert!(
            reuse.status.success(),
            "{}",
            String::from_utf8_lossy(&reuse.stderr)
        );
        for args in [
            vec!["add", "test-0", "--in", "followup"],
            vec!["add", "--in", "followup"],
        ] {
            let calls_before = f.calls().len();
            let reuse = f
                .command()
                .current_dir(&tree)
                .env_remove("HERDR_WORKSPACE_ID")
                .args(args)
                .args(["--agent", kind])
                .output()
                .unwrap();
            assert!(
                reuse.status.success(),
                "{}",
                String::from_utf8_lossy(&reuse.stderr)
            );
            assert_eq!(fs::read(&note).unwrap(), before);
            let git_dir = f.git(&tree, &["rev-parse", "--absolute-git-dir"]);
            let brief = fs::read_to_string(PathBuf::from(git_dir).join("task.md")).unwrap();
            assert!(brief.contains(note.to_str().unwrap()));
            assert!(brief.contains("Other tickets of the task: TEST-1."));
            assert!(brief.contains("See the task note."));
            let calls = f.calls();
            let added = &calls[calls_before..];
            assert!(added.iter().any(|c| c[1][1] == "tab.new"));
            assert!(!added.iter().any(
                |c| c[1][1] == "tab.select" && c[1][2].as_str().unwrap().contains("tb-created")
            ));
            let send = added
                .iter()
                .find(|c| c[0] == "hc" && c[1][0] == "send")
                .unwrap();
            let command = send[1][2].as_str().unwrap();
            assert!(command.contains(kind));
            assert!(!command.contains("--resume") && !command.contains("--continue"));
        }
        for args in [vec!["add"], vec!["add", "test-0"]] {
            let error = f.command().args(args).output().unwrap();
            assert!(!error.status.success());
            let error = String::from_utf8_lossy(&error.stderr);
            assert!(error.contains("berbr add") && error.contains("--name"));
        }
        // Missing current context must return an error instead of opening a picker.
        let error = f
            .command()
            .env_remove("HERDR_WORKSPACE_ID")
            .args(["add", "TEST-1", "--name", "another"])
            .output()
            .unwrap();
        assert!(!error.status.success());
        assert!(String::from_utf8_lossy(&error.stderr).contains("pass its ID explicitly"));
    }
}

#[test]
fn add_reports_checkout_and_launch_failures_to_the_caller() {
    let f = Fixture::new();
    let note = f.root.join("vault/tasks/test-0.md");
    fs::write(&note, "---\nid: test-0\ntickets: [TEST-1]\n---\n").unwrap();
    f.git(&f.root.join("repo"), &["branch", "TEST-1-collision"]);
    // This branch is already checked out elsewhere, so checkout must fail here.
    let other = f.root.join("elsewhere");
    f.git(
        &f.root.join("repo"),
        &[
            "worktree",
            "add",
            other.to_str().unwrap(),
            "TEST-1-collision",
        ],
    );
    let out = f
        .command()
        .args(["add", "test-0", "TEST-1", "--name", "collision"])
        .output()
        .unwrap();
    assert!(!out.status.success());
    assert!(out.stdout.is_empty());
    assert_eq!(String::from_utf8_lossy(&out.stderr).lines().count(), 1);
    let out = f
        .command()
        .env("BERBR_TEST_BUSY", "1")
        .args(["add", "test-0", "TEST-1", "--name", "busy"])
        .output()
        .unwrap();
    assert!(!out.status.success());
    assert!(out.stdout.is_empty());
    assert!(String::from_utf8_lossy(&out.stderr).contains("not an available shell"));
    let error = String::from_utf8_lossy(&out.stderr);
    assert!(error.contains(f.root.join("repo/.herdr/worktrees/busy").to_str().unwrap()));
    assert!(error.contains("tb-created") && error.contains("t7"));
    let out = f
        .command()
        .env("BERBR_TEST_RESTORE_FAIL", "1")
        .args(["add", "test-0", "--name", "restore-failure", "--bg"])
        .output()
        .unwrap();
    assert!(!out.status.success());
    let error = String::from_utf8_lossy(&out.stderr);
    assert!(
        error.contains("restore denied") && error.contains("tb-created") && error.contains("t7")
    );
    assert!(
        error.contains(
            f.root
                .join("repo/.herdr/worktrees/restore-failure")
                .to_str()
                .unwrap()
        )
    );
}

#[test]
fn app_launch_restores_caller_and_keeps_codex_arguments() {
    let f = Fixture::new();
    let out = f
        .command()
        .args(["start", "new task", "--agent", "codex", "--bg"])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let calls = f.calls();
    assert!(
        calls
            .iter()
            .any(|c| c[0] == "herdr-app" && c[1][1] == "space.new")
    );
    assert!(
        calls
            .iter()
            .any(|c| c[1][1] == "pane.focus" && c[1][2].as_str().unwrap().contains("p-caller"))
    );
    let send = calls
        .iter()
        .find(|c| c[0] == "hc" && c[1][0] == "send")
        .unwrap();
    assert_eq!(send[1][1], "t7");
    let launch_command = send[1][2].as_str().unwrap();
    let prefix = launch_command
        .split("; ")
        .take(2)
        .collect::<Vec<_>>()
        .join("; ");
    let discover = Command::new("/bin/sh")
        .env("PATH", "/usr/bin:/bin")
        .args(["-c", &format!("{prefix}; command -v berbr")])
        .output()
        .unwrap();
    assert!(
        discover.status.success(),
        "bundle CLI must be available to launched agents"
    );
    assert_eq!(
        String::from_utf8_lossy(&discover.stdout).trim(),
        env!("CARGO_BIN_EXE_berbr")
    );

    assert!(send[1][2].as_str().unwrap().contains("codex --no-daemon"));
    assert!(
        send[1][2]
            .as_str()
            .unwrap()
            .contains("BERBR_BACKEND=herdr-app")
    );
}

#[test]
fn app_launch_never_types_into_a_busy_terminal() {
    let f = Fixture::new();
    let out = f
        .command()
        .env("BERBR_TEST_BUSY", "1")
        .args(["start", "new task", "--bg"])
        .output()
        .unwrap();
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("not an available shell"));
    assert!(!f.calls().iter().any(|c| c[0] == "hc" && c[1][0] == "send"));
}

#[test]
fn unavailable_app_does_not_look_like_an_empty_agent_list() {
    let f = Fixture::new();
    let out = f
        .command()
        .env("BERBR_TEST_DOWN", "1")
        .args(["app-snapshot", "--cached"])
        .output()
        .unwrap();
    let data = success(out);
    assert!(
        data["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|w| w.as_str().unwrap().contains("Herdr"))
    );
}

#[test]
fn app_launch_waits_for_the_new_shell_foreground() {
    let f = Fixture::new();
    let out = f
        .command()
        .env("BERBR_TEST_STARTING", "1")
        .args(["start", "new task", "--bg"])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let gets = f
        .calls()
        .into_iter()
        .filter(|c| c[0] == "hc" && c[1][0] == "get" && c[1][1] == "t7")
        .count();
    assert!(gets >= 2);
    assert!(f.calls().iter().any(|c| c[0] == "hc" && c[1][0] == "send"));
}

#[test]
fn done_dry_run_preserves_notes_worktrees_branches_and_caches() {
    let f = Fixture::new();
    let git = |args: &[&str]| {
        let out = Command::new("git")
            .arg("-C")
            .arg(f.root.join("repo"))
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        out.stdout
    };
    git(&["update-ref", "refs/remotes/origin/main", "HEAD"]);
    git(&[
        "symbolic-ref",
        "refs/remotes/origin/HEAD",
        "refs/remotes/origin/main",
    ]);
    let wt = f.root.join("repo/.claude/worktrees/test-0");
    git(&[
        "worktree",
        "add",
        "-qb",
        "DEMO-1-test",
        wt.to_str().unwrap(),
    ]);
    let note = f.root.join("vault/tasks/test-0.md");
    fs::write(
        &note,
        "---\nid: test-0\ntickets: [DEMO-1]\n---\nkeep this body\n",
    )
    .unwrap();
    // A transcript makes an accidental sessions-cache save observable too.
    let slug: String = wt
        .to_string_lossy()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let transcripts = f.root.join("claude/projects").join(slug);
    fs::create_dir_all(&transcripts).unwrap();
    fs::write(
        transcripts.join("session.jsonl"),
        format!(
            "{{\"cwd\":{:?},\"timestamp\":\"2026-11-04T00:00:00Z\"}}\n",
            wt
        ),
    )
    .unwrap();
    fn cache_files(
        path: &std::path::Path,
    ) -> std::collections::BTreeMap<PathBuf, (Vec<u8>, std::time::SystemTime)> {
        let mut files = std::collections::BTreeMap::new();
        for entry in fs::read_dir(path).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                files.extend(cache_files(&path));
            } else {
                files.insert(
                    path.clone(),
                    (
                        fs::read(&path).unwrap(),
                        fs::metadata(&path).unwrap().modified().unwrap(),
                    ),
                );
            }
        }
        files
    }
    let caches = [f.root.join("cache"), f.root.join("home/Library/Caches")];
    for cache in &caches {
        let dir = cache.join("berbr");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("remote-test.json"), "{\"tickets\":{},\"mrs\":[]}").unwrap();
        fs::write(dir.join("sessions-v3.json"), "{}").unwrap();
    }
    let cached_before: Vec<_> = caches.iter().map(|p| cache_files(p)).collect();
    let before = fs::read(&note).unwrap();
    let index_path = PathBuf::from(
        String::from_utf8(git(&[
            "-C",
            wt.to_str().unwrap(),
            "rev-parse",
            "--path-format=absolute",
            "--git-path",
            "index",
        ]))
        .unwrap()
        .trim(),
    );
    let index_before = fs::read(&index_path).unwrap();
    for args in [
        vec!["done", "test-0", "--dry-run", "--json"],
        vec!["done", "DEMO-1", "--dry-run", "--json"],
        vec!["done", "--tree", "DEMO-1-test", "--dry-run", "--json"],
        vec!["done", "--merged", "--dry-run", "--json"],
        vec![
            "done",
            "--tree",
            "DEMO-1-test",
            "--force",
            "--dry-run",
            "--json",
        ],
    ] {
        let plan = success(
            f.command()
                .env_remove("JIRA_TOKEN")
                .env_remove("GITLAB_TOKEN")
                .args(&args)
                .output()
                .unwrap(),
        );
        assert!(plan["blockers"].as_array().unwrap().is_empty());
        assert_eq!(
            plan["note_done"],
            args[1] == "test-0" || args[1] == "DEMO-1"
        );
        assert_eq!(fs::read(&note).unwrap(), before);
        assert!(wt.is_dir());
        git(&["show-ref", "--verify", "refs/heads/DEMO-1-test"]);
        assert_eq!(fs::read(&index_path).unwrap(), index_before);
        for (cache, before) in caches.iter().zip(&cached_before) {
            assert_eq!(
                &cache_files(cache),
                before,
                "dry-run wrote {}",
                cache.display()
            );
        }
    }
    let human = f
        .command()
        .args(["done", "test-0", "--dry-run"])
        .output()
        .unwrap();
    assert!(human.status.success());
    assert!(String::from_utf8_lossy(&human.stdout).contains("mark the note done"));
    assert_eq!(fs::read(&note).unwrap(), before);
    let invalid = f
        .command()
        .args(["done", "test-0", "--json"])
        .output()
        .unwrap();
    assert!(!invalid.status.success());
    fs::write(wt.join("dirty"), "uncommitted").unwrap();
    let plan = success(
        f.command()
            .args(["done", "--tree", "DEMO-1-test", "--dry-run", "--json"])
            .output()
            .unwrap(),
    );
    assert!(!plan["blockers"].as_array().unwrap().is_empty());
    assert_eq!(plan["keep"][0]["reason"], "uncommitted changes");
    assert!(wt.join("dirty").exists());
    // No token means no network request. Partial task data is a plan blocker,
    // and dry-run still returns one successful JSON response.
    let config = f.root.join("config.toml");
    let configured = fs::read_to_string(&config).unwrap().replace(
        "task_dirs = [\"tasks\"]",
        "task_dirs = [\"tasks\"]\ngitlab = { host = \"gitlab.invalid\", project = \"ai/test\" }",
    );
    fs::write(&config, configured).unwrap();
    let partial = success(
        f.command()
            .env_remove("GITLAB_TOKEN")
            .args(["done", "test-0", "--dry-run", "--json"])
            .output()
            .unwrap(),
    );
    assert!(!partial["blockers"].as_array().unwrap().is_empty());
    assert_eq!(fs::read(&note).unwrap(), before);
    for (cache, before) in caches.iter().zip(&cached_before) {
        assert_eq!(&cache_files(cache), before);
    }
    for cache in &caches {
        fs::remove_file(cache.join("berbr/remote-test.json")).unwrap();
    }
    for args in [
        vec!["done", "--tree", "DEMO-1-test", "--dry-run", "--json"],
        vec!["done", "--merged", "--dry-run", "--json"],
    ] {
        let missing = success(
            f.command()
                .env_remove("GITLAB_TOKEN")
                .args(args)
                .output()
                .unwrap(),
        );
        assert!(
            missing["blockers"]
                .as_array()
                .unwrap()
                .iter()
                .any(|b| b.as_str().unwrap().contains("partial data"))
        );
        assert!(wt.exists());
    }
    assert!(
        f.calls()
            .iter()
            .all(|c| c[1][0] == "ls" || c[1][0] == "get" || c[1][0] == "status")
    );
}

#[test]
fn start_uses_title_slug_and_claude_display_name_in_prepare_and_main_checkout() {
    for no_worktree in [false, true] {
        let f = Fixture::new();
        let mut cmd = f.command();
        cmd.args([
            "start",
            "Parser: исправить repeated calls with cache",
            "--bg",
        ]);
        if no_worktree {
            cmd.arg("--no-worktree");
        }
        let out = cmd.output().unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        let calls = f.calls();
        if no_worktree {
            // no space of its own: a pane beside the project space's terminal
            // (t1 is in the main checkout), labelled with the task
            assert!(!calls.iter().any(|c| c[1][1] == "space.new"));
            let split = calls.iter().find(|c| c[1][1] == "pane.split").unwrap();
            let args: Value = serde_json::from_str(split[1][2].as_str().unwrap()).unwrap();
            assert_eq!(args["pane"], "p1");
            assert!(calls.iter().any(|c| c[0] == "hc"
                && c[1][0] == "label"
                && c[1][1] == "t7"
                && c[1][2].as_str().unwrap().starts_with("berbr.task=")));
        } else {
            let create = calls.iter().find(|c| c[1][1] == "space.new").unwrap();
            let args: Value = serde_json::from_str(create[1][2].as_str().unwrap()).unwrap();
            assert_eq!(args["name"], "Parser: исправить repeated calls with cache");
            let tab = calls.iter().find(|c| c[1][1] == "tab.rename").unwrap();
            let args: Value = serde_json::from_str(tab[1][2].as_str().unwrap()).unwrap();
            assert_eq!(args["name"], "parser-repeated-calls-with");
        }
        let send = calls
            .iter()
            .find(|c| c[0] == "hc" && c[1][0] == "send")
            .unwrap();
        let command = send[1][2].as_str().unwrap();
        let label = if no_worktree {
            "Parser: исправить repeated calls with cache"
        } else {
            "parser-repeated-calls-with"
        };
        let flag = if no_worktree { "'--name'" } else { "--name" };
        assert!(command.contains(&format!("{flag} '{label}'")), "{command}");
        if !no_worktree {
            let spec_path = f.root.join("home/Library/Caches/berbr/prepare-t7.json");
            // Cache root differs on Linux and macOS.
            let spec_path = if spec_path.exists() {
                spec_path
            } else {
                f.root.join("cache/berbr/prepare-t7.json")
            };
            let spec: Value = serde_json::from_slice(&fs::read(spec_path).unwrap()).unwrap();
            assert_eq!(spec["name"], "parser-repeated-calls-with");
            assert_eq!(spec["branch"], "parser-repeated-calls-with");
        }
    }
}

#[test]
fn add_cannot_steal_a_name_reserved_by_an_asynchronous_start() {
    let f = Fixture::new();
    let before = fs::read(f.root.join("vault/tasks/test-0.md")).unwrap();
    let out = f
        .command()
        .args(["start", "Async task", "--name", "shared", "--bg"])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let tree = f.root.join("repo/.herdr/worktrees/shared");
    assert!(
        !tree.exists(),
        "prepare is captured, so the checkout is still pending"
    );
    let owner = fs::read_to_string(f.root.join("vault/tasks/test-1.md")).unwrap();
    assert!(owner.contains(tree.to_str().unwrap()));
    let out = f
        .command()
        .args(["add", "test-0", "--name", "shared", "--bg"])
        .output()
        .unwrap();
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("reserved"));
    assert!(!tree.exists());
    assert_eq!(
        fs::read(f.root.join("vault/tasks/test-0.md")).unwrap(),
        before
    );
    assert_eq!(
        fs::read_to_string(f.root.join("vault/tasks/test-1.md")).unwrap(),
        owner
    );
}

#[test]
fn explicit_context_does_not_return_a_brief_with_ambiguous_inferred_ownership() {
    for by_ticket in [true, false] {
        let f = Fixture::new();
        let repo = f.root.join("repo");
        f.git(&repo, &["branch", "-m", "TEST-1-parser"]);
        for id in ["test-0", "test-1"] {
            let reference = if by_ticket {
                "tickets: [TEST-1]".to_string()
            } else {
                format!(
                    "sessions: [{:?}]",
                    format!("old {} 2026-11-01", repo.display())
                )
            };
            fs::write(
                f.root.join(format!("vault/tasks/{id}.md")),
                format!("---\nid: {id}\n{reference}\n---\nRequirements\n"),
            )
            .unwrap();
        }
        let note = f.root.join("vault/tasks/test-0.md");
        fs::write(repo.join(".git/task.md"), format!("# test-0\nThe task note is the shared context for all of the task's tickets — read it in full: {}\n", note.display())).unwrap();
        let data = success(f.command().args(["context", "--json"]).output().unwrap());
        assert_eq!(data["status"], "ambiguous");
        let data = success(
            f.command()
                .args(["context", "--task", "test-0", "--json"])
                .output()
                .unwrap(),
        );
        assert_eq!(data["task"]["id"], "test-0");
        assert!(data["brief"].is_null());
    }
}

#[test]
fn task_list_is_local_read_only_and_reports_skipped_notes() {
    let f = Fixture::new();
    let note = f.root.join("vault/tasks/test-0.md");
    let before = fs::read(&note).unwrap();
    fs::write(
        f.root.join("vault/tasks/closed.md"),
        "---\nid: closed\ndone: true\n---\nClosed\n",
    )
    .unwrap();
    fs::write(
        f.root.join("vault/tasks/broken.md"),
        "---\ntitle: [broken\n---\n",
    )
    .unwrap();
    for cache in ["home/Library/Caches/berbr", "cache/berbr"] {
        fs::create_dir_all(f.root.join(cache).join("lock")).unwrap();
    }
    let list = success(
        f.command()
            .args(["task", "list", "--json"])
            .output()
            .unwrap(),
    );
    assert_eq!(list["project"], "test");
    assert_eq!(list["tasks"].as_array().unwrap().len(), 1);
    assert_eq!(list["tasks"][0]["id"], "test-0");
    assert_eq!(list["warnings"].as_array().unwrap().len(), 1);
    let list = success(
        f.command()
            .args(["task", "list", "--all", "--json"])
            .output()
            .unwrap(),
    );
    assert_eq!(list["tasks"].as_array().unwrap().len(), 2);
    assert_eq!(fs::read(note).unwrap(), before);
    assert!(
        !f.root.join("calls.jsonl").exists(),
        "list must not query Herdr/hc"
    );
}

#[test]
fn context_resolves_an_external_worktree_offline_and_returns_its_brief() {
    let f = Fixture::new();
    let tree = f.root.join("external/parser");
    f.git(
        &f.root.join("repo"),
        &["worktree", "add", "-qb", "parser", tree.to_str().unwrap()],
    );
    fs::create_dir(tree.join("src")).unwrap();
    let git_dir = f.git(&tree, &["rev-parse", "--absolute-git-dir"]);
    let brief = PathBuf::from(git_dir).join("task.md");
    let note = f.root.join("vault/tasks/test-0.md");
    fs::write(&brief, format!("# test-0\n\nThe task note is the shared context for all of the task's tickets — read it in full: {}\n", note.display())).unwrap();
    fs::write(
        &note,
        format!("---\nid: test-0\ntitle: Parser\nworktrees: [{tree:?}]\n---\nRequirements\n"),
    )
    .unwrap();
    let before = fs::read(&note).unwrap();
    let data = success(
        f.command()
            .current_dir(tree.join("src"))
            .env("BERBR_TEST_DOWN", "1")
            .args(["context", "--json"])
            .output()
            .unwrap(),
    );
    assert_eq!(data["status"], "resolved");
    assert_eq!(data["project"], "test");
    assert_eq!(data["task"]["id"], "test-0");
    assert_eq!(data["source"], "binding");
    assert_eq!(data["worktree"], tree.to_str().unwrap());
    assert_eq!(data["branch"], "parser");
    assert_eq!(data["brief"], brief.to_str().unwrap());
    fs::write(&brief, "# unrelated\n\nThe task note is the shared context for all of the task's tickets — read it in full: /home/dev/other/task.md\n").unwrap();
    let data = success(
        f.command()
            .current_dir(&tree)
            .args(["context", "--json"])
            .output()
            .unwrap(),
    );
    assert_eq!(data["task"]["id"], "test-0");
    assert!(
        data["brief"].is_null(),
        "a stale brief for another task must not be returned"
    );
    assert_eq!(fs::read(note).unwrap(), before);
    assert!(
        !f.root.join("calls.jsonl").exists(),
        "context must not query Herdr/hc"
    );
    assert!(
        !f.root.join("cache").exists(),
        "context must not write caches"
    );
}

#[test]
fn context_returns_candidates_on_conflicting_bindings_and_allows_an_explicit_task() {
    let f = Fixture::new();
    let repo = f.root.join("repo");
    for id in ["test-0", "test-1"] {
        fs::write(
            f.root.join(format!("vault/tasks/{id}.md")),
            format!("---\nid: {id}\nworktrees: [{repo:?}]\n---\nRequirements\n"),
        )
        .unwrap();
    }
    let data = success(f.command().args(["context", "--json"]).output().unwrap());
    assert_eq!(data["status"], "ambiguous");
    assert!(data["task"].is_null());
    assert_eq!(data["candidates"].as_array().unwrap().len(), 2);
    let data = success(
        f.command()
            .args(["context", "--json", "--task", "test-1"])
            .output()
            .unwrap(),
    );
    assert_eq!(data["status"], "resolved");
    assert_eq!(data["task"]["id"], "test-1");
    assert!(
        data["brief"].is_null(),
        "ambiguous ownership must not expose another task's brief"
    );
    assert!(!f.root.join("calls.jsonl").exists());
}

#[test]
fn context_does_not_fall_back_to_the_first_project_or_guess_between_projects() {
    let f = Fixture::new();
    let data = success(
        f.command()
            .current_dir(f.root.join("home"))
            .args(["context", "--json"])
            .output()
            .unwrap(),
    );
    assert_eq!(data["status"], "no_project");
    assert!(data["project"].is_null());
    assert_eq!(data["project_candidates"][0], "test");
    let data = success(
        f.command()
            .current_dir(f.root.join("home"))
            .args(["-p", "test", "context", "--json", "--task", "test-0"])
            .output()
            .unwrap(),
    );
    assert_eq!(data["task"]["id"], "test-0");
    assert!(data["brief"].is_null());
    let config = f.root.join("config.toml");
    let mut text = fs::read_to_string(&config).unwrap();
    text.push_str(&format!(
        "\n[[project]]\nname = \"other\"\ntask_dirs = [\"other\"]\n[[project.repo]]\npath = {:?}\n",
        f.root.join("repo")
    ));
    fs::write(config, text).unwrap();
    let data = success(f.command().args(["context", "--json"]).output().unwrap());
    assert_eq!(data["status"], "ambiguous_project");
    assert!(data["task"].is_null());
    assert_eq!(data["project_candidates"].as_array().unwrap().len(), 2);
    let data = success(
        f.command()
            .args(["-p", "test", "context", "--task", "test-0", "--json"])
            .output()
            .unwrap(),
    );
    assert_eq!(data["task"]["id"], "test-0");
}

#[test]
fn ticketless_add_reports_a_created_checkout_if_binding_fails_and_does_not_launch() {
    let f = Fixture::new();
    for cache in ["home/Library/Caches/berbr", "cache/berbr"] {
        fs::create_dir_all(f.root.join(cache).join("lock")).unwrap();
    }
    let note = f.root.join("vault/tasks/test-0.md");
    let before = fs::read(&note).unwrap();
    let out = f
        .command()
        .args(["add", "test-0", "--name", "pending-binding", "--bg"])
        .output()
        .unwrap();
    assert!(!out.status.success());
    let tree = f.root.join("repo/.herdr/worktrees/pending-binding");
    assert!(tree.is_dir());
    assert!(String::from_utf8_lossy(&out.stderr).contains(tree.to_str().unwrap()));
    assert_eq!(fs::read(note).unwrap(), before);
    assert!(
        !f.calls()
            .iter()
            .any(|c| c[0] == "herdr-app" && c[1][0] == "do" && c[1][1] == "tab.new")
    );
}

#[test]
fn ticketless_add_persists_ownership_and_can_extend_the_same_task_again() {
    let f = Fixture::new();
    let note = f.root.join("vault/tasks/test-0.md");
    fs::write(&note, "---\nid: test-0\ntitle: Parser\ntickets: [TEST-1]\n---\nKeep requirements\n\n## Agent notes\nKeep finding\n").unwrap();
    let out = f
        .command()
        .args([
            "add",
            "test-0",
            "--name",
            "side-branch",
            "--description",
            "Inspect parser",
            "--bg",
        ])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let tree = f.root.join("repo/.herdr/worktrees/side-branch");
    assert_eq!(f.git(&tree, &["branch", "--show-current"]), "side-branch");
    let context = success(
        f.command()
            .current_dir(&tree)
            .env_remove("HERDR_WORKSPACE_ID")
            .args(["context", "--json"])
            .output()
            .unwrap(),
    );
    assert_eq!(context["task"]["id"], "test-0");
    let out = f
        .command()
        .current_dir(&tree)
        .env_remove("HERDR_WORKSPACE_ID")
        .args([
            "add",
            "--name",
            "second-branch",
            "--description",
            "Inspect ordering",
            "--bg",
        ])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let text = fs::read_to_string(note).unwrap();
    assert!(text.contains(tree.to_str().unwrap()));
    assert!(text.contains("second-branch"));
    assert!(
        text.contains("TEST-1")
            && text.contains("Keep requirements")
            && text.contains("Keep finding")
    );
    assert!(!text.contains("TEST-2"));
    let tabs = f
        .calls()
        .iter()
        .filter(|c| c[0] == "herdr-app" && c[1][0] == "do" && c[1][1] == "tab.new")
        .count();
    assert_eq!(tabs, 2);
    let out = f
        .command()
        .args(["add", "test-0", "--name", "side-branch"])
        .output()
        .unwrap();
    assert!(
        !out.status.success(),
        "a duplicate checkout must not be replaced"
    );
}

#[test]
fn generated_brief_note_command_works_outside_the_project_for_a_legacy_note() {
    let f = Fixture::new();
    let repo = f.root.join("repo");
    let tree = repo.join(".herdr/worktrees/followup");
    f.git(
        &repo,
        &["worktree", "add", "-qb", "followup", tree.to_str().unwrap()],
    );
    let note = f.root.join("vault/tasks/test-0.md");
    fs::write(
        &note,
        format!(
            "---\nid: test-0\ntitle: Human title\nworktrees: [{tree:?}]\n---\nKeep requirements\n"
        ),
    )
    .unwrap();
    let out = f
        .command()
        .args(["add", "test-0", "--in", tree.to_str().unwrap(), "--bg"])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let git_dir = f.git(&tree, &["rev-parse", "--absolute-git-dir"]);
    let brief = fs::read_to_string(PathBuf::from(git_dir).join("task.md")).unwrap();
    let command = brief
        .split('`')
        .find(|s| s.starts_with("berbr ") && s.contains(" note "))
        .unwrap();
    let command = command
        .replace("'<finding>'", "'Finding from brief'")
        .replacen(
            "berbr",
            &format!("'{}'", env!("CARGO_BIN_EXE_berbr").replace('\'', "'\\''")),
            1,
        );
    // Give the default project a same-ID task, so an omitted -p silently targets
    // the wrong note rather than merely causing a lookup error.
    let config = f.root.join("config.toml");
    let text = fs::read_to_string(&config).unwrap().replace(
        "[[project]]\nname = \"test\"",
        "[[project]]\nname = \"other\"\ntask_dirs = [\"other\"]\n[[project]]\nname = \"test\"",
    );
    fs::write(config, text).unwrap();
    fs::create_dir_all(f.root.join("vault/other")).unwrap();
    let other = f.root.join("vault/other/test-0.md");
    fs::write(&other, "---\nid: test-0\n---\nDo not change\n").unwrap();
    let untouched = fs::read(&other).unwrap();
    let env = f.command();
    let mut shell = Command::new("/bin/sh");
    for (key, value) in env.get_envs() {
        match value {
            Some(value) => {
                shell.env(key, value);
            }
            None => {
                shell.env_remove(key);
            }
        }
    }
    let out = shell
        .current_dir(f.root.join("home"))
        .env_remove("HERDR_WORKSPACE_ID")
        .args(["-c", &command])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let updated = fs::read_to_string(note).unwrap();
    assert!(updated.contains("Keep requirements") && updated.contains("Finding from brief"));
    assert_eq!(fs::read(other).unwrap(), untouched);
}

#[test]
fn unchanged_task_update_needs_no_note_write_lock() {
    let f = Fixture::new();
    let path = f.root.join("vault/tasks/test-0.md");
    let original = fs::read(&path).unwrap();
    // An unavailable write lock must not prevent an update that changes nothing.
    for cache in ["home/Library/Caches/berbr", "cache/berbr"] {
        fs::create_dir_all(f.root.join(cache).join("lock")).unwrap();
    }
    for args in [
        vec![
            "--fill-empty",
            "--title",
            "Replacement",
            "--description",
            "Replacement",
        ],
        vec![
            "--title",
            "Task \"quotes\"",
            "--description",
            " Description with Unicode: задача \n",
        ],
    ] {
        let out = f
            .command()
            .args(["task", "update", "test-0"])
            .args(args)
            .output()
            .unwrap();
        let task = success(out);
        assert_eq!(task["title"], "Task \"quotes\"");
        assert_eq!(fs::read(&path).unwrap(), original);
    }
    let out = f
        .command()
        .args(["task", "update", "test-0", "--title", "Changed"])
        .output()
        .unwrap();
    assert!(
        !out.status.success(),
        "a real update still requires the lock"
    );
    assert_eq!(fs::read(path).unwrap(), original);
}

#[test]
fn rename_preserves_identity_body_and_branches_and_renames_existing_space_and_caller_tab() {
    for legacy in [false, true] {
        let f = Fixture::new();
        let path = f.root.join("vault/tasks/test-0.md");
        let header = if legacy { "" } else { "id: test-0\n" };
        fs::write(&path, format!("---\n{header}title: Old title\ntags: [keep]\n---\nKeep body\n\n## Agent notes\nKeep finding\n")).unwrap();
        let branches = f.git(&f.root.join("repo"), &["branch", "--list"]);
        let out = f
            .command()
            .env("HERDR_TAB_ID", "tb-caller")
            .env(
                "BERBR_TEST_SPACE_NAME",
                if legacy { "OLD TITLE" } else { "test-0" },
            )
            .args(["rename", "test-0", "New title", "--tab", "new-tab"])
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        assert_eq!(String::from_utf8_lossy(&out.stdout).lines().count(), 3);
        let text = fs::read_to_string(&path).unwrap();
        assert!(text.contains("title: New title"));
        assert!(text.contains("tags: [keep]"));
        assert!(text.ends_with("Keep body\n\n## Agent notes\nKeep finding\n"));
        assert_eq!(text.contains("id:"), !legacy);
        assert!(!path.with_file_name("New title.md").exists());
        assert_eq!(f.git(&f.root.join("repo"), &["branch", "--list"]), branches);
        let calls = f.calls();
        for (command, id, name) in [
            ("space.rename", "sp-local", "New title"),
            ("tab.rename", "tb-caller", "new-tab"),
        ] {
            assert!(calls.iter().any(|c| c[1][1] == command
                && serde_json::from_str::<Value>(c[1][2].as_str().unwrap()).unwrap()
                    == serde_json::json!({"id":id,"name":name})));
        }
    }
}

#[test]
fn rename_resolves_current_worktree_and_caller_terminal_and_can_skip_unknown_tab() {
    let f = Fixture::new();
    let tree = f.root.join("repo/.claude/worktrees/friendly-name");
    f.git(
        &f.root.join("repo"),
        &[
            "worktree",
            "add",
            "-qb",
            "friendly-name",
            tree.to_str().unwrap(),
        ],
    );
    let path = f.root.join("vault/tasks/test-0.md");
    fs::write(
        &path,
        "---\nid: test-0\ntitle: Old title\nworktrees: [friendly-name]\n---\nBody\n",
    )
    .unwrap();
    let out = f
        .command()
        .current_dir(&tree)
        .env_remove("HERDR_TAB_ID")
        .env_remove("HERDR_PANE_ID")
        .env("HC_TERMINAL_ID", "t1")
        .args(["rename", "New title", "--tab", "caller-label"])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(String::from_utf8_lossy(&out.stdout).contains("tab: tb-local — caller-label"));
    let out = f
        .command()
        .current_dir(&tree)
        .env_remove("HERDR_TAB_ID")
        .env_remove("HERDR_PANE_ID")
        .env_remove("HC_TERMINAL_ID")
        .args(["rename", "Another title", "--tab", "unknown"])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(String::from_utf8_lossy(&out.stdout).contains("tab: skipped"));
    assert_eq!(f.git(&tree, &["branch", "--show-current"]), "friendly-name");
}

#[test]
fn select_names_first_tree_from_title_and_reuses_title_or_id_space() {
    for space_name in ["test-0", "TASK \"QUOTES\""] {
        let f = Fixture::new();
        let out = f
            .command()
            .env("BERBR_TEST_SPACE_NAME", space_name)
            .args(["select", "test-0", "--bg"])
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        let calls = f.calls();
        assert!(!calls.iter().any(|c| c[1][1] == "space.new"));
        assert!(calls.iter().any(|c| c[1][1] == "tab.new" && serde_json::from_str::<Value>(c[1][2].as_str().unwrap()).unwrap() == serde_json::json!({"space":"sp-local", "name":"task-quotes", "folder":f.root.join("repo")})));
    }
}

#[test]
fn rename_validates_title_and_shares_note_update_with_task_update() {
    let f = Fixture::new();
    let path = f.root.join("vault/tasks/test-0.md");
    let before = fs::read(&path).unwrap();
    for title in [" ", "two\nlines"] {
        let out = f
            .command()
            .args(["rename", "test-0", title])
            .output()
            .unwrap();
        assert!(!out.status.success());
        assert!(String::from_utf8_lossy(&out.stderr).contains("non-empty single line"));
        assert_eq!(fs::read(&path).unwrap(), before);
    }
    let out = f
        .command()
        .args(["task", "update", "test-0", "--title", "Shared title"])
        .output()
        .unwrap();
    assert_eq!(success(out)["title"], "Shared title");
    let out = f
        .command()
        .env("BERBR_TEST_SPACE_NAME", "unrelated")
        .args(["rename", "test-0", "Final title"])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(String::from_utf8_lossy(&out.stdout).lines().count(), 1);
    assert!(path.exists());
    assert!(!f.calls().iter().any(|c| c[1][1] == "space.rename"));
}

#[test]
fn context_tools_prefer_saved_worktree_bindings_to_shared_sessions() {
    for legacy in [false, true] {
        let f = Fixture::new();
        let tree = f.root.join("repo/.claude/worktrees/parser");
        f.git(
            &f.root.join("repo"),
            &["worktree", "add", "-qb", "parser", tree.to_str().unwrap()],
        );
        fs::create_dir(tree.join("subdir")).unwrap();
        let note = f.root.join("vault/tasks/test-0.md");
        let binding = if legacy {
            format!("bindings:\n  worktrees: [{tree:?}]")
        } else {
            format!("worktrees: [{tree:?}]")
        };
        fs::write(&note, format!("---\nid: test-0\n{binding}\nsessions: ['old parser 2026-11-01']\n---\nRequirements\n\n## Agent notes\n- Keep this finding\n")).unwrap();
        let other = f.root.join("vault/tasks/other.md");
        let original = "---\nsessions: ['shared parser 2026-11-01']\n---\nOther requirements\n";
        fs::write(&other, original).unwrap();
        let show = success(
            f.command()
                .current_dir(tree.join("subdir"))
                .args(["task", "show"])
                .output()
                .unwrap(),
        );
        assert_eq!(show["id"], "test-0");
        let out = f
            .command()
            .current_dir(&tree)
            .args(["note", "Parser finding"])
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        let updated = success(
            f.command()
                .current_dir(&tree)
                .args(["task", "update", "--description", "Updated requirements"])
                .output()
                .unwrap(),
        );
        assert_eq!(updated["id"], "test-0");
        assert_eq!(updated["description"], "Updated requirements");
        let text = fs::read_to_string(&note).unwrap();
        assert!(text.contains("Keep this finding"));
        assert!(text.contains("Parser finding"));
        assert!(text.contains(&binding));
        assert_eq!(fs::read_to_string(other).unwrap(), original);
    }
}

#[test]
fn conflicting_explicit_bindings_require_a_task_even_with_a_caller_workspace() {
    let f = Fixture::new();
    let tree = f.root.join("repo/.herdr/worktrees/parser");
    f.git(
        &f.root.join("repo"),
        &["worktree", "add", "-qb", "parser", tree.to_str().unwrap()],
    );
    let first = f.root.join("vault/tasks/test-0.md");
    let second = f.root.join("vault/tasks/other.md");
    fs::write(
        &first,
        format!("---\nid: test-0\nworktrees: [{tree:?}]\n---\nFirst\n"),
    )
    .unwrap();
    fs::write(
        &second,
        format!("---\nbindings:\n  worktrees: [{tree:?}]\n---\nSecond\n"),
    )
    .unwrap();
    let before = [fs::read(&first).unwrap(), fs::read(&second).unwrap()];
    for args in [
        vec!["task", "show"],
        vec!["note", "Do not write"],
        vec!["task", "update", "--description", "Do not write"],
    ] {
        let out = f
            .command()
            .current_dir(&tree)
            .env("HERDR_WORKSPACE_ID", "sp-local")
            .args(args)
            .output()
            .unwrap();
        assert!(!out.status.success());
        assert!(String::from_utf8_lossy(&out.stderr).contains("belongs to several tasks"));
        assert_eq!(fs::read(&first).unwrap(), before[0]);
        assert_eq!(fs::read(&second).unwrap(), before[1]);
    }
    let out = f
        .command()
        .current_dir(&tree)
        .args(["note", "--task", "other", "Explicit finding"])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(fs::read(&first).unwrap(), before[0]);
    assert!(
        fs::read_to_string(second)
            .unwrap()
            .contains("Explicit finding")
    );
}

#[test]
fn concurrent_note_writers_preserve_every_finding_and_the_original_context() {
    let f = Fixture::new();
    let note = f.root.join("vault/tasks/test-0.md");
    let before = fs::read_to_string(&note).unwrap();
    let mut children = Vec::new();
    for i in 0..16 {
        children.push(
            f.command()
                .args(["note", "--task", "test-0", &format!("Finding-{i:02}")])
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::piped())
                .spawn()
                .unwrap(),
        );
    }
    for child in children {
        let out = child.wait_with_output().unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
    }
    let text = fs::read_to_string(note).unwrap();
    assert!(text.starts_with(&before));
    for i in 0..16 {
        assert_eq!(text.matches(&format!("Finding-{i:02}")).count(), 1);
    }
}

#[test]
fn remove_ticket_named_tree_must_not_resolve_whole_task() {
    let f = Fixture::new();
    fs::write(
        f.root.join("vault/tasks/test-0.md"),
        "---\nid: test-0\ntitle: Actual task\ntickets: [DEMO-12]\n---\nBody\n",
    )
    .unwrap();
    f.git(
        &f.root.join("repo"),
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            "DEMO-12-work",
            f.root
                .join("repo/.claude/worktrees/DEMO-12")
                .to_str()
                .unwrap(),
        ],
    );
    f.git(
        &f.root.join("repo"),
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            "DEMO-12-other",
            f.root
                .join("repo/.claude/worktrees/other-work")
                .to_str()
                .unwrap(),
        ],
    );
    f.git(
        &f.root.join("repo"),
        &["update-ref", "refs/remotes/origin/HEAD", "HEAD"],
    );
    let plan = success(
        f.command()
            .args(["done", "--tree", "DEMO-12", "--dry-run", "--json"])
            .output()
            .unwrap(),
    );
    assert!(plan["blockers"].as_array().unwrap().is_empty());
    assert_eq!(plan["remove"].as_array().unwrap().len(), 1);
    assert_eq!(
        plan["kind"], "trees",
        "Remove-worktree argv resolves whole task: {plan}"
    );
}

#[test]
fn add_in_must_reject_another_tasks_worktree() {
    let f = Fixture::new();
    let tree = f.root.join("repo/.claude/worktrees/foreign");
    f.git(
        &f.root.join("repo"),
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            "foreign-branch",
            tree.to_str().unwrap(),
        ],
    );
    fs::write(
        f.root.join("vault/tasks/test-1.md"),
        "---\nid: test-1\ntitle: Other task\nworktrees: [foreign]\n---\nOther context\n",
    )
    .unwrap();
    let out = f
        .command()
        .args(["add", "test-0", "DEMO-12", "--in", "foreign", "--bg"])
        .output()
        .unwrap();
    assert!(
        !out.status.success(),
        "add claims other task's worktree, overwrites its brief and launches new agent: {}",
        String::from_utf8_lossy(&out.stdout)
    );
}

#[test]
fn native_snapshot_must_report_hc_failure() {
    let f = Fixture::new();
    fs::write(f.root.join("bin/hc"), "#!/bin/sh\nexit 1\n").unwrap();
    let out = f
        .command()
        .args(["app-snapshot", "--cached"])
        .output()
        .unwrap();
    let v = success(out);
    assert!(
        v["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|w| w.as_str().unwrap().contains("hc"))
    );
}

#[test]
fn agents_without_a_status_report_remain_live_and_focusable() {
    for status in [",'status':None", ""] {
        let f = Fixture::new();
        let repo = f.root.join("repo");
        let tree = repo.join(".herdr/worktrees/work");
        f.git(
            &repo,
            &["worktree", "add", "-qb", "work", tree.to_str().unwrap()],
        );
        fs::write(
            f.root.join("vault/tasks/test-0.md"),
            format!(
                "---\nid: test-0\nworktrees: [{}]\n---\nContext\n",
                serde_json::json!(tree)
            ),
        )
        .unwrap();
        let path = f.root.join("bin/herdr-app");
        let script = fs::read_to_string(&path).unwrap();
        fs::write(&path, script.replace(",'status':'idle'", status)).unwrap();
        let snapshot = success(
            f.command()
                .env("BERBR_TEST_AGENT_CWD", &tree)
                .args(["app-snapshot", "--cached"])
                .output()
                .unwrap(),
        );
        assert_eq!(snapshot["warnings"], serde_json::json!([]));
        let output = f
            .command()
            .env("BERBR_TEST_AGENT_CWD", &tree)
            .args(["select", "test-0"])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let calls = f.calls();
        assert!(
            calls
                .iter()
                .any(|call| call[0] == "herdr-app" && call[1][1] == "agent.focus")
        );
        assert!(!calls.iter().any(|call| {
            call[0] == "herdr-app"
                && ["tab.new", "space.new", "pane.split"]
                    .iter()
                    .any(|action| call[1][1] == *action)
        }));
    }
}

#[test]
fn snapshot_must_warn_about_skipped_malformed_notes() {
    let f = Fixture::new();
    fs::write(
        f.root.join("vault/tasks/broken.md"),
        "---\nstate: [\n---\nBody\n",
    )
    .unwrap();
    let out = f
        .command()
        .args(["app-snapshot", "--cached"])
        .output()
        .unwrap();
    assert!(out.status.success());

    let v: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert!(
        v["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|w| w.as_str().unwrap().contains("broken.md"))
    );
}

#[test]
fn status_must_preserve_quoted_frontmatter() {
    let f = Fixture::new();
    let note = f.root.join("vault/tasks/test-0.md");
    fs::write(
        &note,
        "---\nid: test-0\ntitle: Demo\n\"state\": active\ndone: false\n---\nBody\n",
    )
    .unwrap();
    let out = f.command().arg("status").output().unwrap();
    assert!(out.status.success());
    let saved = fs::read_to_string(&note).unwrap();
    let yaml = saved
        .strip_prefix("---\n")
        .unwrap()
        .split("\n---")
        .next()
        .unwrap();
    assert!(
        serde_yaml::from_str::<serde_yaml::Value>(yaml).is_ok(),
        "status exits successfully after corrupting valid note: {saved}"
    );
}

#[test]
fn task_close_warns_before_discarding_dirty_files_but_tree_remove_refuses() {
    let f = Fixture::new();
    let repo = f.root.join("repo");
    let tree = repo.join(".claude/worktrees/work");
    f.git(
        &repo,
        &["worktree", "add", "-qb", "work", tree.to_str().unwrap()],
    );
    f.git(&repo, &["update-ref", "refs/remotes/origin/HEAD", "HEAD"]);
    fs::write(tree.join("local.txt"), "synthetic uncommitted content").unwrap();
    let note = f.root.join("vault/tasks/test-0.md");
    fs::write(
        &note,
        "---\nid: test-0\nworktrees: [work]\ndone: false\n---\nBody\n",
    )
    .unwrap();
    let plan = success(
        f.command()
            .args(["done", "test-0", "--dry-run", "--json"])
            .output()
            .unwrap(),
    );
    assert!(plan["blockers"].as_array().unwrap().is_empty());
    assert_eq!(plan["dirty"][0]["tree"], "work");
    assert_eq!(plan["dirty"][0]["uncommitted"], 1);
    assert_eq!(plan["remove"][0]["uncommitted"], 1);
    let refused = f
        .command()
        .args(["done", "--tree", "work", "--yes"])
        .output()
        .unwrap();
    assert!(!refused.status.success());
    assert!(tree.join("local.txt").exists());
    let closed = f
        .command()
        .args(["done", "test-0", "--yes"])
        .output()
        .unwrap();
    assert!(
        closed.status.success(),
        "{}",
        String::from_utf8_lossy(&closed.stderr)
    );
    assert!(String::from_utf8_lossy(&closed.stdout).contains("work, losing 1 uncommitted"));
    assert!(!tree.exists());
    assert!(fs::read_to_string(note).unwrap().contains("done: true"));
}

#[test]
fn typed_removal_refuses_duplicate_names_and_accepts_repository_or_full_path() {
    let f = Fixture::new();
    let beta = f.root.join("beta");
    fs::create_dir(&beta).unwrap();
    f.git(&beta, &["init", "-q"]);
    f.git(&beta, &["commit", "--allow-empty", "-qm", "base"]);
    fs::OpenOptions::new()
        .append(true)
        .open(f.root.join("config.toml"))
        .map(|mut file| {
            use std::io::Write;
            writeln!(file, "[[project.repo]]\npath = {beta:?}").unwrap();
        })
        .unwrap();
    for repo in [f.root.join("repo"), beta.clone()] {
        let tree = repo.join(".claude/worktrees/same");
        f.git(
            &repo,
            &["worktree", "add", "-qb", "same", tree.to_str().unwrap()],
        );
        f.git(&repo, &["update-ref", "refs/remotes/origin/HEAD", "HEAD"]);
    }
    let untyped = f
        .command()
        .args(["done", "same", "--dry-run", "--json"])
        .output()
        .unwrap();
    assert!(!untyped.status.success());
    assert!(String::from_utf8_lossy(&untyped.stderr).contains("done --tree"));
    let ambiguous = f
        .command()
        .args(["done", "--tree", "same", "--dry-run", "--json"])
        .output()
        .unwrap();
    assert!(!ambiguous.status.success());
    assert!(String::from_utf8_lossy(&ambiguous.stderr).contains("ambiguous"));
    let scoped = success(
        f.command()
            .args([
                "done",
                "--tree",
                "same",
                "--repo",
                beta.to_str().unwrap(),
                "--dry-run",
                "--json",
            ])
            .output()
            .unwrap(),
    );
    assert_eq!(scoped["remove"].as_array().unwrap().len(), 1);
    assert_eq!(
        scoped["remove"][0]["path"],
        beta.join(".claude/worktrees/same").to_str().unwrap()
    );
    let path = beta.join(".claude/worktrees/same");
    let scoped = success(
        f.command()
            .args([
                "done",
                "--tree",
                path.to_str().unwrap(),
                "--dry-run",
                "--json",
            ])
            .output()
            .unwrap(),
    );
    assert_eq!(scoped["remove"][0]["path"], path.to_str().unwrap());
}

#[test]
fn creation_rejects_path_names_before_creating_a_note_or_space() {
    let f = Fixture::new();
    let before = fs::read_dir(f.root.join("vault/tasks")).unwrap().count();
    for args in [
        vec![
            "start",
            "Synthetic task",
            "--name",
            "../outside",
            "--no-agent",
        ],
        vec!["select", "test-0", "--tree", "../outside"],
        vec!["add", "test-0", "DEMO-12", "--name", "../outside"],
    ] {
        let out = f.command().args(args).output().unwrap();
        assert!(!out.status.success());
        assert!(String::from_utf8_lossy(&out.stderr).contains("single non-empty directory name"));
    }
    assert_eq!(
        fs::read_dir(f.root.join("vault/tasks")).unwrap().count(),
        before
    );
    assert!(!f.calls().iter().any(|c| c[1][0] == "do"));
}

#[test]
fn colliding_task_slugs_get_distinct_checkout_names_and_keep_the_old_brief() {
    let f = Fixture::new();
    let repo = f.root.join("repo");
    let tree = repo.join(".claude/worktrees/refactor-cache-key-handling");
    f.git(
        &repo,
        &[
            "worktree",
            "add",
            "-qb",
            "old-owner",
            tree.to_str().unwrap(),
        ],
    );
    let git_dir = f.git(&tree, &["rev-parse", "--absolute-git-dir"]);
    let brief = PathBuf::from(git_dir).join("task.md");
    fs::write(&brief, "original task brief").unwrap();
    for title in [
        "Refactor cache key handling alpha",
        "Refactor cache key handling beta",
    ] {
        let out = f
            .command()
            .args(["start", title, "--no-agent", "--bg"])
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
    }
    assert_eq!(fs::read_to_string(brief).unwrap(), "original task brief");
    let names: Vec<String> = f
        .calls()
        .iter()
        .filter(|c| c[1][1] == "tab.rename")
        .map(|c| {
            serde_json::from_str::<Value>(c[1][2].as_str().unwrap()).unwrap()["name"]
                .as_str()
                .unwrap()
                .to_string()
        })
        .collect();
    assert_eq!(
        names,
        [
            "refactor-cache-key-handling-test-1",
            "refactor-cache-key-handling-test-2"
        ]
    );
}

#[test]
fn native_read_and_focus_reuse_one_inventory_and_focus_the_known_terminal() {
    for select in [false, true] {
        let f = Fixture::new();
        let repo = f.root.join("repo");
        let tree = repo.join(".claude/worktrees/work");
        f.git(
            &repo,
            &["worktree", "add", "-qb", "work", tree.to_str().unwrap()],
        );
        fs::write(
            f.root.join("vault/tasks/test-0.md"),
            "---\nid: test-0\nworktrees: [work]\n---\nBody\n",
        )
        .unwrap();
        let mut command = f.command();
        command.env("BERBR_TEST_AGENT_CWD", &tree);
        if select {
            command.args(["select", "test-0", "--tree", "work"]);
        } else {
            command.args(["app-snapshot", "--cached"]);
        }
        let output = command.output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let calls = f.calls();
        assert_eq!(
            calls
                .iter()
                .filter(|c| c[0] == "herdr-app" && c[1][0] == "ls")
                .count(),
            1
        );
        assert_eq!(
            calls
                .iter()
                .filter(|c| c[0] == "hc" && c[1][0] == "get")
                .count(),
            1
        );
        if select {
            assert!(
                calls
                    .iter()
                    .any(|c| c[1][1] == "agent.focus" && c[1][2].as_str().unwrap().contains("t1"))
            );
        }
    }
}

#[test]
fn only_snapshots_compute_diffs_and_repository_ref_facts_are_batched() {
    let f = Fixture::new();
    let repo = f.root.join("repo");
    let tree = repo.join(".claude/worktrees/work");
    f.git(
        &repo,
        &["worktree", "add", "-qb", "work", tree.to_str().unwrap()],
    );
    f.git(&repo, &["update-ref", "refs/remotes/origin/main", "HEAD"]);
    f.git(
        &repo,
        &[
            "symbolic-ref",
            "refs/remotes/origin/HEAD",
            "refs/remotes/origin/main",
        ],
    );
    fs::write(
        f.root.join("vault/tasks/test-0.md"),
        "---\nid: test-0\nworktrees: [work]\n---\nBody\n",
    )
    .unwrap();
    let wrapper = f.root.join("bin/git");
    fs::write(&wrapper,"#!/usr/bin/env python3\nimport os,sys,json\nwith open(os.environ['BERBR_TEST_GIT_LOG'],'a') as f: f.write(json.dumps(sys.argv[1:])+'\\n')\nos.execv('/usr/bin/git',['git',*sys.argv[1:]])\n").unwrap();
    fs::set_permissions(wrapper, fs::Permissions::from_mode(0o755)).unwrap();
    for (args, snapshot, online) in [
        (vec!["status", "--no-write"], false, true),
        (vec!["done", "test-0", "--dry-run", "--json"], false, true),
        (vec!["select", "test-0", "--tree", "work"], false, false),
        (vec!["app-snapshot", "--cached"], true, false),
        (vec!["app-snapshot"], true, true),
    ] {
        let log = f.root.join("git-calls.jsonl");
        fs::write(&log, "").unwrap();
        let out = f
            .command()
            .env("BERBR_TEST_GIT_LOG", &log)
            .env("BERBR_TEST_AGENT_CWD", &tree)
            .args(&args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        let calls: Vec<Vec<String>> = fs::read_to_string(log)
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        let count = |word: &str| {
            calls
                .iter()
                .filter(|args| args.iter().any(|s| s == word))
                .count()
        };
        assert_eq!(
            count("merge-base"),
            usize::from(snapshot),
            "{args:?}: {calls:?}"
        );
        assert_eq!(count("diff"), usize::from(snapshot), "{args:?}");
        assert_eq!(
            count("for-each-ref"),
            usize::from(snapshot || online),
            "{args:?}"
        );
        assert_eq!(count("list"), 1, "worktree discovery repeated: {calls:?}");
        assert!(
            !calls
                .iter()
                .any(|args| args.windows(2).any(|pair| pair == ["log", "-1"]))
        );
    }
}

#[test]
fn configured_checkout_root_keeps_legacy_trees_and_excludes_new_root_once() {
    for directory in [".herdr/worktrees", "dev/trees"] {
        let f = Fixture::new();
        let repo = f.root.join("repo");
        let legacy = repo.join(".claude/worktrees/legacy");
        f.git(
            &repo,
            &["worktree", "add", "-qb", "legacy", legacy.to_str().unwrap()],
        );
        fs::write(
            f.root.join("vault/tasks/test-0.md"),
            "---\nid: test-0\nworktrees: [legacy]\n---\nBody\n",
        )
        .unwrap();
        let config = f.root.join("config.toml");
        fs::write(
            &config,
            format!(
                "[workflow]\nworktree_dir = {directory:?}\n{}",
                fs::read_to_string(&config).unwrap()
            ),
        )
        .unwrap();
        for name in ["new-one", "new-two"] {
            let out = f
                .command()
                .args(["add", "test-0", "DEMO-42", "--name", name, "--bg"])
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "{}",
                String::from_utf8_lossy(&out.stderr)
            );
            assert!(repo.join(directory).join(name).is_dir());
            assert!(!repo.join(".claude/worktrees").join(name).exists());
        }
        let exclude = fs::read_to_string(repo.join(".git/info/exclude")).unwrap();
        assert_eq!(
            exclude
                .lines()
                .filter(|line| *line == format!("/{directory}/"))
                .count(),
            1
        );
        assert!(!repo.join(".gitignore").exists());
        let snapshot = success(
            f.command()
                .args(["app-snapshot", "--cached"])
                .output()
                .unwrap(),
        );
        assert!(snapshot.to_string().contains(legacy.to_str().unwrap()));
        assert!(
            snapshot
                .to_string()
                .contains(repo.join(directory).join("new-one").to_str().unwrap())
        );
        let refused = f
            .command()
            .args(["add", "test-0", "DEMO-43", "--name", "legacy", "--bg"])
            .output()
            .unwrap();
        assert!(!refused.status.success());
        assert!(legacy.is_dir());
        assert!(!repo.join(directory).join("legacy").exists());
        let reused = f
            .command()
            .args(["add", "test-0", "DEMO-42", "--in", "legacy", "--bg"])
            .output()
            .unwrap();
        assert!(
            reused.status.success(),
            "{}",
            String::from_utf8_lossy(&reused.stderr)
        );
        assert!(String::from_utf8_lossy(&reused.stdout).contains(legacy.to_str().unwrap()));
    }
}

#[test]
fn native_terminal_details_use_at_most_eight_concurrent_reads() {
    let f = Fixture::new();
    fs::write(f.root.join("bin/herdr-app"), r#"#!/usr/bin/env python3
import json
print(json.dumps({'spaces':[{'id':'space','name':'test-0','machine':None,'tabs':[{'id':'tab','name':'demo','terminals':[{'terminal':f't{i}','app':'codex','status':'idle'} for i in range(20)]}]}]}))
"#).unwrap();
    fs::write(f.root.join("bin/hc"),r#"#!/usr/bin/env python3
import os,sys,json,time,fcntl
from pathlib import Path
root=Path(os.environ['BERBR_TEST_ROOT']); path=root/'detail-pool.json'
if sys.argv[1]=='ls': print(json.dumps({'terminals':[]})); sys.exit(0)
def update(delta):
 with path.open('a+') as f:
  fcntl.flock(f,fcntl.LOCK_EX); f.seek(0)
  value=json.loads(f.read() or '{"active":0,"peak":0,"reads":0}')
  value['active']+=delta; value['peak']=max(value['peak'],value['active']); value['reads']+=int(delta>0)
  f.seek(0); f.truncate(); f.write(json.dumps(value)); f.flush()
update(1); time.sleep(.035); update(-1)
print(json.dumps({'address':sys.argv[2],'cwd':str(root/'repo'),'foreground':{'name':'codex','cwd':str(root/'repo')},'labels':{}}))
"#).unwrap();
    let snapshot = success(
        f.command()
            .args(["app-snapshot", "--cached"])
            .output()
            .unwrap(),
    );
    assert!(snapshot["warnings"].as_array().unwrap().is_empty());
    let pool: Value =
        serde_json::from_slice(&fs::read(f.root.join("detail-pool.json")).unwrap()).unwrap();
    assert_eq!(pool["reads"], 20);
    assert_eq!(pool["active"], 0);
    assert!(pool["peak"].as_u64().unwrap() <= 8);
}

#[test]
fn changes_are_logged_with_their_failure_and_reads_only_in_debug() {
    let fixture = Fixture::new();
    let logs = fixture.root.join("logs");
    let run = |args: &[&str], debug: bool| {
        let mut cmd = fixture.command();
        cmd.env("BERBR_LOG_DIR", &logs).args(args);
        if debug {
            cmd.env("BERBR_DEBUG", "1");
        } else {
            cmd.env_remove("BERBR_DEBUG");
        }
        cmd.output().unwrap()
    };
    let log = || fs::read_to_string(logs.join("berbr.log")).unwrap_or_default();
    run(&["app-snapshot", "--cached"], false);
    run(&["artifacts", "test-0", "--list"], false);
    assert_eq!(log(), "", "reads are not logged without debug");
    assert!(
        !run(&["artifacts", "missing-task", "--list"], false)
            .status
            .success()
    );
    assert!(
        log().contains(r#"failed "#) && log().contains("missing-task"),
        "failed reads are still logged: {}",
        log()
    );
    assert!(
        !run(&["rename", "missing-task", "New title"], false)
            .status
            .success()
    );
    let text = log();
    assert!(
        text.contains(r#"start ["rename", "missing-task", "New title"]"#),
        "{text}"
    );
    assert!(
        text.contains(r#"failed "#) && text.contains("missing-task"),
        "{text}"
    );
    run(&["app-snapshot", "--cached"], true);
    let text = log();
    assert!(
        text.contains(r#"ok "#) && text.contains(r#"["app-snapshot", "--cached"]"#),
        "{text}"
    );
    assert!(
        text.contains("git [") || text.contains("herdr-app ["),
        "{text}"
    );
    let out = run(&["logs", "--path"], false);
    assert!(
        String::from_utf8_lossy(&out.stdout)
            .starts_with(&logs.join("berbr.log").display().to_string())
    );
}

#[test]
fn migrate_copies_tasks_out_of_the_vault_and_berbr_then_reads_its_own_folder() {
    let fixture = Fixture::new();
    let vault = fixture.root.join("vault");
    fs::write(
        vault.join("tasks/test-1.md"),
        "---\nid: test-1\ntitle: Closed one\ndone: true\n---\nOld work\n",
    )
    .unwrap();
    fs::create_dir_all(vault.join(".worktable")).unwrap();
    fs::write(vault.join(".worktable/test.next"), "5").unwrap();
    let own = fixture.root.join("home/.berbr");
    let tasks = own.join("projects/test/tasks");

    let out = fixture
        .command()
        .args(["migrate", "--dry-run"])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(String::from_utf8_lossy(&out.stdout).contains("Would copy 2 task(s), 1 closed"));
    assert!(!own.exists());

    let out = fixture.command().arg("migrate").output().unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let open = fs::read_to_string(tasks.join("test-0.md")).unwrap();
    assert!(open.contains("id: test-0") && open.contains("created:") && open.contains("задача"));
    assert!(
        fs::read_to_string(tasks.join("done/test-1.md"))
            .unwrap()
            .contains("Old work")
    );
    assert_eq!(
        fs::read_to_string(own.join("projects/test/.worktable/test.next")).unwrap(),
        "5"
    );
    let config = fs::read_to_string(own.join("config.toml")).unwrap();
    assert!(
        !config.contains("[vault]")
            && !config.contains("task_dirs")
            && config.contains("[[project.repo]]")
    );
    // the vault keeps everything
    assert!(vault.join("tasks/test-0.md").is_file() && vault.join("tasks/test-1.md").is_file());
    assert!(
        fs::read_to_string(fixture.root.join("config.toml"))
            .unwrap()
            .contains("[vault]")
    );

    // without an explicit config, berbr takes ~/.berbr/config.toml and its folders
    let out = fixture
        .command()
        .env_remove("BERBR_CONFIG")
        .args(["app-snapshot", "--cached"])
        .output()
        .unwrap();
    let snapshot = success(out);
    let notes: Vec<String> = snapshot["rows"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|r| r["note"].as_str().map(String::from))
        .collect();
    assert!(
        notes
            .iter()
            .any(|n| n.ends_with(".berbr/projects/test/tasks/test-0.md")),
        "{notes:?}"
    );
    // a second run copies nothing over what is there
    let out = fixture.command().arg("migrate").output().unwrap();
    assert!(String::from_utf8_lossy(&out.stdout).contains("Copied 0 task(s)"));
}

#[test]
fn task_worktree_shell_uses_its_task_space_even_when_the_first_terminal_is_elsewhere() {
    let f = Fixture::new();
    let main = f.root.join("repo");
    let a = main.join(".herdr/worktrees/a");
    let b = main.join(".herdr/worktrees/b");
    f.git(
        &main,
        &["worktree", "add", "-qb", "branch-a", a.to_str().unwrap()],
    );
    f.git(
        &main,
        &["worktree", "add", "-qb", "branch-b", b.to_str().unwrap()],
    );
    fs::create_dir_all(a.join("src")).unwrap();
    fs::write(
        f.root.join("vault/tasks/test-0.md"),
        format!(
            "---\nid: test-0\nworktrees: [{:?}, {:?}]\n---\nTask\n",
            a, b
        ),
    )
    .unwrap();
    let out = f
        .command()
        .env("BERBR_TEST_AGENT_CWD", a.join("src"))
        .args(["open", b.to_str().unwrap(), "--shell"])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let calls = f.calls();
    let new_tab = calls
        .iter()
        .find(|c| c[0] == "herdr-app" && c[1][0] == "do" && c[1][1] == "tab.new")
        .unwrap();
    let args: Value = serde_json::from_str(new_tab[1][2].as_str().unwrap()).unwrap();
    assert_eq!(args["space"], "sp-local");
    assert_eq!(args["folder"], b.to_string_lossy().as_ref());
    assert!(
        !calls
            .iter()
            .any(|c| c[0] == "herdr-app" && c[1][1] == "space.new")
    );
    let focus_calls: Vec<(&str, &str)> = calls
        .iter()
        .filter(|c| c[0] == "herdr-app" && c[1][0] == "do")
        .filter_map(|c| Some((c[1][1].as_str()?, c[1][2].as_str()?)))
        .collect();
    let select_space = focus_calls
        .iter()
        .rposition(|(cmd, arg)| *cmd == "space.select" && arg.contains("sp-local"))
        .expect("focus_tab should switch to the tab's space");
    let select_tab = focus_calls
        .iter()
        .rposition(|(cmd, arg)| *cmd == "tab.select" && arg.contains("tb-created"))
        .expect("focus_tab should select the created tab");
    assert!(
        select_space < select_tab,
        "space.select must precede tab.select: {focus_calls:?}"
    );
}

#[test]
fn add_with_existing_ticket_and_explicit_name_works_without_jira_token() {
    let f = Fixture::new();
    fs::write(
        f.root.join("config.toml"),
        format!(
            "[vault]\npath = {:?}\n[[project]]\nname = \"test\"\ntask_dirs = [\"tasks\"]\njira = {{ host = \"http://127.0.0.1:1\", project = \"DEMO\", issue_type = \"Task\" }}\n[[project.repo]]\npath = {:?}\n",
            f.root.join("vault"),
            f.root.join("repo")
        ),
    )
    .unwrap();
    fs::write(
        f.root.join("vault/tasks/test-0.md"),
        "---\nid: test-0\ntitle: Demo\ntickets:\n  - DEMO-1\n---\nTask body\n",
    )
    .unwrap();

    // Existing ticket + explicit --name succeeds without JIRA_TOKEN and keeps the ticket in branch name.
    let ok = f
        .command()
        .env_remove("JIRA_TOKEN")
        .args(["add", "test-0", "DEMO-1", "--name", "follow-up", "--bg"])
        .output()
        .unwrap();
    assert!(
        ok.status.success(),
        "stdout: {}\nstderr: {}",
        String::from_utf8_lossy(&ok.stdout),
        String::from_utf8_lossy(&ok.stderr)
    );
    let wt = f.root.join("repo/.herdr/worktrees/follow-up");
    assert!(wt.exists(), "worktree should be created");
    assert_eq!(
        f.git(&wt, &["rev-parse", "--abbrev-ref", "HEAD"]),
        "DEMO-1-follow-up"
    );

    // Brand-new ticket still requires Jira validation.
    let new_key = f
        .command()
        .env_remove("JIRA_TOKEN")
        .args(["add", "test-0", "DEMO-2", "--name", "other-branch", "--bg"])
        .output()
        .unwrap();
    assert!(!new_key.status.success());
    assert!(
        String::from_utf8_lossy(&new_key.stderr).contains("JIRA_TOKEN is not set"),
        "{}",
        String::from_utf8_lossy(&new_key.stderr)
    );

    // Missing --tree target fails fast with "No worktree named" without hitting Jira/GitLab.
    let missing = f
        .command()
        .env_remove("JIRA_TOKEN")
        .args(["done", "--tree", "already-removed", "--yes"])
        .output()
        .unwrap();
    assert!(!missing.status.success());
    assert!(
        String::from_utf8_lossy(&missing.stderr).contains("No worktree named already-removed"),
        "{}",
        String::from_utf8_lossy(&missing.stderr)
    );
}

#[test]
fn removing_worktree_with_a_child_agent_keeps_the_coordinators_tab() {
    let f = Fixture::new();
    let repo = f.root.join("repo");
    let tree = repo.join(".claude/worktrees/work");
    f.git(
        &repo,
        &["worktree", "add", "-qb", "work", tree.to_str().unwrap()],
    );
    f.git(&repo, &["update-ref", "refs/remotes/origin/HEAD", "HEAD"]);
    let out = f
        .command()
        .env("BERBR_TEST_CHILD_CWD", &tree)
        .args(["done", "--tree", "work", "--yes"])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(!tree.exists());
    let calls = f.calls();
    assert!(
        calls
            .iter()
            .any(|c| c[0] == "hc" && c[1][0] == "get" && c[1][1] == "child")
    );
    assert!(
        !calls
            .iter()
            .any(|c| c[0] == "herdr-app" && c[1][0] == "do" && c[1][1] == "tab.close")
    );
}

#[test]
fn resuming_service_conversation_labels_it_before_starting_the_agent() {
    let f = Fixture::new();
    let repo = f.root.join("repo");
    let tree = repo.join(".claude/worktrees/work");
    f.git(
        &repo,
        &["worktree", "add", "-qb", "work", tree.to_str().unwrap()],
    );
    let sessions = f.root.join("codex/sessions");
    fs::create_dir_all(&sessions).unwrap();
    fs::write(
        sessions.join("rollout-saved.jsonl"),
        serde_json::json!({
            "type":"session_meta", "timestamp":"2026-11-09T10:00:00Z",
            "payload":{"id":"saved", "cwd":tree, "source":"cli"}
        })
        .to_string()
            + "\n",
    )
    .unwrap();
    let out = f
        .command()
        .args([
            "open",
            tree.to_str().unwrap(),
            "--resume",
            "codex:saved",
            "--role",
            "helper",
        ])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let calls = f.calls();
    let label = calls
        .iter()
        .position(|c| {
            c[0] == "hc"
                && c[1][0] == "label"
                && c[1]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|arg| arg == "berbr.role=helper")
        })
        .unwrap();
    let start = calls
        .iter()
        .position(|c| {
            c[0] == "hc"
                && c[1][0] == "send"
                && c[1][2].as_str().unwrap_or("").contains("'resume' 'saved'")
        })
        .unwrap();
    assert!(label < start);
}

#[test]
fn github_only_cached_board_needs_no_auth_and_missing_auth_keeps_local_tasks_visible() {
    let f = Fixture::new();
    let path = f.root.join("config.toml");
    let config = fs::read_to_string(&path).unwrap().replace(
        "task_dirs =",
        "github = { repo = \"demo/repo\" }\ntask_dirs =",
    );
    fs::write(&path, config).unwrap();
    let gh = f.root.join("bin/gh");
    fs::write(&gh, "#!/bin/sh\nexit 1\n").unwrap();
    fs::set_permissions(&gh, fs::Permissions::from_mode(0o755)).unwrap();
    let before = fs::read(f.root.join("vault/tasks/test-0.md")).unwrap();
    let snapshot = success(
        f.command()
            .args(["app-snapshot", "--cached"])
            .output()
            .unwrap(),
    );
    assert_eq!(
        snapshot["projects"][0]["integrations"],
        serde_json::json!({"jira":false,"github":true})
    );
    assert_eq!(snapshot["sources"]["github"], "Missing");
    assert!(
        snapshot["rows"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["task"] == "test-0")
    );
    assert!(
        !snapshot["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|w| w.as_str().unwrap().starts_with("GitHub:"))
    );
    let online = success(
        f.command()
            .env_remove("GH_TOKEN")
            .env_remove("GITHUB_TOKEN")
            .arg("app-snapshot")
            .output()
            .unwrap(),
    );
    assert_eq!(online["sources"]["github"], "Missing");
    assert!(online["warnings"].as_array().unwrap().iter().any(|w| {
        w.as_str()
            .unwrap()
            .contains("GitHub authentication missing")
    }));
    assert!(
        online["rows"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["task"] == "test-0")
    );
    assert_eq!(
        fs::read(f.root.join("vault/tasks/test-0.md")).unwrap(),
        before
    );
    let out = f
        .command()
        .args(["start", "Local GitHub task", "--no-agent", "--no-worktree"])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
}

#[test]
fn github_ticket_arguments_are_validated_before_creating_a_note_without_worktree_or_agent() {
    let f = Fixture::new();
    let path = f.root.join("config.toml");
    let config = fs::read_to_string(&path).unwrap().replace(
        "task_dirs =",
        "github = { repo = \"demo/repo\" }\ntask_dirs =",
    );
    fs::write(&path, config).unwrap();
    let gh = f.root.join("bin/gh");
    fs::write(&gh, "#!/bin/sh\nexit 1\n").unwrap();
    fs::set_permissions(&gh, fs::Permissions::from_mode(0o755)).unwrap();
    let notes = || {
        fs::read_dir(f.root.join("vault/tasks"))
            .unwrap()
            .map(|p| p.unwrap().path())
            .collect::<Vec<_>>()
    };
    let before = notes();
    for first in ["demo/repo#1", "DEMO-1"] {
        let out = f
            .command()
            .env_remove("GH_TOKEN")
            .env_remove("GITHUB_TOKEN")
            .args([
                "start",
                "Unvalidated links",
                "--ticket",
                first,
                "--ticket",
                "demo/repo#2",
                "--no-agent",
                "--no-worktree",
            ])
            .output()
            .unwrap();
        assert!(!out.status.success());
        assert!(String::from_utf8_lossy(&out.stderr).contains("GitHub authentication missing"));
        assert_eq!(
            notes(),
            before,
            "failed validation must create no task note"
        );
    }
    for key in ["#2", "demo/repo#2", "https://github.com/demo/repo/issues/2"] {
        let out = f
            .command()
            .env_remove("GH_TOKEN")
            .env_remove("GITHUB_TOKEN")
            .env("HERDR_WORKSPACE_ID", "sp-local")
            .args(["add", key, "--name", "github-followup", "--bg"])
            .output()
            .unwrap();
        assert!(!out.status.success());
        assert!(
            String::from_utf8_lossy(&out.stderr).contains("GitHub authentication missing"),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        assert!(
            !f.root
                .join("repo/.herdr/worktrees/github-followup")
                .exists()
        );
        assert_eq!(notes(), before);
    }
}

#[test]
fn resume_and_shell_refuse_ambiguous_task_ownership_before_creating_a_pane() {
    let f = Fixture::new();
    let repo = f.root.join("repo");
    let tree = repo.join(".herdr/worktrees/work");
    f.git(
        &repo,
        &["worktree", "add", "-qb", "work", tree.to_str().unwrap()],
    );
    for (file, id) in [("test-0.md", "test-0"), ("other.md", "other")] {
        fs::write(
            f.root.join("vault/tasks").join(file),
            format!("---\nid: {id}\nworktrees: [{tree:?}]\n---\nTask\n"),
        )
        .unwrap();
    }
    for args in [vec!["--shell"], vec!["--resume", "codex:old"]] {
        let out = f
            .command()
            .args(["open", tree.to_str().unwrap()])
            .args(args)
            .output()
            .unwrap();
        assert!(!out.status.success());
        assert!(String::from_utf8_lossy(&out.stderr).contains("belongs to several tasks"));
    }
    assert!(
        !f.calls()
            .iter()
            .any(|c| c[0] == "herdr-app" && c[1][0] == "do")
    );
    fs::write(
        f.root.join("vault/tasks/other.md"),
        format!("---\nid: other\ndone: true\nworktrees: [{tree:?}]\n---\nClosed predecessor\n"),
    )
    .unwrap();
    fs::write(f.root.join("vault/tasks/test-0.md"), format!("---\nid: test-0\nworktrees: [{tree:?}]\nsessions: [\"codex:old work 2026-11-10\"]\n---\nActive task\n")).unwrap();
    for args in [vec!["--shell"], vec!["--resume", "codex:old"]] {
        let out = f
            .command()
            .args(["open", tree.to_str().unwrap()])
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
    }
    let calls = f.calls();
    for call in calls
        .iter()
        .filter(|c| c[0] == "herdr-app" && c[1][1] == "tab.new")
    {
        let args: Value = serde_json::from_str(call[1][2].as_str().unwrap()).unwrap();
        assert_eq!(args["space"], "sp-local");
    }
    let launch = calls
        .iter()
        .find(|c| c[0] == "hc" && c[1][0] == "send")
        .unwrap();
    assert!(
        launch[1][2].as_str().unwrap().contains(
            f.root
                .join("home/.berbr/projects/test/artifacts/test-0")
                .to_str()
                .unwrap()
        )
    );
    assert!(
        !f.root
            .join("home/.berbr/projects/test/artifacts/other")
            .exists()
    );
}

#[test]
fn role_label_failure_reports_the_created_terminal_without_starting_an_agent() {
    let f = Fixture::new();
    let repo = f.root.join("repo");
    let tree = repo.join(".herdr/worktrees/work");
    f.git(
        &repo,
        &["worktree", "add", "-qb", "work", tree.to_str().unwrap()],
    );
    let sessions = f.root.join("codex/sessions");
    fs::create_dir_all(&sessions).unwrap();
    fs::write(sessions.join("rollout-saved.jsonl"),serde_json::json!({"type":"session_meta", "timestamp":"2026-11-10T10:00:00Z", "payload":{"id":"saved","cwd":tree,"source":"cli"}}).to_string()+"\n").unwrap();
    let out = f
        .command()
        .env("BERBR_TEST_LABEL_FAIL", "1")
        .args([
            "open",
            tree.to_str().unwrap(),
            "--resume",
            "codex:saved",
            "--role",
            "helper",
        ])
        .output()
        .unwrap();
    assert!(!out.status.success());
    let error = String::from_utf8_lossy(&out.stderr);
    assert!(
        error.contains("terminal t7") && error.contains("remains available"),
        "{error}"
    );
    assert!(!f.calls().iter().any(|c| c[0] == "hc" && c[1][0] == "send"));
}

// Model Herdr's CLI contract: errors are JSON on stdout with a nonzero exit.
// Keep the agent in a project space, outside a dedicated task workspace.
fn pane_close_fixture(scenario: Value) -> Fixture {
    let f = Fixture::new();
    fs::write(f.root.join("close-scenario.json"), scenario.to_string()).unwrap();
    fs::write(f.root.join("bin/herdr-app"), r#"#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
r=Path(os.environ['BERBR_TEST_ROOT']); a=sys.argv[1:]
with (r/'calls.jsonl').open('a') as f: f.write(json.dumps(['herdr-app',a])+'\n')
s=json.loads((r/'close-scenario.json').read_text())
if a==['ls']:
 if s.get('inventory_error'): print(json.dumps({'error':s['inventory_error']}));sys.exit(1)
 terms=[] if (r/'stopped-terminal').exists() else [{'terminal':'t1','pane':'p1','app':'codex','status':'idle'}]
 if s.get('extra_agent'): terms.append({'terminal':'other','pane':'other-pane','app':'codex','status':'working'})
 tabs=[{'id':'tb-project','terminals':terms}]
 if (r/'close-failed').exists():
  if s.get('grow')=='pane': terms.append({'terminal':'other','pane':'other-pane'})
  if s.get('grow')=='tab': tabs.append({'id':'other-tab','terminals':[{'terminal':'other','pane':'other-pane'}]})
 out={'spaces':[] if (r/'all-closed').exists() else [{'id':'sp-project','name':'project','machine':None,'tabs':tabs}]}
elif a[:2]==['do','tab.close'] or a[:2]==['do','space.close']:
 (r/'all-closed').touch();out={'ok':True}
elif a[:2]==['do','pane.close'] and s.get('fail'):
 (r/'close-failed').touch()
 if s.get('raw_stdout') is not None: print(s['raw_stdout'])
 elif s.get('error') is not None: print(json.dumps({'error':s['error']}))
 if s.get('stderr'): print(s['stderr'],file=sys.stderr)
 sys.exit(1)
else: out={'ok':True}
print(json.dumps(out))
"#).unwrap();
    fs::write(f.root.join("bin/hc"), r#"#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
r=Path(os.environ['BERBR_TEST_ROOT']); a=sys.argv[1:]
with (r/'calls.jsonl').open('a') as f: f.write(json.dumps(['hc',a])+'\n')
if a[:1]==['ls']: out={'terminals':[]}
elif a[:1]==['kill']:
 s=json.loads((r/'close-scenario.json').read_text())
 if s.get('kill_error'):
  print(json.dumps({'error':{'message':s['kill_error']}}),file=sys.stderr);sys.exit(1)
 (r/'stopped-terminal').write_text(a[1]);out={'address':a[1],'state':'finished'}
else:
 s=json.loads((r/'close-scenario.json').read_text())
 label=s.get('task_label','test-0') if a[1]=='t1' else 'other-task'
 if a[:1]==['get'] and a[1]=='t1' and s.get('reassign'):
  count=r/'agent-reads'; n=int(count.read_text()) if count.exists() else 0;count.write_text(str(n+1))
  if n>0: label='reassigned-task'
 out={'address':a[1],'cwd':str(r/'repo'),'foreground':{'name':'codex','cwd':str(r/'repo')},'labels':{'berbr.task':label,'berbr.name':'task-agent'}}
print(json.dumps(out))
"#).unwrap();
    f
}

fn pane_close_actions(f: &Fixture) -> Vec<(String, Value)> {
    f.calls()
        .iter()
        .filter_map(|call| {
            let args = call[1].as_array()?;
            (call[0] == "herdr-app" && args.first()? == "do").then(|| {
                (
                    args[1].as_str().unwrap().to_string(),
                    serde_json::from_str(args[2].as_str().unwrap()).unwrap(),
                )
            })
        })
        .collect()
}

const LAST_PANE_CONFIRMATION: &str = "space.close ends its terminals: pass confirmed: true";

fn pane_close_stops(f: &Fixture) -> Vec<String> {
    f.calls()
        .iter()
        .filter_map(|call| {
            (call[0] == "hc" && call[1][0] == "kill")
                .then(|| call[1][1].as_str().unwrap().to_string())
        })
        .collect()
}

fn pane_close_survivors(f: &Fixture) -> Vec<String> {
    let inventory = success(
        Command::new(f.root.join("bin/herdr-app"))
            .arg("ls")
            .env("BERBR_TEST_ROOT", &f.root)
            .output()
            .unwrap(),
    );
    inventory["spaces"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|space| space["tabs"].as_array().unwrap())
        .flat_map(|tab| tab["terminals"].as_array().unwrap())
        .map(|term| term["terminal"].as_str().unwrap().to_string())
        .collect()
}

#[test]
fn done_stops_only_the_last_task_terminal_without_a_tab_or_space_confirmation() {
    let f = pane_close_fixture(serde_json::json!({
        "fail":true, "error":LAST_PANE_CONFIRMATION,
    }));
    let out = f
        .command()
        .args(["done", "test-0", "--yes"])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(
        pane_close_actions(&f),
        vec![("pane.close".into(), serde_json::json!({"pane":"p1"})),]
    );
    assert_eq!(pane_close_stops(&f), ["t1"]);
    assert_eq!(
        fs::read_to_string(f.root.join("stopped-terminal")).unwrap(),
        "t1"
    );
}

#[test]
fn done_does_not_end_new_siblings_after_the_last_pane_close_failed() {
    for growth in ["pane", "tab"] {
        let f = pane_close_fixture(serde_json::json!({
            "fail":true, "error":LAST_PANE_CONFIRMATION, "grow":growth,
        }));
        let out = f
            .command()
            .args(["done", "test-0", "--yes"])
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        // Even if the UI changes at any point, only the original terminal ID
        // is stopped; no confirmed tab/space close can kill its new siblings.
        assert_eq!(
            pane_close_actions(&f),
            vec![("pane.close".into(), serde_json::json!({"pane":"p1"})),]
        );
        assert_eq!(pane_close_stops(&f), ["t1"]);
        assert_eq!(pane_close_survivors(&f), ["other"]);
    }
}

#[test]
fn done_preserves_close_error_details_without_confirming_unrelated_failures() {
    for (scenario, expected) in [
        (
            serde_json::json!({"fail":true,"error":"permission denied"}),
            vec!["permission denied"],
        ),
        (
            serde_json::json!({"fail":true,"error":{"message":"missing pane"}}),
            vec!["missing pane"],
        ),
        (
            serde_json::json!({"fail":true,"error":"request failed","stderr":"backend detail"}),
            vec!["request failed", "backend detail"],
        ),
        (
            serde_json::json!({"fail":true,"stderr":"socket unavailable"}),
            vec!["socket unavailable"],
        ),
        (
            serde_json::json!({"fail":true,"raw_stdout":"plain error"}),
            vec!["plain error"],
        ),
        (
            serde_json::json!({"fail":true}),
            vec!["process exited with"],
        ),
    ] {
        let f = pane_close_fixture(scenario);
        let out = f
            .command()
            .args(["done", "test-0", "--yes"])
            .output()
            .unwrap();
        assert!(!out.status.success());
        let error = String::from_utf8_lossy(&out.stderr);
        for message in expected {
            assert!(error.contains(message), "{error}");
        }
        assert_eq!(pane_close_actions(&f).len(), 1);
        assert_eq!(pane_close_actions(&f)[0].0, "pane.close");
        assert!(pane_close_stops(&f).is_empty());
    }
}

#[test]
fn done_keeps_successful_pane_close_scoped_to_the_pane() {
    let f = pane_close_fixture(serde_json::json!({}));
    let out = f
        .command()
        .args(["done", "test-0", "--yes"])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(
        pane_close_actions(&f),
        vec![("pane.close".into(), serde_json::json!({"pane":"p1"})),]
    );
}

#[test]
fn done_reports_failed_terminal_stop_without_retrying_or_closing_the_space() {
    let f = pane_close_fixture(serde_json::json!({
        "fail":true,"error":LAST_PANE_CONFIRMATION,"kill_error":"stop denied",
    }));
    let out = f
        .command()
        .args(["done", "test-0", "--yes"])
        .output()
        .unwrap();
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("stop denied"));
    assert_eq!(
        pane_close_actions(&f),
        vec![("pane.close".into(), serde_json::json!({"pane":"p1"})),]
    );
    assert_eq!(pane_close_stops(&f), ["t1"]);
}

fn closed_pane_fixture(scenario: Value) -> (Fixture, String) {
    let f = pane_close_fixture(scenario);
    let note = "---\nid: test-0\ntitle: Finished task\ndone: true\nclosed: '2026-01-01'\ntickets: [DEMO-42]\ncustom: preserve\n---\nOriginal findings.\n".to_string();
    fs::write(f.root.join("vault/tasks/test-0.md"), &note).unwrap();
    (f, note)
}

#[test]
fn closed_task_done_dry_run_lists_only_explicitly_tagged_panes_without_mutations() {
    let (f, note) = closed_pane_fixture(serde_json::json!({"extra_agent":true}));
    let plan = success(
        f.command()
            .args(["done", "test-0", "--dry-run", "--json"])
            .output()
            .unwrap(),
    );
    assert_eq!(plan["name"], "test-0");
    assert_eq!(plan["cleanup_only"], true);
    assert_eq!(plan["close_panes"], serde_json::json!(["t1"]));
    for key in [
        "remove",
        "dirty",
        "keep",
        "close_tickets",
        "leave_tickets",
        "blockers",
    ] {
        assert_eq!(plan[key], serde_json::json!([]), "{key}");
    }
    assert_eq!(plan["close_space"], false);
    assert!(pane_close_actions(&f).is_empty());
    assert!(pane_close_stops(&f).is_empty());
    assert_eq!(
        fs::read_to_string(f.root.join("vault/tasks/test-0.md")).unwrap(),
        note
    );
}

#[test]
fn closed_task_done_recovers_ui_once_and_preserves_note_tickets_and_worktrees() {
    let (f, note) = closed_pane_fixture(serde_json::json!({
        "fail":true,"error":LAST_PANE_CONFIRMATION,"extra_agent":true,
    }));
    let tree = f.root.join("repo/.herdr/worktrees/unfinished");
    f.git(
        &f.root.join("repo"),
        &[
            "worktree",
            "add",
            "-qb",
            "unfinished",
            tree.to_str().unwrap(),
        ],
    );
    fs::write(tree.join("uncommitted.txt"), "Unrelated unfinished work").unwrap();
    for _ in 0..2 {
        let out = f
            .command()
            .args(["done", "test-0", "--yes"])
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        assert_eq!(
            fs::read_to_string(f.root.join("vault/tasks/test-0.md")).unwrap(),
            note
        );
        assert_eq!(
            fs::read_to_string(tree.join("uncommitted.txt")).unwrap(),
            "Unrelated unfinished work"
        );
    }
    assert_eq!(pane_close_stops(&f), ["t1"]);
    assert_eq!(pane_close_survivors(&f), ["other"]);
    assert_eq!(
        pane_close_actions(&f),
        vec![("pane.close".into(), serde_json::json!({"pane":"p1"}))]
    );
}

#[test]
fn closed_task_done_never_closes_an_agent_with_another_task_label() {
    let (f, note) = closed_pane_fixture(serde_json::json!({"task_label":"other-task"}));
    let out = f
        .command()
        .args(["done", "test-0", "--yes"])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(pane_close_actions(&f).is_empty());
    assert!(pane_close_stops(&f).is_empty());
    assert_eq!(
        fs::read_to_string(f.root.join("vault/tasks/test-0.md")).unwrap(),
        note
    );
}

#[test]
fn closed_task_done_reports_incomplete_inventory_and_keeps_the_note_unchanged() {
    let (f, note) =
        closed_pane_fixture(serde_json::json!({"inventory_error":"inventory unavailable"}));
    let plan = success(
        f.command()
            .args(["done", "test-0", "--dry-run", "--json"])
            .output()
            .unwrap(),
    );
    assert!(!plan["blockers"].as_array().unwrap().is_empty());
    let out = f
        .command()
        .args(["done", "test-0", "--yes"])
        .output()
        .unwrap();
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("inventory unavailable"));
    assert!(pane_close_actions(&f).is_empty());
    assert_eq!(
        fs::read_to_string(f.root.join("vault/tasks/test-0.md")).unwrap(),
        note
    );
}

#[test]
fn closed_task_done_surfaces_failed_remaining_pane_cleanup() {
    let (f, note) = closed_pane_fixture(serde_json::json!({"fail":true,"error":"close denied"}));
    let out = f
        .command()
        .args(["done", "test-0", "--yes"])
        .output()
        .unwrap();
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("close denied"));
    assert!(pane_close_stops(&f).is_empty());
    assert_eq!(
        fs::read_to_string(f.root.join("vault/tasks/test-0.md")).unwrap(),
        note
    );
}

#[test]
fn closed_task_done_refreshes_labels_before_closing_the_first_pane() {
    let (f, note) = closed_pane_fixture(serde_json::json!({"reassign":true}));
    let out = f
        .command()
        .args(["done", "test-0", "--yes"])
        .output()
        .unwrap();
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("was reassigned"));
    assert!(pane_close_actions(&f).is_empty());
    assert!(pane_close_stops(&f).is_empty());
    assert_eq!(
        fs::read_to_string(f.root.join("vault/tasks/test-0.md")).unwrap(),
        note
    );
    assert_eq!(fs::read_to_string(f.root.join("agent-reads")).unwrap(), "2");
}

#[test]
fn detach_is_local_preserves_note_and_never_closes_the_ticket() {
    let f = Fixture::new();
    let path = f.root.join("vault/tasks/test-0.md");
    let body = "Requirements DEMO-1\n\n## Agent notes\nKeep all history.\n";
    fs::write(&path, format!("---\nid: test-0\ntitle: Example\ntickets: [DEMO-1, DEMO-2]\nworktrees: [/work/demo]\n---\n{body}")).unwrap();
    let out = f
        .command()
        .args(["detach", "DEMO-1", "test-0"])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let note = fs::read_to_string(&path).unwrap();
    assert!(note.ends_with(body));
    assert!(note.contains("worktrees: [/work/demo]"));
    let meta: serde_yaml::Value = serde_yaml::from_str(note.split("---").nth(1).unwrap()).unwrap();
    assert_eq!(meta["tickets"], serde_yaml::to_value(["DEMO-2"]).unwrap());
    assert_eq!(
        meta["excluded_tickets"],
        serde_yaml::to_value(["DEMO-1"]).unwrap()
    );
    assert!(
        !f.root.join("calls.jsonl").exists(),
        "detach must not call Herdr or remote services"
    );
    let out = f
        .command()
        .args(["detach", "DEMO-2", "missing"])
        .output()
        .unwrap();
    assert!(!out.status.success());
    assert_eq!(fs::read_to_string(&path).unwrap(), note);
}

#[test]
fn broken_stdout_pipe_exits_cleanly_without_panicking() {
    let f = Fixture::new();
    let logs = f.root.join("logs");
    for args in [
        vec!["app-snapshot", "--cached"],
        vec!["completions", "zsh"],
        vec!["task", "list", "--json"],
    ] {
        let mut child = f
            .command()
            .env("BERBR_LOG_DIR", &logs)
            .args(&args)
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        // Close the read end immediately so writing to stdout triggers EPIPE.
        drop(child.stdout.take());
        let out = child.wait_with_output().unwrap();
        assert!(
            out.status.success(),
            "{args:?} exited {}: {}",
            out.status,
            String::from_utf8_lossy(&out.stderr)
        );
        assert!(
            !String::from_utf8_lossy(&out.stderr).contains("panicked"),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
    }
    let log = fs::read_to_string(logs.join("berbr.log")).unwrap_or_default();
    assert!(
        !log.contains("panic"),
        "unexpected panic in berbr.log: {log}"
    );
}

#[test]
fn config_debug_flag_logs_read_start_and_logs_command_reads_rotated_files() {
    let f = Fixture::new();
    let logs = f.root.join("logs");
    let config = f.root.join("config.toml");
    fs::write(
        &config,
        format!("debug = true\n{}", fs::read_to_string(&config).unwrap()),
    )
    .unwrap();
    let out = f
        .command()
        .env("BERBR_LOG_DIR", &logs)
        .env_remove("BERBR_DEBUG")
        .args(["app-snapshot", "--cached"])
        .output()
        .unwrap();
    assert!(out.status.success());
    let text = fs::read_to_string(logs.join("berbr.log")).unwrap();
    assert!(
        text.contains(r#"start ["app-snapshot", "--cached"]"#) && text.contains(r#"ok "#),
        "config debug = true must log both start and ok: {text}"
    );
    fs::rename(logs.join("berbr.log"), logs.join("berbr.log.1")).unwrap();
    fs::write(logs.join("berbr.log"), "newest-line\n").unwrap();
    let shown = f
        .command()
        .env("BERBR_LOG_DIR", &logs)
        .args(["logs", "-n", "5"])
        .output()
        .unwrap();
    assert!(shown.status.success());
    let stdout = String::from_utf8_lossy(&shown.stdout);
    assert!(
        stdout.contains("app-snapshot") && stdout.contains("newest-line"),
        "berbr logs should include rotated lines: {stdout}"
    );
}

#[test]
fn done_tree_closes_shell_tabs_standalone_spaces_and_skips_unreachable_remotes_when_forced() {
    let f = Fixture::new();
    let repo = f.root.join("repo");
    fs::write(
        f.root.join("config.toml"),
        format!(
            "[vault]\npath = {:?}\n[[project]]\nname = \"test\"\ntask_dirs = [\"tasks\"]\njira = {{ host = \"http://127.0.0.1:1\", project = \"DEMO\", issue_type = \"Task\" }}\ngitlab = {{ host = \"http://127.0.0.1:1\", project = \"demo/repo\" }}\n[[project.repo]]\npath = {:?}\n",
            f.root.join("vault"),
            repo
        ),
    )
    .unwrap();
    let shell_tree = repo.join(".herdr/worktrees/shell-only");
    let loose_tree = repo.join(".herdr/worktrees/loose-space");
    f.git(
        &repo,
        &[
            "worktree",
            "add",
            "-qb",
            "DEMO-1-shell-only",
            shell_tree.to_str().unwrap(),
        ],
    );
    f.git(
        &repo,
        &[
            "worktree",
            "add",
            "-qb",
            "DEMO-2-loose-space",
            loose_tree.to_str().unwrap(),
        ],
    );
    fs::write(
        f.root.join("bin/herdr-app"),
        format!(
            r#"#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
r=Path(os.environ['BERBR_TEST_ROOT']); a=sys.argv[1:]
with (r/'calls.jsonl').open('a') as fp: fp.write(json.dumps(['herdr-app',a])+'\n')
if a==['ls']:
 print(json.dumps({{'spaces':[
  {{'id':'sp-task','name':'test-0','folder':{repo:?},'machine':None,'tabs':[
   {{'id':'tb-keep','name':'main','folder':{repo:?},'terminals':[{{'terminal':'t-main','pane':'p-main','app':'codex','status':'idle'}}]}},
   {{'id':'tb-shell','name':'shell','folder':{shell:?},'terminals':[{{'terminal':'t-shell','pane':'p-shell','app':None,'status':None}}]}}
  ]}},
  {{'id':'sp-loose','name':'DEMO-2-loose-space','folder':{loose:?},'machine':None,'tabs':[
   {{'id':'tb-loose','name':'shell','folder':{loose:?},'terminals':[{{'terminal':'t-loose','pane':'p-loose','app':None,'status':None}}]}}
  ]}}
 ]}}))
else:
 print(json.dumps({{'ok':True}}))
"#,
            repo = repo,
            shell = shell_tree,
            loose = loose_tree
        ),
    )
    .unwrap();
    fs::write(
        f.root.join("bin/hc"),
        format!(
            r#"#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
r=Path(os.environ['BERBR_TEST_ROOT']); a=sys.argv[1:]
with (r/'calls.jsonl').open('a') as fp: fp.write(json.dumps(['hc',a])+'\n')
if a[:1]==['ls']: print(json.dumps({{'terminals':[]}}))
elif a[:1]==['get']:
 cwd = {shell:?} if a[1]=='t-shell' else ({loose:?} if a[1]=='t-loose' else {repo:?})
 print(json.dumps({{'address':a[1],'cwd':cwd,'foreground':{{'name':'zsh','cwd':cwd}},'labels':{{}}}}))
else: print(json.dumps({{}}))
"#,
            repo = repo,
            shell = shell_tree,
            loose = loose_tree
        ),
    )
    .unwrap();

    // Trailing slash on path + --force skips unreachable Jira/GitLab and closes the shell tab only.
    let out = f
        .command()
        .env("JIRA_TOKEN", "dummy")
        .env("GITLAB_TOKEN", "dummy")
        .args([
            "done",
            "--tree",
            &format!("{}/", shell_tree.display()),
            "--force",
            "--yes",
        ])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(!shell_tree.exists());
    let calls = f.calls();
    assert!(
        calls.iter().any(|c| c[0] == "herdr-app"
            && c[1][0] == "do"
            && c[1][1] == "tab.close"
            && c[1][2].as_str().unwrap().contains("tb-shell")),
        "shell tab in removed worktree must be closed: {calls:?}"
    );
    assert!(
        !calls.iter().any(|c| c[0] == "herdr-app"
            && c[1][0] == "do"
            && c[1][1] == "tab.close"
            && c[1][2].as_str().unwrap().contains("tb-keep")),
        "sibling tab in main checkout must stay open: {calls:?}"
    );

    // Removing the standalone worktree space's checkout closes sp-loose whole.
    fs::write(f.root.join("calls.jsonl"), "").unwrap();
    let out2 = f
        .command()
        .env("JIRA_TOKEN", "dummy")
        .env("GITLAB_TOKEN", "dummy")
        .args(["done", "--tree", "loose-space", "--force", "--yes"])
        .output()
        .unwrap();
    assert!(
        out2.status.success(),
        "{}",
        String::from_utf8_lossy(&out2.stderr)
    );
    assert!(!loose_tree.exists());
    let calls2 = f.calls();
    assert!(
        calls2.iter().any(|c| c[0] == "herdr-app"
            && c[1][0] == "do"
            && c[1][1] == "space.close"
            && c[1][2].as_str().unwrap().contains("sp-loose")),
        "standalone worktree space must be closed: {calls2:?}"
    );
}
