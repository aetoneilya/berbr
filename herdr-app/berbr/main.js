import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, Textarea, TextareaState, TextView, ScrollHandle } from "gpui-base";
import { appHome, checking, exec, focused, spaces, agents, panes, terminals, theme, run, props,
  openOverlay, closeOverlay, notify, shared, setShared, nextCommand, hc, settings } from "herdr";
import { forgeName, changeKind, changeNumber, githubIssue, walk, sectionLabels, taskSpace, rowMenu, taskDetail, agentIdentity, agentRole,
  normalizeTicketState, ticketTitle,
  cleanCliText, isClosedTicket, newTaskArgs, freeTickets,
  agentActivity, isGenericWaitingTitle, formatElapsed, blockedPrompt, mrFlags, mrPills, mrListPills, mrSectionLabels, groupMrSections, focusedTask, focusedTree, treeFocusTarget, jumpItems, matchJump, closePlan, PanelModel, treeMarks, isMergedTree, mergedPlan, backendClosePlan } from "./model.js";
import { icon, iconButton, button, choiceButton, countBadge, chip, sectionHeader, statusMark, kbd, pill, tag, tint, keyboardControl } from "./ui.js";
import { formView, initNote, noteKey } from "./forms.js";
import { initArtifacts, loadArtifacts, refreshArtifacts, artifactItems, renderArtifact, setArtifactsExpanded, artifactsExpanded, openArtifactFolder } from "./artifacts.js";
import { log, logRun, setDebug } from "./log.js";
import {combineProjects, protectSpaceBindings, scopeSummary, ProjectLoader, spaceBindingBlocker} from "./scope.js";
import {boardFilters, viewSwitcher, scopePicker} from "./filters.js";

// Worktree groups and the resource strip are parted by a hairline with this much air on each side.
const TASK_GROUP_GAP = 8;

export default class Berbr extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.binary = p.binary ?? `${appHome()}/mods/berbr/berbr`;
    this.form = p.form ?? null;
    this.setupAgent = "codex"; this.setupGithub = false;
    this.project = p.project ?? shared("berbr.project") ?? null;
    this.view = this.form ? "tasks" : this.savedView(this.project);
    this.viewQueries = {tasks:"", mrs:""}; this.viewSelections = {};
    this.mrAll = false;
    this.scopeProjects = null; this.scopeErrors = new Map(); this.scopeEpoch = 0; this.scopeBindings = new Map();
    this.snapshotLoader = new ProjectLoader(async (project, cached) => {
      const data = JSON.parse(await this.cli(["app-snapshot", ...(cached ? ["--cached"] : [])], project));
      if (project && data.project !== project && !data.setup_required) throw new Error("Snapshot belongs to another project");
      return data;
    }, (project, epoch) => epoch === this.scopeEpoch && (!this.data || (this.scopeProjects === null ? project === this.project : this.scopeProjects.includes(project))));
    this.filtersOpen = false; this.filtersSection = null; this.filtersTriggerHovered = false;
    this.scopeOpen = false; this.scopeTriggerHovered = false;
    if (!this.form) try {
      const saved = JSON.parse(localStorage.getItem("berbr.projects"));
      if (Array.isArray(saved) && saved.every(name => typeof name === "string")) this.scopeProjects = [...new Set(saved)];
      const bindings = JSON.parse(localStorage.getItem("berbr.spaceBindings"));
      if (Array.isArray(bindings)) this.scopeBindings = new Map(bindings.filter(entry => Array.isArray(entry) && typeof entry[0] === "string" &&
        typeof entry[1]?.space === "string" && Array.isArray(entry[1]?.peers) && entry[1].peers.every(key => typeof key === "string")));
    } catch (_) { /* Storage is optional. */ }
    if (this.scopeProjects?.length === 1) this.view = this.savedView(this.scopeProjects[0]);
    this.pendingProject = null;
    this.snapshots = new Map(); // the last one of every project shown, for instant switching
    this.data = null; this.error = null; this.busy = false; this.loading = false;
    this.expandedBanners = new Map();
    this.filter = ""; this.all = false; this.selected = null; this.hovered = null;
    this.expanded = null; this.busyAction = null;
    this.blockedReasons = new Map(); this.panelModel = new PanelModel();
    this.promptQueue = []; this.promptWorkers = 0;
    this.jumpIndex = 0; this.jumpQuery = "";
    this.menuIndex = 0; this.pickerIndex = 0;
    if (this.form === "menu") this.menuItems = rowMenu(p.row, {spaces:spaces(), mr:p.mr, live:p.live, tree:p.tree, hasService:p.hasService, hasHistory:p.hasHistory, task:p.taskRow});
    if (this.form === "done") this.closePlan = p.plan ?? closePlan(p.row, spaces());
    if (this.form === "remove-merged") this.bulkPlan = mergedPlan(p.trees);
    this.history = new Set(); this.subtasks = new Set(); this.ticketLists = new Set(); this.mergedTreesOpen = new Set(); this.stateExpanded = new Set();
    this.mrCollapsed = new Set();
    try {
      const savedMr = JSON.parse(localStorage.getItem("berbr.mrCollapsed"));
      if (Array.isArray(savedMr)) this.mrCollapsed = new Set(savedMr.filter(id => Object.keys(mrSectionLabels).includes(id)));
    } catch (_) { /* Storage is optional. */ }
    try {
      const saved = JSON.parse(localStorage.getItem("berbr.expanded"));
      if (typeof saved === "string") this.expanded = saved;
    } catch (_) { /* Storage is optional. */ }
    this.collapsed = new Set(["cleanup"]);
    try {
      const saved = JSON.parse(localStorage.getItem("berbr.collapsed"));
      if (Array.isArray(saved)) {
        this.collapsed = new Set(saved.map(id => id === "unsorted" ? "cleanup" : id === "ideas" ? "todo" : id)
          .filter(id => Object.keys(sectionLabels).includes(id)));
        if (JSON.stringify(saved) !== JSON.stringify([...this.collapsed]))
          localStorage.setItem("berbr.collapsed", JSON.stringify([...this.collapsed]));
      }
    } catch (_) { /* Storage is optional. */ }
    this.fixedContext = Boolean(this.form) || p.opening !== undefined;
    this.opening = p.opening !== undefined ? p.opening : focused();
    this.currentFocus = focused();
    this.cwd = p.cwd ?? this.opening?.cwd ?? null;
    this.handle = cx.focus_handle();
    this.filtersFocus = cx.focus_handle();
    this.scopeFocus = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.revealed = null; this.revealedAt = -1;
    this.handle.focus();
    initArtifacts(this, cx);
    if (this.form === "note") { initNote(this, cx); return; }
    this.inputs = {}; this.values = {}; this.searchFocused = false;
    const placeholders = {repo:"/path/to/local/repository", projectName:"Project name (optional)", search: {jump:"Jump to…", projects:"Filter projects"}[this.form] ?? "Filter tasks", title: this.form === "new" ? "Type a name, a branch, or a Jira key or link" : "What are you working on?",
      ticket: "DEMO-123", ...(this.form === "new"
        ? {description:"Describe the task: context, goal, links. Berbr names the task and its branch from it."}
        : {name:"Automatic"}) };
    for (const key of Object.keys(placeholders)) {
      const value = p.prefill?.[key] ?? "";
      const input = key === "description" ? TextareaState.new({value, placeholder:placeholders[key], rows:4})
        : InputState.new({value, placeholder:placeholders[key]});
      this.values[key] = value;
      input.on("change", (_event, cx) => {
        this.values[key] = input.value();
        if (this.form === "new") {
          this.created = false; this.error = null;
          if (key === "title") this.ticket = null;
        }
        if (key === "search") this.filter = input.value();
        if (key === "search") this.pickerIndex = 0;
        if (key === "search" && this.form === "jump") { this.jumpQuery = input.value(); this.jumpIndex = 0; }
        cx.notify();
      });
      input.on("submit", (event, cx) => {
        if (this.data?.setup_required && ["repo", "projectName"].includes(key)) this.submitSetup(cx);
        if (this.form === "jump" && key === "search") this.chooseJump(cx);
        if (["projects", "attach-task"].includes(this.form) && key === "search") this.choosePicker(cx);
        // A textarea can consume Cmd-Enter and emit a secondary submit instead.
        if (this.form === "new" && (["title", "ticket"].includes(key) || (key === "description" && event.secondary))) this.submitNew(cx);
        if (this.form === "rename" && key === "title") this.submitRename(cx);
        if (this.form === "ticket" && key === "ticket") this.submitTicket(cx, true);
      });
      if (key === "search") {
        input.on("focus", (_event, cx) => { this.searchFocused = true; cx.notify(); });
        input.on("blur", (_event, cx) => { this.searchFocused = false; cx.notify(); });
      }
      this.inputs[key] = input;
    }
    if (!this.form) {
      const input = this.inputs.mrSearch = InputState.new({value:"", placeholder:"Filter MRs"});
      input.on("change", (_event, cx) => {this.filter = input.value(); cx.notify();});
      input.on("focus", (_event, cx) => {this.searchFocused = true; cx.notify();});
      input.on("blur", (_event, cx) => {this.searchFocused = false; cx.notify();});
    }
    this.agent = p.agent ?? "codex"; this.worktree = true;
    // "smart" is the internal key for the description-only Generate tab.
    this.source = p.prefill?.ticket ? (githubIssue(p.prefill.ticket) ? "github" : "jira") : "smart";
    this.ticket = p.prefill?.ticket ?? null;
    this.newTicket = false; this.createMore = false; this.choosing = null;
    if (this.form === "new") {
      this.created = false; this.choiceIndex = 0; this.choiceWidths = {};
      this.choiceFocus = {project:cx.focus_handle(), agent:cx.focus_handle(), list:cx.focus_handle()};
    }
    this.generationAgent = "claude";
    this.namingExpanded = false; this.namingDirty = false; this.settingsLoading = false;
    if (this.form === "settings") this.loadSettings(cx);
    if (!this.form) {
      if (!checking()) this.refresh(cx, true);
      cx.timer.every(1000, cx => {
        this.syncFocus(cx);
        const live = this.liveState();
        this.syncBlocked(live.rows, cx, false, live);
      });
      cx.timer.every(30000, cx => {
        this.withLive(live => {
          this.refresh(cx, true);
          if (live.rows.some(row => row.kind === "task" && live.signal(row).working)) cx.notify();
        });
      });
      cx.timer.every(300000, cx => this.refresh(cx));
      cx.spawn(async cx => {
        for (;;) {
          const command = await nextCommand();
          if (command === "refresh") this.refresh(cx, true);
          if (command === "new") this.formOverlay("new");
          if (command === "tasks" || command === "mrs") this.switchView(command, cx);
          if (command === "filters") {this.filtersOpen = true; this.filtersFocus.focus();}
          if (command === "details") this.withLive(() => { const row = this.chosen(); if (row) this.showDetails(row, cx); });
          if (command === "focus") { this.handle.focus(); this.receiveJump(cx); }
          if (command === "jump") this.openJump();
          if (command === "navigate") this.receiveJump(cx);
          cx.notify();
        }
      });
    } else if (this.form === "jump") {
      this.jumpEntries = jumpItems(p.snapshot, p.agents ?? []); this.inputs.search.focus();
    } else if (["projects", "attach-task"].includes(this.form)) {
      this.inputs.search.focus();
    } else if (this.form === "new") this.inputs[this.source === "smart" ? "description" : "title"].focus();
    else if (this.form === "rename") this.inputs.title.focus();
    else if (this.form === "ticket") this.inputs.ticket.focus();
    if (["done", "remove-merged"].includes(this.form)) this.loadClosePlan(cx);
  }

  submitSetup(cx) {
    const repo = this.values.repo?.trim();
    if (!repo || this.busy) { if (!repo) this.error = "Choose a local Git repository."; cx.notify(); return; }
    this.busy = true; this.error = null;
    cx.spawn(async cx => {
      try {
        const result = JSON.parse(await this.cli(["init", "--repo", repo, "--agent", this.setupAgent,
          ...(this.values.projectName?.trim() ? ["--name", this.values.projectName.trim()] : []), ...(this.setupGithub ? ["--github"] : [])]));
        this.project = result.project; setShared("berbr.project", result.project);
        this.data = null; this.scopeBase = null; this.cwd = result.cwd;
        this.scopeProjects = null; this.scopeEpoch++; this.scopeErrors.clear(); this.snapshots.clear();
        try {localStorage.setItem("berbr.projects", "null");} catch (_) { /* Storage is optional. */ }
        // An older cached snapshot must not win over the completed connection.
        this.load = (this.load ?? 0) + 1; this.loading = false; this.didOnline = false;
        this.busy = false; this.refresh(cx);
      } catch (error) { this.error = String(error.message ?? error); this.busy = false; }
      cx.notify();
    });
  }

  actionContext(project = this.project) {
    const opening = this.fixedContext ? this.opening : focused();
    const projectCwd = this.data?.projects?.find(item => item.name === project)?.cwd;
    return {opening, cwd:project !== this.project ? projectCwd ?? this.cwd : this.fixedContext ? this.cwd : opening?.cwd ?? projectCwd ?? this.cwd};
  }

  syncFocus(cx) {
    const next = focused(), previous = this.currentFocus;
    if (["space", "tab", "terminal", "cwd"].every(key => next?.[key] === previous?.[key])) return;
    this.currentFocus = next;
    if (!this.panelFocused() && ["space", "terminal"].some(key => next?.[key] !== previous?.[key])) {
      const task = focusedTask(this.data?.rows, next, spaces(), agents());
      if (task && this.view === "tasks") { this.pointerSelected = null; this.selected = this.followedSelection = task.id; }
    }
    cx.notify();
  }

  async cli(args, options = {}) {
    options ??= {};
    const project = typeof options === "string" ? options : options.project ?? this.project;
    const context = typeof options === "string" ? this.actionContext(project) : options.context ?? this.actionContext(project);
    const env = ["-u", "HERDR_PLUGIN_CONTEXT_JSON", "-u", "HERDR_PLUGIN_ROOT", "-u", "HERDR_ENV", "-u", "HERDR_WORKSPACE_ID", "-u", "HERDR_TAB_ID", "-u", "HERDR_PANE_ID", "-u", "HC_TERMINAL_ID", "BERBR_BACKEND=herdr-app", "NO_COLOR=1"];
    const {opening, cwd} = context;
    const fallback = context.fallback ?? this.data?.projects?.find(item => item.name === project)?.cwd;
    // Clear inherited caller ids too: a mod pane can have no terminal.
    if (opening?.space) env.push(`HERDR_WORKSPACE_ID=${opening.space}`);
    if (opening?.tab) env.push(`HERDR_TAB_ID=${opening.tab}`);
    if (opening?.terminal) env.push(`HERDR_PANE_ID=${opening.terminal}`);
    // Load the same login/interactive environment as the existing terminal TUI.
    // All user values stay argv entries; the shell only forwards "$@".
    const command = ["-lic", 'exec "$@"', "berbr-env", "env", ...env, this.binary,
      ...(project ? ["--project", project] : []), ...args];
    const started = Date.now();
    let result, retried = null;
    try {
      try {
        result = await exec("zsh", command, cwd ? {cwd} : {});
      } catch (error) {
        // The focused terminal can sit in a folder that is gone (a removed worktree):
        // nothing starts there, so run from the project instead.
        if (!cwd || !/os error 2\b/.test(String(error?.message ?? error))) throw error;
        retried = {to:fallback && fallback !== cwd ? fallback : null};
        result = await exec("zsh", command, retried.to ? {cwd:retried.to} : {});
      }
    } catch (error) {
      logRun(args, {cwd, ms:Date.now() - started, error:String(error?.message ?? error), retried});
      throw error;
    }
    // Logging is best effort. Its shared queue may still be waiting on another
    // view's write; it must never keep a finished command (and its UI) pending.
    logRun(args, {cwd, ms:Date.now() - started, code:result.code, retried});
    if (result.code !== 0) {
      const fallback = result.code < 0
        ? `berbr ended without an exit status (code ${result.code}); no diagnostic output was captured`
        : `berbr exited ${result.code}`;
      const message = cleanCliText(result.stderr) || cleanCliText(result.stdout) || fallback;
      log(`berbr ${args[0]}: ${message}`);
      throw new Error(message);
    }
    return result.stdout;
  }

  refresh(cx, cached = false, forcePrompts = false) {
    if (this.loading || this.busy) return;
    if (this.scopeProjects !== null && this.data) {this.refreshScope(cx, cached); return;}
    const desired = shared("berbr.project");
    if (desired && desired !== this.project) { this.switchProject(desired, cx); return; }
    this.loading = true;
    const live = this.liveState();
    this.syncBlocked(live.rows, cx, forcePrompts, live);
    const requestedProject = this.project;
    const load = this.load = (this.load ?? 0) + 1;
    cx.spawn(async cx => {
      try {
        const data = await this.snapshotLoader.request(this.project, cached, this.scopeEpoch);
        if (load !== this.load) return; // another project was chosen meanwhile
        const desired = shared("berbr.project");
        if (desired && desired !== requestedProject && desired !== data.project) {
          this.loading = false; this.switchProject(desired, cx); return;
        }
        if (this.project !== data.project) this.view = this.savedView(this.scopeProjects?.length === 1 ? this.scopeProjects[0] : data.project);
        this.project = data.project;
        this.agent = data.projects?.find(project => project.name === data.project)?.agent ?? "codex";
        if (data.settings) setShared("berbr.settings", data.settings);
        setShared("berbr.project", this.project);
        const firstData = !this.data;
        this.data = data; this.scopeBase = data; this.contextRow = null; this.error = null;
        this.rememberAgents(data);
        this.snapshots.set(data.project, data);
        this.composeScope();
        setDebug(data.debug);
        if (firstData) this.focusInitial(this.data, cx);
        refreshArtifacts(this, cx);
      } catch (error) {
        if (load !== this.load) return;
        this.error = String(error.message ?? error);
      }
      this.loading = false;
      const live = this.liveState();
      this.syncBlocked(live.rows, cx, false, live); cx.notify();
      if (cached && this.scopeProjects !== null) {this.didOnline = false; this.refreshScope(cx, true);}
      else if (cached && !this.didOnline) { this.didOnline = true; this.refresh(cx); }
    });
  }

  // A load still running for the old project is dropped, not waited for. The
  // project's last snapshot shows at once; the fresh one replaces it.
  switchProject(name, cx) {
    if (this.busy || name === this.project) return;
    this.loading = false;
    this.scopeEpoch++;
    this.scopeProjects = null; this.scopeErrors.clear();
    try {localStorage.setItem("berbr.projects", "null");} catch (_) { /* Storage is optional. */ }
    this.project = name; this.selected = null; this.didOnline = false;
    this.view = this.savedView(name); this.viewSelections = {};
    this.viewQueries = {tasks:"", mrs:""}; this.clearSearch();
    this.inputs.mrSearch.set_value(""); this.mrAll = false;
    this.contextRow = null;
    this.setExpanded(null, cx);
    this.cwd = this.data?.projects?.find(project => project.name === name)?.cwd ?? null;
    this.data = this.snapshots.get(name) ?? null;
    if (this.data) {this.composeScope(); this.focusInitial(this.data, cx);}
    this.refresh(cx, true);
  }

  composeScope() {
    const selected = this.scopeProjects ?? [this.project];
    const data = selected.map(name => this.snapshots.get(name)).filter(Boolean);
    const errors = new Map([...this.scopeErrors].filter(([name]) => selected.includes(name)));
    const known = [...this.snapshots.values()];
    this.data = this.scopeProjects === null && data.length
      ? protectSpaceBindings(data[0], known, this.scopeBindings)
      : combineProjects(data, this.scopeBase ?? this.data, errors, known, this.scopeBindings);
    try {localStorage.setItem("berbr.spaceBindings", JSON.stringify([...this.scopeBindings]));} catch (_) { /* Storage is optional. */ }
  }

  setProjectFilter(names, cx) {
    if (this.busy) return;
    if (this.data && !this.data.scope_projects) {
      this.scopeBase = this.data;
      this.snapshots.set(this.data.project ?? this.project, this.data);
    }
    const previousProject = this.viewProject();
    const known = new Set((this.data?.projects ?? []).map(project => project.name));
    this.scopeProjects = [...new Set(names)].filter(name => known.has(name));
    this.scopeEpoch++;
    if (this.scopeProjects.length === 1 && this.viewProject() !== previousProject) {
      this.viewQueries[this.view] = this.filter;
      this.view = this.savedView(this.viewProject());
      this.filter = this.viewQueries[this.view]; this.searchInput().set_value(this.filter);
    }
    try {localStorage.setItem("berbr.projects", JSON.stringify(this.scopeProjects));} catch (_) { /* Storage is optional. */ }
    this.load = (this.load ?? 0) + 1; this.loading = false; this.didOnline = false;
    this.selected = null; this.contextRow = null; this.viewSelections = {};
    this.setExpanded(null, cx); this.composeScope(); cx.notify();
    this.refreshScope(cx, true);
  }

  refreshScope(cx, cached) {
    if (this.loading || this.busy || this.scopeProjects === null) return;
    const selected = [...this.scopeProjects], epoch = this.scopeEpoch, load = this.load = (this.load ?? 0) + 1;
    this.loading = selected.length > 0;
    if (!selected.length) {this.composeScope(); cx.notify(); return;}
    cx.spawn(async cx => {
      // The shared loader bounds all epochs to two backends. Every result and
      // reused request belongs to the current selection epoch.
      for (let start = 0; start < selected.length; start += 2) {
        const results = await Promise.allSettled(selected.slice(start, start + 2).map(project => this.snapshotLoader.request(project, cached, epoch)));
        if (load !== this.load) return;
        results.forEach((result, index) => {
          const project = selected[start + index];
          if (result.status === "fulfilled") {this.rememberAgents(result.value); this.snapshots.set(project, result.value); this.scopeErrors.delete(project);}
          else this.scopeErrors.set(project, String(result.reason?.message ?? result.reason));
        });
        this.composeScope(); refreshArtifacts(this, cx); cx.notify();
      }
      if (load !== this.load) return;
      this.loading = false; cx.notify();
      if (cached && !this.didOnline) {this.didOnline = true; this.refreshScope(cx, false);}
    });
  }

  /** What a project shows first: the task of the focused terminal, else the last expanded one. */
  focusInitial(data, cx) {
    if (this.view === "mrs") return;
    const flat = walk(data.rows);
    const task = focusedTask(data.rows, this.actionContext().opening, spaces(), agents());
    this.selected = task?.id ?? this.expanded;
    if (task) this.setExpanded(task.id, cx);
    if ((task ?? flat.find(row => row.id === this.expanded))?.done) this.all = true;
  }

  liveState() {
    if (this.renderLive) return this.renderLive;
    return this.panelModel.update(this.data, agents(), spaces(), {
      query:this.filter, showDone:this.all, collapsed:this.collapsed, expanded:this.expanded,
    });
  }

  withLive(action) {
    const previous = this.renderLive;
    this.renderLive = this.liveState();
    try { return action(this.renderLive); }
    finally { this.renderLive = previous; }
  }

  signal(row) { return this.liveState().signal(row); }

  activity(agent, treeName) {
    if (!agent) return {text:"", elapsed:""};
    const live = this.liveState();
    live.activities ??= new Map();
    const key = agent.address;
    if (!live.activities.has(key) || live.activities.get(key)?.seq !== agent.seq || live.activities.get(key)?.treeName !== treeName) {
      const tab = live.spaces.find(space => space.id === agent.space)?.tabs?.find(tab => tab.id === agent.tab);
      live.activities.set(key, {seq:agent.seq, treeName, text:agentActivity(agent.title, agent.app ?? agent.program?.name, treeName),
        since:tab?.working_since});
    }
    const activity = live.activities.get(key);
    return {text:activity.text, elapsed:formatElapsed(activity.since == null ? null : Date.now() - activity.since)};
  }

  clearBlocked(address, cx) {
    this.blockedReasons.delete(address);
    if (this.replyFocused?.endsWith(`/waiting/${address}`)) {
      this.replyFocused = null; this.handle.focus(); cx.notify();
    }
  }

  syncBlocked(rows, cx, force = false, live = this.liveState()) {
    for (const [address, entry] of this.blockedReasons) {
      const agent = live.live.get(address);
      if (!agent || agent.status !== "blocked" || (!entry.busy && agent.seq !== entry.seq))
        this.clearBlocked(address, cx);
    }
    // Read the expanded/selected task first, then the other displayed tasks.
    const tasks = rows.filter(row => row.kind === "task");
    const priority = tasks.filter(row => row.id === this.expanded || row.id === this.selected);
    const blocked = new Map([...priority, ...tasks].flatMap(row => live.signal(row).agents)
      .filter(agent => agent.status === "blocked" && agent.address).map(agent => [agent.address, agent]));
    // An automatic snapshot arriving mid-read must not cancel a manual refresh pass.
    if (force || !this.promptScan || !this.promptForce) {
      this.promptScan = blocked.values(); this.promptForce = force;
    }
    this.fillPromptQueue();
    while (this.promptWorkers < 4 && this.promptWorkers < this.promptQueue.length) {
      this.promptWorkers++;
      cx.spawn(async cx => {
        try {
          for (;;) {
            this.fillPromptQueue();
            const job = this.promptQueue.shift();
            if (!job) break;
            const {address, entry} = job;
            const latest = agents().find(agent => agent.address === address);
            if (this.blockedReasons.get(address) !== entry || latest?.status !== "blocked" || latest.seq !== entry.seq) continue;
            try {
              const [info, screen] = await Promise.all([hc(["get", address]), hc(["read", address])]);
              let status;
              try { if (info.code === 0) status = JSON.parse(info.stdout).status; } catch (_) { /* Older cores may not report a message. */ }
              Object.assign(entry, blockedPrompt(status, screen.code === 0 ? screen.stdout : ""));
            } catch (_) { /* An unreadable prompt still needs the person. */ }
            const current = agents().find(agent => agent.address === address);
            if (this.blockedReasons.get(address) !== entry || current?.status !== "blocked" || current.seq !== entry.seq) continue;
            entry.loading = false; entry.readAt = Date.now(); cx.notify();
          }
        } finally { this.promptWorkers--; }
      });
    }
  }

  fillPromptQueue() {
    while (this.promptScan && this.promptQueue.length < 64) {
      const {value:agent, done} = this.promptScan.next();
      if (done) { this.promptScan = null; break; }
      const previous = this.blockedReasons.get(agent.address);
      if (previous?.busy || previous?.loading || (!this.promptForce && previous &&
          previous.seq === agent.seq && Date.now() - previous.readAt < 300000)) continue;
      const entry = {...previous, seq:agent.seq, reason:previous?.reason ?? {kind:"waiting"},
        choices:previous?.choices ?? [], loading:true};
      this.blockedReasons.set(agent.address, entry);
      this.promptQueue.push({address:agent.address, entry});
    }
  }

  waitingItems(task) {
    if (task.done) return [];
    return this.signal(task).agents.filter(agent => agent.status === "blocked" && agent.address).map(agent => ({
      id:`${task.id}/waiting/${agent.address}`, kind:"waiting", parent:task, agent,
    }));
  }

  replyTo(item, cx) {
    const entry = this.blockedReasons.get(item.agent.address);
    if (!entry || entry.busy || this.busy) return;
    this.selected = item.id;
    if (!entry.input) {
      entry.input = InputState.new({value:"", placeholder:"Reply to agent"});
      entry.input.on("submit", (_event, cx) => this.answerAgent(item, entry.input.value(), cx, true));
      entry.input.on("focus", () => { this.replyFocused = item.id; });
      entry.input.on("blur", () => { this.replyFocused = null; });
    }
    entry.reply = true; entry.input.focus(); cx.notify();
  }

  answerAgent(item, value, cx, reply = false) {
    const address = item.agent.address, entry = this.blockedReasons.get(address);
    const current = agents().find(agent => agent.address === address);
    if (!entry || entry.busy || entry.loading || this.busy || !String(value).trim() ||
        current?.status !== "blocked" || current.seq !== entry.seq ||
        (!reply && !entry.choices.some(choice => choice.key === value))) return;
    entry.busy = true; entry.feedback = null; cx.notify();
    cx.spawn(async cx => {
      try {
        const result = await hc([reply ? "send" : "keys", address, value]);
        if (result.code !== 0) throw new Error(result.stderr?.trim() || "Could not answer agent");
        await cx.sleep(1000);
        const info = await hc(["get", address]);
        if (info.code !== 0) throw new Error("Could not check answer — go to agent");
        const status = JSON.parse(info.stdout).status;
        if (!status?.state || (status.state === "blocked" && typeof status.msg !== "string"))
          throw new Error("Could not check answer — go to agent");
        if (this.blockedReasons.get(address) !== entry) return;
        if (status?.state === "blocked" && status.msg === entry.msg) {
          entry.seq = agents().find(agent => agent.address === address)?.seq;
          entry.feedback = "Not answered — go to agent";
        } else if (status?.state === "blocked") {
          const screen = await hc(["read", address]);
          Object.assign(entry, blockedPrompt(status, screen.code === 0 ? screen.stdout : ""));
          entry.seq = agents().find(agent => agent.address === address)?.seq;
          entry.reply = false;
        } else this.blockedReasons.delete(address);
        if (reply && entry.input.value() === value) entry.input.set_value("");
      } catch (error) { entry.feedback = String(error.message ?? error); }
      finally {
        entry.busy = false;
        if (reply && this.replyFocused === item.id) { this.replyFocused = null; this.handle.focus(); }
        cx.notify();
      }
    });
  }

  waitingCard(t, item, {nested = false} = {}) {
    const entry = this.blockedReasons.get(item.agent.address);
    if (!entry || (!entry.question && !entry.feedback)) return div();
    const disabled = this.busy || entry.busy || entry.loading;
    const selected = this.panelFocused() && this.selected === item.id;
    const small = (id, label, action) => button(t, `${item.id}/${id}`, label, action, "ghost", disabled)
      .h(24).px(6).min_w(0).max_w("100%").truncate();
    // In task details, the question text shares the agent text column:
    // 18 inset + 6 row padding + 14 icon + 6 gap - 8 card padding - 1 border.
    return v_flex().id(item.id).mx(8).ml(nested ? 35 : 28).mb(6).px(8).py(7).gap(6).min_w(0).rounded(8)
      .border_1().border_color(selected ? t.accent : tint(t.blocked, "3c", t.border))
      .bg(tint(t.blocked, "0e", t.raised))
      .on_click((_event, cx) => {cx.stop_propagation(); this.selected = item.id; this.handle.focus(); cx.notify();})
      .child(div().text_size(12).text_color(t.foreground).line_height(1.35).max_h(49).overflow_hidden()
        .whitespace_normal().child(entry.question ?? ""))
      .child(h_flex().gap(5).min_w(0).items_center().flex_wrap()
        .children(entry.choices.map(choice =>
          choiceButton(t, `${item.id}/${choice.key}`, choice.key,
            choice.label.length > 30 ? choice.label.slice(0, 29) + "…" : choice.label,
            cx => this.answerAgent(item, choice.key, cx), disabled).tooltip(choice.label)))
        .when(entry.choices.length > 0, el => el.child(div().flex_1().min_w(4)))
        .child(small("reply", "Reply", cx => this.replyTo(item, cx)))
        .child(small("focus", "Go to agent", () => run("agent.focus", {terminal:item.agent.address}))))
      .when(Boolean(entry.reply), el => el.child(div().min_w(0)
        .on_click((_event, cx) => cx.stop_propagation())
        .child(Input.new(entry.input).h(26).w_full().min_w(0).px(6)
          .text_size(12).bg(t.background).text_color(t.foreground))))
      .when(Boolean(entry.feedback), el => el.child(div().text_size(11).text_color(t.dim).whitespace_normal().child(entry.feedback)));
  }

  attention(agent) {
    if (agent?.status === "done") return "Finished · review";
    const reason = this.blockedReasons.get(agent?.address)?.reason;
    if (reason?.kind === "permission") return `Asks permission${reason.detail ? ` · ${reason.detail}` : ""}`;
    if (reason?.kind === "question") return `Asks: ${reason.detail}`;
    return "Waiting for you";
  }

  sections() {
    return this.liveState().visible;
  }

  viewProject() { return this.scopeProjects?.length === 1 ? this.scopeProjects[0] : this.project; }

  savedView(project) {
    try { return localStorage.getItem(`berbr.view.${project}`) === "mrs" ? "mrs" : "tasks"; }
    catch (_) { return "tasks"; }
  }

  searchInput() { return this.view === "mrs" && !this.form ? this.inputs.mrSearch : this.inputs.search; }

  clearSearch() {
    this.filter = ""; this.values.search = ""; this.searchInput().set_value("");
  }

  switchView(view, cx) {
    if (this.busy || this.view === view || !["tasks", "mrs"].includes(view)) return;
    this.viewQueries[this.view] = this.filter;
    this.viewSelections[this.view] = this.selected;
    this.view = view; this.contextRow = null;
    this.filter = this.viewQueries[view]; this.searchInput().set_value(this.filter);
    this.selected = this.viewSelections[view] ?? null;
    try { if (this.viewProject()) localStorage.setItem(`berbr.view.${this.viewProject()}`, view); } catch (_) { /* Storage is optional. */ }
    this.handle.focus(); cx.notify();
  }

  mrSections() {
    return groupMrSections(this.liveState().mrs, {
      showCompleted:this.mrAll, query:this.filter, collapsed:this.mrCollapsed,
    });
  }

  toggleMrSection(id, cx, expanded = this.mrCollapsed.has(id)) {
    if (this.busy) return;
    if (expanded) this.mrCollapsed.delete(id); else this.mrCollapsed.add(id);
    try { localStorage.setItem("berbr.mrCollapsed", JSON.stringify([...this.mrCollapsed])); } catch (_) { /* Storage is optional. */ }
    cx.notify();
  }

  mrRows() {
    return this.mrSections().flatMap(section => section.expanded ? section.rows : []);
  }

  toggleCompleted(cx) {
    if (this.view === "mrs") this.mrAll = !this.mrAll;
    else this.all = !this.all;
    cx.notify();
  }

  rows(sections = null) { return this.withLive(() => this.view === "mrs" ? this.mrRows() : this.rowItems(sections ?? this.sections())); }

  rowItems(sections) {
    return sections.flatMap(section => [
      {id:`section-${section.id}`, kind:"section", section:section.id},
      ...(section.expanded ? section.rows.flatMap(row => {
        const waiting = row.kind === "task" ? this.waitingItems(row).filter(item => this.blockedReasons.get(item.agent.address)?.question) : [];
        const details = row.id === this.expanded
          ? (row.kind === "task" ? this.detailItems(row) : this.looseItems(row)).filter(item => item.action) : [];
        if (!details.length) return [row, ...waiting];
        const unmatched = waiting.filter(prompt => !details.some(item => item.type === "agent" && item.live?.address === prompt.agent.address));
        const footer = details.findIndex(item => item.footer);
        const split = footer < 0 ? details.length : footer;
        const withPrompts = items => items.flatMap(item => [item,
          ...waiting.filter(prompt => item.type === "agent" && item.live?.address === prompt.agent.address)]);
        return [row, ...withPrompts(details.slice(0, split)), ...unmatched, ...withPrompts(details.slice(split))];
      }) : []),
    ]);
  }
  chosen() { return this.rows().find(row => row.id === this.selected)
    ?? (this.contextRow?.id === this.selected ? this.contextRow : undefined); }

  openJump() {
    if (!this.busy) this.formOverlay("jump", {snapshot:this.data, agents:agents()});
  }

  jumpMatches() { return matchJump(this.jumpEntries ?? [], this.jumpQuery); }

  pickerMatches() {
    const p = props() ?? {}, query = this.filter.trim().toLowerCase();
    return (this.form === "projects" ? p.projects ?? [] : p.tasks ?? [])
      .filter(item => [item.name, item.title, item.task].filter(Boolean).join(" ").toLowerCase().includes(query));
  }

  choosePicker(cx, item = this.pickerMatches()[this.pickerIndex]) {
    if (!item || this.busy || this.pickerChosen) return;
    if (this.form === "projects") {
      this.pickerChosen = true;
      setShared("berbr.project", item.name); closeOverlay(props().overlay);
    } else {
      if (!props()?.ticket || !item.task) { this.error = "Ticket or task name is unavailable."; cx.notify(); return; }
      this.perform(cx, ["attach", props().ticket, item.task], {close:true, action:`attach-task-${item.id}`});
    }
  }

  chooseJump(cx, item = this.jumpMatches()[this.jumpIndex]) {
    if (!item || this.jumpChosen) return;
    this.jumpChosen = true;
    if (item.kind === "project") setShared("berbr.project", item.project.name);
    else if (item.kind === "agent") run("agent.focus", {terminal:item.live?.address ?? item.row.terminal});
    else if (["ticket", "mr"].includes(item.kind) && !item.task) this.openUrl(item.row.url, cx);
    else {
      setShared("berbr.jumpTarget", {project:item.row.project ?? this.project, task:item.task?.id, row:item.row.id,
        parent:item.parent?.id, kind:item.kind});
      run("berbr.navigate");
    }
    if (props()?.overlay) closeOverlay(props().overlay);
  }

  receiveJump(cx) {
    const target = shared("berbr.jumpTarget");
    if (!target || (target.project !== this.project && target.project !== this.data?.project && !this.scopeProjects?.includes(target.project)) || !this.data) return;
    setShared("berbr.jumpTarget", null);
    const flat = walk(this.data.rows);
    const parent = flat.find(row => row.id === (target.task ?? target.parent ?? target.row));
    if (!parent) return;
    this.switchView("tasks", cx);
    this.clearSearch();
    if (parent.done) this.all = true;
    for (const section of this.liveState().sections) if (section.rows.some(row => row.id === parent.id)) this.collapsed.delete(section.id);
    if (parent.kind === "task") {
      const detail = this.liveState().detail(parent);
      const ticket = target.kind === "ticket" ? flat.find(row => row.id === target.row) : null;
      if (ticket && this.standaloneTickets(detail).includes(ticket)) this.ticketLists.add(parent.id);
      const visibleTicket = ticket && [...detail.trees, ...detail.openMrs].some(item => item.tickets?.includes(ticket.target));
      if ((target.kind === "mr" && detail.history.some(item => item.row.id === target.row)) ||
          (ticket && !visibleTicket && (detail.tickets.closed.includes(ticket) ||
            detail.history.some(item => item.tickets.includes(ticket.target))))) {
        this.history.add(parent.id); setArtifactsExpanded(this, parent, false, cx, {remember:false});
      }
      if (this.foldedMergedTrees(detail).some(tree => tree.row.id === target.row || tree.mr?.id === target.row))
        this.mergedTreesOpen.add(parent.id);
    }
    this.setExpanded(parent.id, cx);
    const subtask = parent.kind === "task" && this.liveState().detail(parent).subtasks
      .find(row => walk([row]).some(child => child.id === target.row));
    if (subtask) this.subtasks.add(parent.id);
    const details = parent.kind === "task" ? this.detailItems(parent) : this.looseItems(parent);
    const item = details.find(item => item.row?.id === target.row)
      ?? details.find(item => item.type === "tree" && item.mr?.id === target.row)
      ?? details.find(item => item.tickets?.includes(flat.find(row => row.id === target.row)?.target))
      ?? (target.kind === "ticket" ? details.find(item => item.ticketsHeader) : null)
      ?? details.find(item => item.row?.id === subtask?.id);
    this.pointerSelected = null;
    this.selected = target.row === parent.id ? parent.id : item?.id ?? parent.id;
    this.handle.focus(); cx.notify();
  }

  toggleSection(id, cx, expanded = this.collapsed.has(id)) {
    if (this.busy) return;
    this.selected = `section-${id}`; this.handle.focus();
    if (expanded) this.collapsed.delete(id); else this.collapsed.add(id);
    try { localStorage.setItem("berbr.collapsed", JSON.stringify([...this.collapsed])); } catch (_) { /* Storage is optional. */ }
    cx.notify();
  }

  hoverRow(id, hovered, cx) {
    const next = hovered ? id : this.hovered === id ? null : this.hovered;
    if (next !== this.hovered) { this.hovered = next; cx.notify(); }
  }

  perform(cx, args, {close = false, action = args[0], before = null, after = null, project = this.project} = {}) {
    if (this.busy || this.loading) return;
    const contextual = props()?.row ?? props()?.tree;
    const taskOperation = ["select", "add", "rename", "review", "open"].includes(args[0]) || (args[0] === "done" && !args.includes("--tree"));
    const conflict = contextual?.scope_space_ambiguous || walk(this.data?.rows).some(row => row.scope_space_ambiguous &&
      (row.project ?? this.project) === project && [row.task, row.tree, row.cwd].includes(args[1]));
    if (taskOperation && conflict) {this.error = spaceBindingBlocker; cx.notify(); return;}
    this.busy = true; this.busyAction = action; this.error = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        if (before) await before();
        const result = await this.cli(args, project);
        this.busy = false;
        run("berbr.refresh");
        if (close && props()?.overlay) closeOverlay(props().overlay);
        after?.();
        notify({title:"Berbr",body:result.trim() || "Done",level:"info"});
        if (!this.form) this.refresh(cx, true);
      } catch (error) { this.error = String(error.message ?? error); this.busy = false; }
      this.busyAction = null; cx.notify();
    });
  }

  /** A worktree with no task: a new agent or shell in a space of its own (`berbr open`). */
  openLoose(tree, shell, cx, {close = false, action} = {}) {
    if (tree.scope_space_ambiguous) {this.error = spaceBindingBlocker; cx.notify(); return;}
    const path = tree.cwd || treeMarks(tree).path;
    if (!path) return;
    this.perform(cx, ["open", path, ...(shell ? ["--shell"] : [])], {close, action, project:tree.project ?? this.project});
  }

  openUrl(url, cx, action = url, {close = false, args = [url], prepare = null} = {}) {
    if (!url || this.busy) return;
    this.busy = true; this.busyAction = action; this.error = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        if (prepare) await prepare();
        const result = await exec("open", args);
        if (result.code !== 0) throw new Error(result.stderr.trim() || "Could not open link");
        if (close && props()?.overlay) closeOverlay(props().overlay);
      } catch (error) { this.error = String(error.message ?? error); log(`open ${url}: ${this.error}`); }
      this.busy = false; this.busyAction = null; cx.notify();
    });
  }

  openNote(row) {
    if (!row.note || this.busy) return;
    openOverlay({mod:"berbr", kind:"window", key:"berbr-note", width:720, height:0.75,
      props:{form:"note", path:row.note, title:row.title ?? row.label ?? row.task ?? "Note", vault:(this.data?.project_stores?.[row.project] ?? this.data?.store) === "vault",
        tickets:walk(row.children).filter(child => child.kind === "ticket").map(ticket => ({key:ticket.target, url:ticket.url}))}});
  }

  open(row, cx, action = row?.id) {
    if (!row || this.busy) return;
    const live = row.kind === "agent" ? this.liveAgent(row) : null;
    if (row.scope_space_ambiguous && (["task", "tree"].includes(row.kind) || (row.kind === "agent" &&
        !live))) {
      this.error = spaceBindingBlocker; cx.notify(); return;
    }
    if (row.kind === "agent") {
      if (live) {
        if (live.focusPane) {
          if (live.tab) run("tab.select", {id:live.tab});
          run("pane.focus", {terminal:live.address});
        } else run(live.child ? "terminal.peek" : "agent.focus", {terminal:live.address});
        if (props()?.overlay) closeOverlay(props().overlay);
      } else if (row.resume_blocked) {
        this.error = "A running agent may be using this conversation. Close it before resuming."; cx.notify();
      } else if (row.session && row.cwd) {
        this.perform(cx, ["open", row.cwd, "--resume", row.session, ...(agentRole(row) === "helper" ? ["--role", "helper"] : [])], {close:true, action, project:row.project ?? this.project});
      } else { this.error = "Saved conversation is unavailable. Refresh the panel."; cx.notify(); }
    } else if (row.kind === "mr" || row.kind === "ticket") this.openUrl(row.url, cx, action);
    else if (row.kind === "task" || row.kind === "tree") {
      if (!row.task) {
        if (row.kind === "tree") this.removeTree(row, row.children?.find(child => child.kind === "mr"));
        else { this.error = "Task name is unavailable."; cx.notify(); }
        return;
      }
      const trees = walk(row.children).filter(item => item.kind === "tree");
      const args = ["select", row.task];
      const tree = row.tree ?? trees[0]?.tree;
      if (tree) args.push("--tree", tree);
      this.perform(cx, args, {close:true, action, project:row.project ?? this.project});
    }
  }

  formOverlay(form, extra = {}) {
    if (this.busy) return;
    const project = extra.project ?? extra.row?.project ?? extra.tree?.project ??
      (form === "new" && this.scopeProjects?.length && !this.scopeProjects.includes(this.project) ? this.scopeProjects[0] : this.project);
    const popup = ["projects", "attach-task", "menu"].includes(form);
    openOverlay({ mod:"berbr", kind: popup ? "popup" : "dialog",
      width: ["done", "remove-merged"].includes(form) ? 520 : ["projects", "menu"].includes(form) ? 220 : form === "attach-task" ? 300 : form === "jump" ? 560 : form === "remove-tree" ? 440 : 480,
      height: ["projects", "attach-task"].includes(form) ? 0.6 : popup ? undefined : ["jump", "service-sessions", "session-history"].includes(form) ? 0.6 : ["done", "remove-merged"].includes(form) ? 0.75 : form === "new" ? 480 : form === "settings" ? 240 : form === "ticket" ? 420 : form === "remove-tree" ? 360 : 240,
      modal: ["new", "settings", "rename", "stop-agent", "remove-tree", "done", "remove-merged", "service-sessions", "session-history"].includes(form),
      ...(popup ? {at:"pointer"} : {}),
      props:{ form, project, binary:this.binary, agent:shared("berbr.settings")?.agent ?? this.agent,
        ...(form === "new" ? this.newTaskProps() : {}), ...this.actionContext(project), ...extra } });
  }

  /** What the New task form picks from: the projects, and each one's open tickets with no task. */
  newTaskProps() {
    const projects = (this.data?.projects ?? []).map(project => project.name);
    const tickets = Object.fromEntries([...this.snapshots].map(([name, snapshot]) => [name, freeTickets(snapshot)]));
    const integrations = Object.fromEntries((this.data?.projects ?? []).map(p => [p.name, p.integrations]));
    return {projects, tickets, integrations};
  }

  menuTarget(item) {
    if (item?.kind === "detail")
      return ["tree", "agent", "mr", "ticket", "subtask"].includes(item.type) ? item.row : null;
    return item;
  }

  openRowMenu(item, cx, selection = null, taskContext = null) {
    if (this.busy) return;
    const row = this.menuTarget(item);
    const mr = item?.mr ?? row?.children?.find(child => child.kind === "mr");
    const live = this.liveAgent(row);
    const tree = item?.tree;
    const hasService = row && ["task", "tree"].includes(row.kind) ? this.serviceEntries(row).length > 0 : false;
    const hasHistory = row?.kind === "tree" && this.historyEntries(row).length > 0;
    const taskRow = row?.kind === "ticket" ? (taskContext?.kind === "task" ? taskContext : null) ?? (item.parent?.kind === "task" ? item.parent : null)
      ?? walk(this.data?.rows).find(task => task.kind === "task" && task.children?.includes(row)) : null;
    if (!rowMenu(row, {spaces:spaces(), mr, live, tree, hasService, hasHistory, task:taskRow}).length) return;
    // Inline links may represent a row which also appears as a detail item.
    this.selected = selection ?? this.rows().find(candidate => candidate.id === item.id || candidate.row?.id === row.id)?.id ?? item.id;
    this.contextRow = item;
    this.handle.focus(); cx.notify();
    this.formOverlay("menu", {row, mr, live, tree, hasService, hasHistory, taskRow, project:taskRow?.project ?? row?.project ?? this.project, rows:this.data?.rows ?? []});
  }

  chooseMenu(cx, id = this.menuItems?.[this.menuIndex]?.id) {
    if (this.busy || !this.menuItems?.some(item => item.id === id)) return;
    const p = props(), row = p.row;
    const close = () => { if (p.overlay) closeOverlay(p.overlay); };
    const form = (name, extra) => { close(); this.formOverlay(name, extra); };
    const terminal = p.live?.address ?? row.terminal;
    switch (id) {
      case "space": {
        const space = taskSpace(row, spaces());
        if (space) { close(); run("space.select", {id:space.id}); }
        else { this.error = "Space is no longer available."; cx.notify(); }
        break;
      }
      case "start": case "resume": this.open(row, cx); break;
      case "new-agent": {
        const tree = row.kind === "tree" ? row : p.tree;
        if (tree?.task && tree.tree) this.perform(cx, ["add", tree.task, "--in", tree.cwd || tree.tree], {close:true});
        else if (tree) this.openLoose(tree, false, cx, {close:true});
        break;
      }
      case "service-sessions": form("service-sessions", {row, entries:this.serviceEntries(row)}); break;
      case "session-history": form("session-history", {row, entries:this.historyEntries(row)}); break;
      case "review": this.perform(cx, ["review", row.tree], {close:true}); break;
      case "open-agent": case "open-shell": this.openLoose(row, id === "open-shell", cx, {close:true}); break;
      case "rename": form("rename", {row, prefill:{title:row.title ?? row.label ?? row.task}}); break;
      case "note": close(); this.openNote(row); break;
      case "add-ticket": close(); this.addTicket(row); break;
      case "detach-ticket":
        if (row.target && p.taskRow?.task) this.perform(cx, ["detach", row.target, p.taskRow.task],
          {close:true, project:p.taskRow.project ?? this.project});
        break;
      case "artifact-folder": openArtifactFolder(this, row, cx, id, {close:true}); break;
      case "done": form("done", {task:row.task, label:row.title ?? row.label, row}); break;
      case "remove-tree": close(); this.removeTree(row, p.mr, p.rows); break;
      case "stop-agent": form("stop-agent", {row, terminal}); break;
      case "resume-agent": this.open({...row, cwd:row.cwd || p.tree?.cwd}, cx); break;
      case "remove-agent":
        if (p.live) form("stop-agent", {row, tree:p.tree, terminal, remove:true});
        else { this.forgetAgent(row, p.tree); close(); cx.notify(); }
        break;
      case "agent": this.open({...row, terminal}, cx); break;
      case "url": this.openUrl(row.url, cx, id, {close:true}); break;
      case "mr": this.openUrl(p.mr?.url ?? row.children?.find(child => child.kind === "mr")?.url, cx, id, {close:true}); break;
      case "copy-title": this.copyText(row.title ?? row.label ?? row.task, cx); break;
      case "copy-path": this.copyText(row.cwd || treeMarks(row).path, cx); break;
      case "copy-branch": this.copyText(row.branch, cx); break;
      case "copy-terminal": this.copyText(terminal, cx); break;
      case "copy-link": this.copyText(row.url, cx); break;
    }
  }

  copyText(value, cx) {
    if (this.busy || value == null) return;
    this.busy = true; this.error = null; cx.notify();
    cx.spawn(async cx => {
      try {
        // Text is an argv entry; shell metacharacters and leading dashes stay literal.
        const result = await exec("/bin/sh", ["-c", 'printf %s "$1" | /usr/bin/pbcopy', "berbr-copy", String(value)]);
        if (result.code !== 0) throw new Error(result.stderr.trim() || "Could not copy text");
        notify({title:"Berbr", body:"Copied", level:"info"});
        if (props()?.overlay) closeOverlay(props().overlay);
      } catch (error) { this.error = String(error.message ?? error); }
      this.busy = false; cx.notify();
    });
  }

  submitRename(cx) {
    const title = this.values.title?.trim(), task = props()?.row?.task;
    if (!title || !task) { this.error = "Enter a task title."; cx.notify(); return; }
    this.perform(cx, ["rename", task, title], {close:true});
  }

  submitStopAgent(cx) {
    const terminal = props()?.terminal;
    if (this.busy || !terminal) return;
    this.busy = true; this.error = null; cx.notify();
    cx.spawn(async cx => {
      try {
        const result = await hc(["kill", terminal]);
        if (result.code !== 0) throw new Error(result.stderr.trim() || result.stdout.trim() || "Could not stop agent");
        if (props()?.remove) this.forgetAgent(props().row, props().tree);
        run("berbr.refresh");
        notify({title:"Berbr", body:"Agent stopped", level:"info"});
        if (props()?.overlay) closeOverlay(props().overlay);
      } catch (error) { this.error = String(error.message ?? error); }
      this.busy = false; cx.notify();
    });
  }

  liveAgent(row) {
    if (!row?.terminal) return null;
    const listed = agents().find(agent => [agent.address, agent.pane].includes(row.terminal));
    if (listed) return listed;
    // Agent reports may lag the pane/core inventory. Their absence is not proof
    // that the conversation stopped; focus the existing terminal before resume.
    const pane = panes().find(pane => [pane.terminal, pane.pane].includes(row.terminal));
    const term = terminals().find(term => term.address === (pane?.terminal || row.terminal));
    if (term ? term.state !== "live" : !pane?.terminal) return null;
    return {address:term?.address ?? pane.terminal, pane:pane?.pane ?? term.address,
      tab:pane?.tab, focusPane:Boolean(pane), child:!pane,
      status:term?.status === "error" ? "blocked" : term?.status ?? pane?.status,
      title:term?.title || term?.name || pane?.title || row.label, program:term?.program ?? pane?.program};
  }

  agentVisible(row, tree) {
    if (this.liveAgent(row)) return true;
    return !(shared("berbr.removedAgents") ?? []).includes(agentIdentity(row, tree));
  }

  agentGroups(entries, tree) {
    const groups = {primary:[], helper:[], unknown:[]};
    for (const entry of entries) if (this.agentVisible(entry.row, tree)) groups[agentRole(entry.row)].push(entry);
    return groups;
  }

  serviceEntries(scope) { return this.sessionEntries(scope, "helper"); }

  historyEntries(scope) { return this.sessionEntries(scope, "unknown"); }

  sessionEntries(scope, role) {
    const entries = [];
    for (const tree of scope.kind === "tree" ? [scope] : walk(scope.children).filter(row => row.kind === "tree")) {
      const context = {id:tree.id, task:tree.task, tree:tree.tree, cwd:tree.cwd};
      for (const row of tree.children ?? []) if (row.kind === "agent" && agentRole(row) === role && this.agentVisible(row, tree))
        entries.push({row, tree:context});
    }
    if (scope.kind !== "tree") for (const row of scope.children ?? [])
      if (row.kind === "agent" && agentRole(row) === role && this.agentVisible(row)) entries.push({row});
    return entries;
  }

  addTreeAgents(add, tree, entries) {
    const groups = this.agentGroups(entries, tree);
    groups.primary.forEach(entry => add("agent", `${tree.id}/${entry.row.id}`, {...entry, tree, nested:true},
      cx => this.open({...entry.row, cwd:entry.row.cwd || tree.cwd}, cx)));
    return groups.primary.length > 0;
  }

  forgetAgent(row, tree) {
    const keys = [row.session, ...(row.session_aliases ?? [])].filter(Boolean)
      .map(session => agentIdentity({...row, session}, tree));
    keys.push(agentIdentity(row, tree));
    setShared("berbr.removedAgents", [...new Set([...(shared("berbr.removedAgents") ?? []), ...keys.filter(Boolean)])]);
    run("berbr.refresh");
  }

  rememberAgents(data) {
    const labels = {...shared("berbr.agentLabels")};
    const roles = {...shared("berbr.agentRoles")};
    let changed = false, rolesChanged = false;
    const revived = new Set();
    for (const tree of walk(data.rows).filter(row => row.kind === "tree")) {
      for (const row of (tree.children ?? []).filter(row => row.kind === "agent")) {
        const key = agentIdentity(row, tree);
        const live = this.liveAgent(row);
        // Resuming a service conversation creates a top-level terminal. Keep
        // the conversation's known role instead of promoting it with its pane.
        const keys = [key, ...(row.session_aliases ?? []).map(session => agentIdentity({...row, session}, tree))];
        if (!row.role_explicit && keys.some(alias => roles[alias] === "helper")) row.role = "helper";
        if (key && ["primary", "helper"].includes(row.role)) {
          for (const session of [row.session, ...(row.session_aliases ?? [])].filter(Boolean)) {
            const alias = agentIdentity({...row, session}, tree);
            if (roles[alias] !== row.role) { roles[alias] = row.role; rolesChanged = true; }
          }
          if (roles[key] !== row.role) { roles[key] = row.role; rolesChanged = true; }
        } else if (key && ["primary", "helper"].includes(roles[key])) row.role = roles[key];
        if (!key || !live) continue;
        for (const session of [row.session, ...(row.session_aliases ?? [])].filter(Boolean))
          revived.add(agentIdentity({...row, session}, tree));
        revived.add(key);
        const value = {label:live.title?.trim() || row.label, program:live.program};
        if (JSON.stringify(labels[key]) !== JSON.stringify(value)) { labels[key] = value; changed = true; }
      }
    }
    if (changed) setShared("berbr.agentLabels", labels);
    if (rolesChanged) setShared("berbr.agentRoles", roles);
    const removed = shared("berbr.removedAgents") ?? [];
    if (removed.some(key => revived.has(key))) setShared("berbr.removedAgents", removed.filter(key => !revived.has(key)));
  }

  loadClosePlan(cx) {
    if (props()?.row?.scope_space_ambiguous) {
      this.closePlan = {...this.closePlan, blockers:[...new Set([...(this.closePlan?.blockers ?? []), spaceBindingBlocker])]};
      this.planLoading = false; cx.notify(); return;
    }
    this.planLoading = true;
    cx.spawn(async cx => {
      try {
        const args = this.form === "remove-merged" ? ["done", "--merged"] : ["done", props().task];
        const plan = JSON.parse(await this.cli([...args, "--dry-run", "--json"]));
        if (plan?.kind !== (this.form === "remove-merged" ? "trees" : "task")) throw new Error("Invalid close plan kind");
        const accepted = backendClosePlan(plan);
        if (this.form === "remove-merged") this.bulkPlan = plan;
        else this.closePlan = accepted;
      } catch (error) {
        // Old binaries do not know dry-run. Keep the snapshot preview in that case.
        if (!/(?:unknown|unexpected|unrecognized|unexpectedly found|not supported|unsupported).*?(?:dry-run|--json)|(?:dry-run|--json).*?(?:unknown|unexpected|unrecognized|not supported|unsupported)/i.test(String(error.message ?? error)))
          this.error = String(error.message ?? error);
        this.planError = Boolean(this.error);
      }
      this.planLoading = false; cx.notify();
    });
  }

  loadSettings(cx) {
    if (this.busy || this.settingsLoading) return;
    this.settingsLoading = true; this.settingsError = null;
    if (this.form === "settings") this.loading = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const data = JSON.parse(await this.cli(["settings"]));
        if (this.form === "settings") this.agent = data.agent;
        this.generationAgent = data.generation_agent;
        this.namingModels = data.model_choices ?? {};
        this.namingModel = data.generation_model ?? "";
        this.settingsReady = true;
      } catch (error) {
        this.settingsError = String(error.message ?? error);
        if (this.form === "settings") this.error = this.settingsError;
      }
      this.settingsLoading = false;
      if (this.form === "settings") this.loading = false;
      cx.notify();
    });
  }

  availableNamingModels() {
    return this.namingModels?.[this.generationAgent] ?? [{id:"", label:"CLI default"}];
  }

  selectNamingModel(id, cx) {
    if (this.busy || this.settingsLoading || !this.settingsReady || !this.availableNamingModels().some(model => model.id === id)) return;
    this.namingModel = id; this.namingDirty = true; cx.notify();
  }

  submitSettings(cx) {
    if (!this.settingsReady || this.loading || this.busy) return;
    this.busy = true; this.error = null; cx.notify();
    const args = ["settings", "--default-agent", this.agent];
    cx.spawn(async cx => {
      try {
        const data = JSON.parse(await this.cli(args));
        setShared("berbr.settings", data);
        run("berbr.refresh"); closeOverlay(props().overlay);
        notify({title:"Berbr", body:"Settings saved", level:"info"});
      } catch (error) { this.error = String(error.message ?? error); }
      this.busy = false; cx.notify();
    });
  }

  submitNew(cx) {
    if (this.busy) return;
    const {args, error, target} = newTaskArgs({source:this.source, text:this.source === "smart" ? "" : this.values.title, ticket:this.ticket,
      agent:this.agent, worktree:this.worktree, newTicket:(props()?.integrations?.[this.project]?.jira ?? true) && this.newTicket, description:this.values.description});
    if (error) { this.error = error; cx.notify(); return; }
    const saveNaming = target.kind === "empty" && Boolean(this.values.description?.trim()) && this.namingDirty;
    if (saveNaming && (!this.settingsReady || this.settingsLoading || !this.availableNamingModels().some(model => model.id === this.namingModel))) {
      this.error = "Choose an available Task naming model."; cx.notify(); return;
    }
    const namingArgs = ["settings", "--task-naming-agent", this.generationAgent, "--task-naming-model", this.namingModel];
    this.choosing = null; this.created = false;
    // Create more: the form stays for the next task, its text cleared
    const more = this.createMore;
    this.perform(cx, args, {close:!more, action:"start", before:saveNaming ? async () => {
      const data = JSON.parse(await this.cli(namingArgs));
      setShared("berbr.settings", data); this.namingDirty = false;
    } : null, after:more ? () => {
      for (const key of ["title", "description"]) { this.inputs[key].set_value(""); this.values[key] = ""; }
      this.ticket = null; this.created = true; this.inputs[this.source === "smart" ? "description" : "title"].focus();
    } : null});
  }

  /** New task: the project the task goes to (the CLI's --project). */
  chooseNewProject(name, cx) {
    if (this.busy || !name) return;
    if (name !== this.project) {
      this.project = name; this.ticket = null;
      const integrations = props()?.integrations?.[name];
      if ((this.source === "github" && !integrations?.github) || (this.source === "jira" && integrations?.jira === false)) this.source = "smart";
    }
    this.choosing = null; this.error = null; cx.notify();
  }

  /** New task: its open Jira tickets with no task, for the Jira tab. */
  newTaskTickets() {
    return props()?.tickets?.[this.project] ?? [];
  }

  submitTicket(cx, worktree) {
    const ticket = this.values.ticket?.trim();
    if (!ticket) { this.error = "Enter a ticket key or GitHub issue reference."; cx.notify(); return; }
    const task = props()?.task;
    const args = worktree ? ["add", task, ticket] : ["attach", ticket, task];
    if (worktree) {
      const name = this.values.name?.trim(), existing = this.ticketTree;
      if (existing) args.push("--in", existing);
      else if (name) args.push("--name", name);
      else if (props()?.tickets?.includes(ticket)) {
        this.error = "Choose an existing worktree or enter a new worktree name."; cx.notify(); return;
      }
    }
    this.perform(cx, args, {close:true});
  }

  removeTree(tree, mr, rows = this.data?.rows ?? []) {
    this.formOverlay("remove-tree", {tree, mr, rows});
  }

  submitRemoveTree(cx, {force = false} = {}) {
    const p = props() ?? {};
    const name = p.tree?.tree;
    if (!name?.trim()) { this.error = "Worktree name is unavailable."; cx.notify(); return; }
    const target = p.tree?.cwd || name;
    const args = ["done", "--tree", target, "--yes"];
    if (p.tree?.repo) args.push("--repo", p.tree.repo);
    // only from the dialog's Delete anyway, after it names what is lost
    if (force) args.push("--force");
    this.perform(cx, args, {close:true, action:force ? "remove-tree-force" : "remove-tree"});
  }

  enterTree(tree, mr, cx, action, remove = false) {
    if (this.busy) return;
    if (remove || !tree.task) this.removeTree(tree, mr);
    else this.open(tree, cx, action);
  }

  navigateTree(tree, cx, id = tree.id) {
    if (this.busy) return;
    this.selected = id; this.handle.focus();
    const target = treeFocusTarget(tree, agents(), panes());
    if (target?.agent) run("agent.focus", {terminal:target.terminal});
    else if (target) {
      if (target.tab) run("tab.select", {id:target.tab});
      run("pane.focus", {terminal:target.terminal});
    }
    cx.notify();
  }

  setExpanded(id, cx) {
    this.expanded = id;
    const task = walk(this.data?.rows).find(row => row.id === id && row.kind === "task");
    if (task?.artifacts && artifactsExpanded(this, task)) loadArtifacts(this, task, "", cx, true);
    try { localStorage.setItem("berbr.expanded", JSON.stringify(id)); } catch (_) { /* Storage is optional. */ }
    cx.notify();
  }

  taskClick(row, cx) {
    if (this.busy) return;
    this.selected = row.id; this.handle.focus();
    if (row.kind === "waiting") { cx.notify(); return; }
    if (this.view === "mrs" && row.kind === "mr") { this.openUrl(row.url, cx, row.id); return; }
    if (row.kind === "section") this.toggleSection(row.section, cx);
    else if (row.kind === "detail") row.action?.(cx);
    else if (row.kind === "tree") this.navigateTree(row, cx);
    else this.setExpanded(this.expanded === row.id ? null : row.id, cx);
    cx.notify();
  }

  showDetails(row, cx) {
    if (this.busy) return;
    if (this.view === "mrs" && row.kind === "mr") return;
    if (row.kind === "section") { this.toggleSection(row.section, cx, true); return; }
    const task = row.kind === "detail" ? row.parent : row;
    this.setExpanded(task.id, cx);
  }

  enter(row, cx) {
    if (this.busy) return;
    if (row.kind === "section") this.toggleSection(row.section, cx);
    else if (row.kind === "task") {
      const space = taskSpace(row, spaces());
      if (space) run("space.select", {id:space.id});
      else this.setExpanded(row.id, cx);
    } else this.taskClick(row, cx);
  }

  key(event, cx) { return this.withLive(() => this.keyEvent(event, cx)); }

  keyEvent(event, cx) {
    if (this.form === "note" && noteKey(this, event, cx)) return;
    if (this.filtersOpen && event.key === "escape") {
      this.filtersOpen = false; this.handle.focus(); cx.stop_propagation(); cx.notify(); return;
    }
    if (this.scopeOpen && event.key === "escape") {
      this.scopeOpen = false; this.handle.focus(); cx.stop_propagation(); cx.notify(); return;
    }
    if (this.form === "new" && event.key === "enter" && event.modifiers?.platform) {
      this.submitNew(cx); cx.stop_propagation(); return;
    }
    if (this.form === "new" && this.choosing && ["escape", "tab"].includes(event.key)) {
      const id = this.choosing;
      this.choosing = null;
      this.choiceFocus[id].focus(); cx.notify();
      if (event.key === "escape") { cx.stop_propagation(); return; }
    }
    if (["projects", "attach-task"].includes(this.form) && ["up", "down", "enter"].includes(event.key)) {
      if (event.key === "enter") this.choosePicker(cx);
      else if (!this.busy) this.pickerIndex = Math.max(0, Math.min(this.pickerMatches().length - 1,
        this.pickerIndex + (event.key === "down" ? 1 : -1)));
      cx.stop_propagation(); cx.notify(); return;
    }
    if (this.form === "menu" && ["up", "down", "enter"].includes(event.key)) {
      if (event.key === "enter") this.chooseMenu(cx);
      else if (!this.busy && this.menuItems.length)
        this.menuIndex = (this.menuIndex + (event.key === "down" ? 1 : -1) + this.menuItems.length) % this.menuItems.length;
      cx.stop_propagation(); cx.notify(); return;
    }
    if (!this.form && this.panelFocused() && !this.searchFocused && !this.replyFocused &&
        (event.keystroke === "shift-f10" || ["contextmenu", "menu", "apps"].includes(event.key))) {
      this.openRowMenu(this.chosen(), cx); cx.stop_propagation(); return;
    }
    if (!this.form && this.panelFocused() && event.keystroke === "cmd-k") {
      this.openJump(); cx.stop_propagation(); return;
    }
    if (this.form === "jump" && ["up", "down", "enter"].includes(event.key)) {
      if (event.key === "enter") this.chooseJump(cx);
      else this.jumpIndex = Math.max(0, Math.min(this.jumpMatches().length - 1, this.jumpIndex + (event.key === "down" ? 1 : -1)));
      cx.stop_propagation(); cx.notify(); return;
    }
    if (this.replyFocused) {
      if (event.key === "escape") { this.replyFocused = null; this.handle.focus(); cx.stop_propagation(); }
      return;
    }
    if (event.key === "escape") {
      if (!this.form && this.searchFocused) {
        this.clearSearch();
        this.handle.focus(); cx.stop_propagation(); cx.notify(); return;
      }
      if (props()?.overlay) {
        if (!this.busy || this.form === "note") closeOverlay(props().overlay);
        cx.stop_propagation(); return;
      }
    }
    if (this.form || !this.panelFocused() || this.busy || event.modifiers?.control || event.modifiers?.platform || event.modifiers?.alt) return;
    const arrow = ["up", "down"].includes(event.key);
    if (this.searchFocused && !arrow) return;
    this.pointerSelected = null;
    const rows = this.rows();
    const index = rows.findIndex(row => row.id === this.selected);
    if (arrow || ["j", "k"].includes(event.key)) {
      const delta = ["down", "j"].includes(event.key) ? 1 : -1;
      this.selected = rows[Math.max(0, Math.min(rows.length - 1, index + delta))]?.id ?? null;
    } else if (/^[1-9]$/.test(event.key) && this.chosen()?.kind === "waiting") this.answerAgent(this.chosen(), event.key, cx);
    else if (event.key === "enter" && this.chosen()?.kind === "waiting") this.replyTo(this.chosen(), cx);
    else if (event.key === "enter" && this.chosen()) this.enter(this.chosen(), cx);
    else if (event.key === "left" && this.chosen()) {
      const row = this.chosen();
      if (row.kind === "section") this.toggleSection(row.section, cx, false);
      else if (row.kind === "detail") this.selected = row.parent.id;
      else if (row.id === this.expanded) this.setExpanded(null, cx);
    } else if (["right", "space", " "].includes(event.key) && this.chosen()) this.showDetails(this.chosen(), cx);
    else if (event.key === "/") this.searchInput().focus();
    else if (event.key === "n") this.formOverlay("new");
    else if (event.key === "r") this.refresh(cx, false, true);
    else if (event.key === "d") this.toggleCompleted(cx);
    else return;
    cx.stop_propagation(); cx.notify();
  }

  input(key) {
    const t = theme();
    return (key === "description" ? Textarea.new(this.inputs[key]).h(96).py(8) : Input.new(this.inputs[key]).h(32))
      .w_full().px(10).rounded(8)
      .border_1().border_color(t.border).bg(t.background).text_color(t.foreground).text_size(13)
      .when(this.form === "new", el => el.disabled(this.busy).tab_index(0).tab_stop(!this.busy));
  }

  panelFocused() { return this.handle.is_focused() || this.searchFocused; }

  currentTree(cwd) {
    if (this.focusTreeData !== this.data || this.focusTreeCwd !== cwd) {
      this.focusTreeData = this.data; this.focusTreeCwd = cwd;
      this.focusTree = focusedTree(this.data?.rows, cwd);
    }
    return this.focusTree;
  }

  taskRow(t, row) {
    const signal = this.signal(row);
    const selected = this.panelFocused() && row.id === this.selected;
    const expanded = row.id === this.expanded;
    // Keyboard selection and active Herdr space stay visually distinct so two rows never share one cursor fill.
    const hereSpace = Boolean(signal.liveSpace?.active && !expanded);
    const hints = h_flex().overflow_hidden().gap(6).items_center().min_w(0).text_size(11);
    let hinted = 0;
    const hint = element => { hinted++; hints.child(element); };
    // The agent line right below a collapsed task already says who waits and why.
    const echoed = signal.status === "blocked" && !expanded && this.waitingItems(row).length > 0;
    const showMr = signal.mrNeedsYou || signal.mrFlag === "ready to merge";
    if (signal.working && !showMr) {
      const activity = this.activity(signal.workingAgent, signal.workingTree?.tree ?? signal.workingTree?.label);
      hint(h_flex().min_w(0).gap(4).items_center().text_color(t.muted)
        .child(div().min_w(0).truncate().child(activity.text))
        .when(Boolean(activity.elapsed), el => el.child(div().flex_none().text_color(t.dim).child(activity.elapsed)))
        .when(signal.working > 1, el => el.child(div().flex_none().child(`+${signal.working - 1}`))));
    } else if (!echoed && ["blocked", "done"].includes(signal.status) && signal.agents.some(agent => agent.status === signal.status)) hint(div().min_w(0).truncate()
      .text_color(t[signal.status]).child(this.attention(signal.agents.filter(agent => agent.status === signal.status)
        .reduce((latest, agent) => !latest || (agent.seq ?? 0) > (latest.seq ?? 0) ? agent : latest, null))));
    if (!signal.working && !signal.mrNeedsYou && signal.ticket) hint(div().min_w(0).truncate().text_color(t.muted)
      .child(`${signal.ticket.target}${normalizeTicketState(signal.ticket.state) === "In review" ? " in review" : ""}`));
    if ((!signal.working || showMr) && signal.mrs.length) {
      const mr = signal.mrs[0], spec = mrPills(mr)[0];
      hint(this.externalLink(t, `task-mr-${row.id}`, mr, [
        div().flex_none().child(signal.mrKey),
        spec && pill(t, {...spec, tooltip:`${spec.label} — open ${signal.mrKey} in ${forgeName(signal.mrs?.[0])}`}),
        signal.mrs.length > 1 && div().flex_none().text_color(t.dim).child(`+${signal.mrs.length - 1}`),
      ]).min_w(0));
    }
    const hasSignal = Boolean(signal.attention || signal.ticket || signal.mrs.length);
    if (!hasSignal && signal.trees.length) hint(div().text_color(t.dim)
      .child(`${signal.trees.length} ${signal.trees.length === 1 ? "worktree" : "worktrees"}`));
    const revealed = expanded || this.hovered === row.id || selected;
    const secondLine = !expanded && hinted > 0;
    return h_flex().relative().id(`task-${row.id}`).min_h(secondLine ? 46 : 34).px(8).py(7).gap(10)
      .items_start()
      .when(!expanded, el => el.rounded(8))
      .when(expanded, el => el.rounded_t(9).rounded_b(0).bg(tint(t.raised, "52", t.surface)).border_b_1().border_color(tint(t.border, "88", t.border)))
      .when(selected, el => el.bg(t.selected))
      .when(!selected && hereSpace, el => el.bg(tint(t.accent, "0f", t.hover)))
      .cursor_pointer()
      .opacity(this.busy ? 0.4 : 1)
      .hover(el => el.bg(selected ? t.selected : t.hover))
      .on_hover((hovered, cx) => this.hoverRow(row.id, hovered, cx))
      .on_click((_event, cx) => this.taskClick(row, cx))
      .on_mouse_down("right", (_event, cx) => {
        this.openRowMenu(row, cx); cx.stop_propagation();
      })
      .child(div().pt(1).child(statusMark(t, signal.status)))
      .when(hereSpace, el => el.child(div().absolute().left(2).top(6).bottom(6).w(2).rounded(1).bg(t.accent)
        .tooltip("Active space").accessibility_label("Active space")))
      .child(v_flex().flex_1().min_w(0).gap(3)
        .child(h_flex().gap(6).items_center().when(expanded, el => el.items_start()).min_w(0)
          .when(this.scopeProjects?.length > 1 && Boolean(row.project), el => el.child(div().max_w("30%").min_w(0).truncate()
            .text_size(11).text_color(t.dim).tooltip(row.project).child(row.project)))
          .child(div().id(`task-title-${row.id}`).flex_1().min_w(0).text_size(13).font_medium()
            .when(Boolean(row.done), el => el.text_color(t.muted))
            .when(expanded, el => el.whitespace_normal()).when(!expanded, el => el.truncate())
            .child(row.title ?? row.label ?? row.task ?? "Untitled task"))
          .when(hereSpace, el => el.child(div().flex_none().px(5).py(0.5).rounded(4)
            .bg(tint(t.accent, "1c", t.raised)).text_size(10.5).font_medium().text_color(t.accent).child("Here")))
          .when(Boolean(signal.liveSpace), el => el.child(div().flex_none().opacity(revealed ? 1 : 0).transition("opacity", 120)
            .child(iconButton(t, `task-space-${row.id}`, "monitor", "Go to space",
              () => run("space.select", {id:signal.liveSpace.id}), {size:20, disabled:this.busy})))))
        .when(secondLine, el => el.child(hints)))
      .child(div().w(22).flex_none().opacity(revealed ? 1 : 0).transition("opacity", 120).child(iconButton(t, `details-${row.id}`,
        expanded ? "chevron-down" : "chevron-right", expanded ? "Collapse task" : "Expand task",
        cx => this.taskClick(row, cx), {size:22, disabled:this.busy})));
  }

  isCleanMergedTree(tree) {
    const marks = treeMarks(tree.row);
    return (isMergedTree(tree.row) || ["merged", "closed"].includes(tree.mr?.state?.toLowerCase())) &&
      !this.agentGroups(tree.agents, tree.row).primary.length &&
      !marks.changes && !marks.unpushed;
  }

  foldedMergedTrees(detail) {
    const active = detail.trees.filter(tree => !this.isCleanMergedTree(tree));
    return active.length > 0 ? detail.trees.filter(tree => this.isCleanMergedTree(tree)) : [];
  }

  detailItems(task, detail = this.liveState().detail(task)) {
    const items = [];
    const add = (type, key, values, action) => {
      const id = `${task.id}/${type}/${key}`;
      items.push({id, kind:"detail", parent:task, type, ...values,
        action:action ? cx => action(cx, id) : null});
    };
    const tickets = this.standaloneTickets(detail, false, this.history.has(task.id));
    if (tickets.length) add("disclosure", "tickets", {
      label:`Tickets without MR · ${tickets.length}`, ticketsHeader:true, expanded:this.ticketLists.has(task.id),
    }, cx => {
      if (this.ticketLists.has(task.id)) this.ticketLists.delete(task.id); else this.ticketLists.add(task.id);
      cx.notify();
    });
    const foldedMerged = this.foldedMergedTrees(detail);
    const immediateTrees = foldedMerged.length > 0 ? detail.trees.filter(tree => !foldedMerged.includes(tree)) : detail.trees;
    for (const [index, tree] of immediateTrees.entries()) {
      const groups = this.agentGroups(tree.agents, tree.row);
      add("tree", tree.row.id, {...tree, groupStart:index > 0 || tickets.length > 0, afterTickets:index === 0 && tickets.length > 0, hasAgents:groups.primary.length > 0}, (cx, id) => this.navigateTree(tree.row, cx, id));
      this.addTreeAgents(add, tree.row, tree.agents);
    }
    if (foldedMerged.length > 0) {
      const mergedOpen = this.mergedTreesOpen.has(task.id);
      add("disclosure", "merged-trees", {
        label:`Merged worktrees · ${foldedMerged.length}`, mergedHeader:true, expanded:mergedOpen,
        groupStart:immediateTrees.length > 0 || tickets.length > 0, afterTickets:immediateTrees.length === 0 && tickets.length > 0,
      }, cx => {
        if (this.mergedTreesOpen.has(task.id)) this.mergedTreesOpen.delete(task.id); else this.mergedTreesOpen.add(task.id);
        cx.notify();
      });
      if (mergedOpen) for (const tree of foldedMerged) {
        add("tree", tree.row.id, {...tree, groupStart:false, hasAgents:false}, (cx, id) => this.navigateTree(tree.row, cx, id));
      }
    }
    const mainAgents = this.agentGroups(detail.mainAgents).primary;
    if (mainAgents.length) {
      add("main", "header", {label:"Main checkout", groupStart:detail.trees.length > 0 || tickets.length > 0, afterTickets:detail.trees.length === 0 && tickets.length > 0, hasAgents:true});
      for (const agent of mainAgents) add("agent", agent.row.id, {...agent, nested:true}, cx => this.open(agent.row, cx));
    }
    for (const mr of detail.openMrs) add("mr", mr.row.id, mr, (cx, id) => this.openUrl(mr.row.url, cx, id));
    if (detail.subtasks.length) {
      add("disclosure", "subtasks", {label:`Subtasks · ${detail.subtasks.length}`, expanded:this.subtasks.has(task.id)}, cx => {
        if (this.subtasks.has(task.id)) this.subtasks.delete(task.id); else this.subtasks.add(task.id);
        cx.notify();
      });
      if (this.subtasks.has(task.id)) for (const row of detail.subtasks)
        add("subtask", row.id, {row}, () => this.openNote(row));
    }
    if (!task.scope_space_ambiguous && !detail.trees.length && !taskSpace(task, this.liveState().spaces))
      add("action", "start", {label:"Start work", accent:true}, (cx, id) => this.open(task, cx, id));
    if (task.note) add("action", "note", {label:"Note", footer:true}, () => this.openNote(task));
    const artifacts = artifactItems(this, task);
    for (const {type, key, action, ...values} of artifacts.filter(item => item.footer)) add(type, key, values, action);
    const closedTickets = this.standaloneTickets(detail, true);
    const historyCount = detail.history.length + closedTickets.length;
    if (historyCount > 0) add("disclosure", "history", {
      label:"History", footer:true, count:historyCount, expanded:this.history.has(task.id),
    }, cx => {
      if (this.history.has(task.id)) this.history.delete(task.id);
      else { this.history.add(task.id); setArtifactsExpanded(this, task, false, cx, {remember:false}); }
      cx.notify();
    });
    add("action", "menu", {label:"Task actions", footer:true}, (cx, id) => this.openRowMenu(task, cx, id));
    for (const {type, key, action, ...values} of artifacts.filter(item => !item.footer)) add(type, key, values, action);
    if (this.history.has(task.id)) {
      if (detail.history.length) {
        const label = detail.history.every(m => forgeName(m.row) === "GitHub") ? "PRs"
          : detail.history.some(m => forgeName(m.row) === "GitHub") ? "PRs / MRs" : "MRs";
        add("resource-heading", "mrs", {label:`${label} · ${detail.history.length}`, resource:true});
        for (const entry of detail.history) add("mr", entry.row.id, {...entry, historical:true, resource:true},
          (cx, id) => this.openUrl(entry.row.url, cx, id));
      }
      if (closedTickets.length) {
        add("resource-heading", "tickets", {label:`Tickets · ${closedTickets.length}`, resource:true});
        for (const row of closedTickets) add("ticket", row.id, {row, historical:true, resource:true},
          (cx, id) => this.openUrl(row.url, cx, id));
      }
    }
    return items;
  }

  looseItems(row) {
    const items = [];
    const add = (type, key, values, action) => {
      const id = `${row.id}/loose/${type}/${key}`;
      items.push({id, kind:"detail", parent:row, type, ...values, action:cx => action(cx, id)});
    };
    const ticket = row.kind === "ticket" ? row : null;
    if (ticket) add("ticket", row.id, {row}, (cx, id) => this.openUrl(row.url, cx, id));
    const trees = row.kind === "tree" ? [row] : (row.children ?? []).filter(child => child.kind === "tree");
    for (const tree of trees) {
      const mr = tree.children?.find(child => child.kind === "mr");
      const agents = taskDetail({children:[tree]}, [], this.liveState().live).trees[0]?.agents ?? [];
      const groups = this.agentGroups(agents, tree);
      add("tree", tree.id, {row:tree, mr, loose:true, ticket, hasAgents:groups.primary.length > 0}, (cx, id) => this.navigateTree(tree, cx, id));
      this.addTreeAgents(add, tree, agents);
    }
    const mrs = new Map((row.kind === "mr" ? [row] : walk(row.children)).filter(child => child.kind === "mr")
      .map(mr => [mr.url || mr.id || mr, mr]));
    for (const mr of mrs.values()) add("mr", mr.id, {row:mr, tickets:[], historical:["merged", "closed"].includes(mr.state?.toLowerCase())},
      (cx, id) => this.openUrl(mr.url, cx, id));
    if (ticket && !isClosedTicket(ticket)) add("action", "make-task", {label:"Make task"}, () => this.makeTask(ticket));
    if (ticket) add("action", "attach", {label:"Attach to task…"}, () => {
      const tasks = [...new Map(walk(this.data?.rows).filter(task => task.kind === "task" && !task.done && task.task && task.project === ticket.project)
        .map(task => [task.task, task])).values()];
      this.formOverlay("attach-task", {ticket:ticket.target, tasks, project:ticket.project ?? this.project});
    });
    if (["ticket", "mr"].includes(row.kind)) add("action", "url", {
      label:`Open in ${forgeName(row)}`, link:true,
    }, (cx, id) => this.openUrl(row.url, cx, id));
    return items;
  }

  makeTask(ticket) {
    this.formOverlay("new", {project:ticket.project ?? this.project, prefill:{title:ticketTitle(ticket), ticket:ticket.target ?? ""}});
  }

  treeState(t, row, {compact = false, hideMerged = false, hideChanges = false} = {}) {
    const marks = treeMarks(row);
    const parts = [];
    if (marks.changes && !hideChanges) parts.push([`${marks.changes} uncommitted`, t.working,
      `${marks.changes} uncommitted ${marks.changes === 1 ? "file" : "files"}`]);
    if (marks.unpushed) parts.push([`↑${marks.unpushed}${compact ? "" : " unpushed"}`, t.blocked,
      `${marks.unpushed} unpushed ${marks.unpushed === 1 ? "commit" : "commits"}`]);
    if (marks.merged && !hideMerged) parts.push(["merged", t.dim, "merged"]);
    if (marks.quietDays !== null) parts.push([`${compact ? "" : "quiet "}${marks.quietDays}d`, t.dim, `quiet ${marks.quietDays}d`]);
    if (!parts.length) return null;
    return h_flex().min_w(0).gap(6).text_size(11).items_center().tooltip(parts.map(([, , label]) => label).join(" · "))
      .when(compact, el => el.flex_none().max_w("100%").flex_wrap())
      .children(parts.map(([label, tone]) => div().when(compact, el => el.flex_none().max_w("100%").whitespace_normal())
        .when(!compact, el => el.min_w(0).truncate()).text_color(tone).child(label)));
  }

  innerRow(t, item) {
    const selected = this.panelFocused() && item.id === this.selected && !((item.footer || item.ticketsHeader || item.mergedHeader) && this.pointerSelected === item.id);
    const pending = this.busy && this.busyAction === item.id;
    const focus = focused();
    const here = item.type === "agent" ? Boolean(focus?.terminal &&
      [item.row?.terminal, item.live?.address, item.live?.pane].includes(focus.terminal))
      : item.type === "tree" && this.currentTree(focus?.cwd) === item.row;
    return h_flex().relative().id(item.id).h(28).flex_none().px(6).gap(6).items_center().rounded(7)
      .min_w(0).text_size(12).text_color(t.foreground)
      .when(selected, el => el.bg(t.selected)).hover(el => el.bg(selected ? t.selected : t.hover))
      .when(here, el => el.child(div().absolute().left(0).top(5).bottom(5).w(2).rounded(1).bg(t.accent)
        .tooltip("You are here").accessibility_label("You are here")))
      .opacity(this.busy && !pending && ![`${item.id}/shell`, `${item.id}/new-agent`, `${item.id}/mr`, `${item.id}/ticket`].includes(this.busyAction) ? 0.4 : 1)
      .when(Boolean(item.action), el => el.cursor_pointer()
        .on_hover((hovered, cx) => this.hoverRow(item.id, hovered, cx))
        .on_click((_event, cx) => { cx.stop_propagation(); this.pointerSelected = item.footer || item.ticketsHeader || item.mergedHeader ? item.id : null; this.taskClick(item, cx); }))
      .when(Boolean(this.menuTarget(item)), el => el.on_mouse_down("right", (_event, cx) => {
        this.openRowMenu(item, cx); cx.stop_propagation();
      }));
  }

  treeActions(t, tree, mr, id) {
    const action = `${id}/shell`;
    return [h_flex().flex_none().items_center()
      .child(iconButton(t, action, "terminal", "Open terminal in worktree",
        cx => this.openLoose(tree, true, cx, {action}),
        {size:20, disabled:this.busy || !(tree.cwd || treeMarks(tree).path), spinning:this.busy && this.busyAction === action}))];
  }

  externalLink(t, id, row, content = [], task = null) {
    const mr = row.kind === "mr";
    const key = mr ? row.label?.match(/[!#]\d+/)?.[0] ?? "MR" : row.target ?? "ticket";
    return h_flex().id(id).min_w(0).gap(8).items_center().text_color(t.muted).cursor_pointer()
      .tooltip(row.label?.trim() ? `${row.label.trim()}\nOpen ${key} in ${forgeName(row)}` : `Open ${key} in ${forgeName(row)}`)
      .opacity(this.busy && this.busyAction !== id ? 0.4 : 1)
      .hover(el => el.text_color(t.foreground).underline())
      .when(this.panelFocused() && this.selected === row.id, el => el.bg(t.selected))
      .on_mouse_down("right", (_event, cx) => {cx.stop_propagation(); this.openRowMenu(row, cx, null, task);})
      .on_click((_event, cx) => {cx.stop_propagation(); this.openUrl(row.url, cx, id);})
      // The spinner trails the content only while the link opens, so resting links keep even gaps.
      .children(content.filter(Boolean))
      .when(this.busy && this.busyAction === id, el => el.child(icon("spinner", 11).text_color(t.dim).spin(900)));
  }

  mrState(t, mr, historical = false, state = mr?.state?.toLowerCase()) {
    const key = mr?.label?.match(/[!#]\d+/)?.[0] ?? "MR";
    return h_flex().flex_none().gap(12).items_center().text_color(historical || ["merged", "closed"].includes(state) ? t.dim : t.muted)
      .children(mrPills(mr, {historical, state}).map(spec => pill(t, {...spec,
        tooltip:`${spec.label} — open ${key} in ${forgeName(mr)}`})));
  }

  agentLine(t, line, item) {
    const status = item.live && ["working", "blocked", "done", "idle"].includes(item.status) ? item.status : "unknown";
    const treeName = item.tree?.tree ?? item.tree?.label;
    const activity = status === "working" ? this.activity(item.live, treeName) : null;
    const savedLabel = shared("berbr.agentLabels")?.[agentIdentity(item.row, item.tree)]?.label;
    const saved = shared("berbr.agentLabels")?.[agentIdentity(item.row, item.tree)];
    const program = item.live?.program ?? saved?.program;
    const rawTitle = activity ? activity.text
      : agentActivity(item.live?.title?.trim() || savedLabel || item.row.label || "Agent", item.live?.app ?? program?.name, treeName)
        || item.row.label || "Agent";
    // Avoid echoing "Waiting for your answer" beside "Waiting for you" on the same blocked line.
    const title = status === "blocked" && isGenericWaitingTitle(rawTitle)
      ? (treeName || (item.row.label && !isGenericWaitingTitle(item.row.label) ? item.row.label : "Agent")) : rawTitle;
    const mark = program?.icon
      ? program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)
      : icon("terminal", 14).text_color(t.dim);
    const label = activity ? activity.elapsed : !item.live ? item.row.resume_blocked ? "unknown" : "stopped"
      : status === "blocked" ? this.attention(item.live) : status === "done" ? "finished" : "";
    return line.text_size(12).text_color(t.muted)
      .child(mark.flex_none().tooltip(program?.name || "Terminal").accessibility_label(program?.name || "Terminal"))
      .child(div().flex_1().min_w(0).truncate().tooltip(title).text_color(item.live ? t.muted : t.dim).child(title))
      .child(h_flex().min_w(0).max_w("50%").gap(4).items_center().text_size(11)
        .when(!item.live && !item.row.resume_blocked && Boolean(item.row.session && (item.row.cwd || item.tree?.cwd)), el => el.cursor_pointer()
          .tooltip("Resume agent").on_click((_event, cx) => {
            cx.stop_propagation(); this.open({...item.row, cwd:item.row.cwd || item.tree?.cwd}, cx, item.id);
          }))
        .when(Boolean(item.row.resume_blocked), el => el.tooltip("A running agent may be using this conversation"))
        .text_color(["blocked", "done"].includes(status) ? t[status] : t.dim)
        // A saved conversation has no live state to mark: its word alone says so.
        .when(Boolean(activity), el => el.child(icon("spinner", 11).text_color(t.working).spin(900)))
        .when(!activity && Boolean(item.live), el => el.child(statusMark(t, status)))
        .when(Boolean(label), el => el.child(div().min_w(0).truncate().tooltip(label).child(label))));
  }

  detailRow(t, item) {
    if (item.type === "resource-heading") return div().id(item.id).h(24).px(6).pt(6)
      .text_size(11).text_color(t.dim).child(item.label);
    const pending = this.busy && this.busyAction === item.id;
    const line = this.innerRow(t, item);
    const mark = name => pending ? icon("spinner", 11).text_color(t.dim).spin(900) : icon(name, 12).text_color(t.dim);
    if (["artifact-tools", "artifact", "artifact-status"].includes(item.type)) {
      renderArtifact(this, t, item, line);
    } else if (item.type === "tree") {
      if (!treeFocusTarget(item.row, agents(), panes())) line.tooltip("No live agent — open a terminal or start an agent from the menu");
      line.h_auto().min_h(28).flex_col().items_stretch().gap(2).py(3);
      const changes = treeMarks(item.row).changes;
      const heading = h_flex().id(`${item.id}/heading`).h(24).min_w(0).gap(6).items_center()
        .child(mark("git-branch").flex_none())
        .child(h_flex().flex_1().min_w(0).gap(6).items_center()
          .child(div().id(`${item.id}/name`).min_w(0).truncate().text_size(13).font_medium()
            .text_color(isMergedTree(item.row) || ["merged", "closed"].includes(item.mr?.state?.toLowerCase()) ? t.muted : t.foreground)
            .tooltip(item.row.label ?? item.row.tree ?? "Untitled").child(item.row.label ?? item.row.tree ?? "Untitled"))
          // Like an editor's modified mark: uncommitted work sits beside the name it belongs to.
          .when(!item.loose && changes > 0, el => el.child(div().flex_none().size(6).rounded_full().bg(t.working)
            .tooltip(`${changes} uncommitted ${changes === 1 ? "file" : "files"}`)
            .accessibility_label(`${changes} uncommitted ${changes === 1 ? "file" : "files"}`))));
      const diff = item.row.diff;
      if (diff && (diff.adds > 0 || diff.dels > 0)) heading.child(h_flex().id(`${item.id}/diff`).flex_none().gap(4).text_size(11)
        .tooltip("Worktree diff against the merge-base with the default branch. Includes uncommitted tracked changes; excludes untracked files.")
        .child(div().flex_none().text_color(t.ansi2 ?? t.done ?? t.dim).child(`+${diff.adds}`))
        .child(div().flex_none().text_color(t.ansi1 ?? t.blocked ?? t.dim).child(`−${diff.dels}`)));
      heading.children(this.treeActions(t, item.row, item.mr, item.id));
      const summary = [item.row.branch, item.row.body, item.mr?.label, ...mrPills(item.mr).map(spec => spec.label),
        item.row.diff ? `+${item.row.diff.adds} −${item.row.diff.dels}` : ""].filter(Boolean).join(" · ");
      // MR and CI stay below the branch; the branch name yields width to its diff and terminal action.
      const right = h_flex().id(`${item.id}/metadata`).min_w(0).pl(18).flex_wrap().gap(12).items_center().tooltip(summary);
      if (item.loose && item.row.branch) right.child(div().flex_1().min_w(0).truncate()
        .text_size(11).text_color(t.dim).tooltip(item.row.branch).child(item.row.branch));
      const state = this.treeState(t, item.row, {compact:true, hideMerged:Boolean(item.mr && !item.loose), hideChanges:!item.loose});
      if (state) right.child(state);
      // One link per target: the MR number and its CI state open the same page, so they are one control.
      if (item.mr && !item.loose) right.child(this.externalLink(t, `${item.id}/mr`, item.mr, [
        tag(t, item.mr.label?.match(/[!#]\d+/)?.[0] ?? "MR"),
        this.mrState(t, item.mr, false, isMergedTree(item.row) ? "merged"
          : item.row.mr_state ?? item.mr.state?.toLowerCase()).max_w("100%").flex_wrap(),
      ]).flex_none().max_w("100%").flex_wrap()).children(this.mrTicketLinks(t, item));
      line.child(heading);
      if ((item.mr && !item.loose) || (item.loose && item.row.branch) || state) line.child(right);
    } else if (item.type === "ticket") {
      line.child(this.externalLink(t, `${item.id}/ticket`, item.row, [div().child(item.row.target ?? "Ticket")], item.parent)
        .flex_none().tooltip(`Open in ${forgeName(item.row)}`))
        .child(chip(t, normalizeTicketState(item.row.state)))
        .child(div().flex_1().min_w(0).truncate().child(ticketTitle(item.row)));
    } else if (item.type === "agent") {
      this.agentLine(t, line, item);
    } else if (item.type === "mr") {
      const iid = item.row.label?.match(/[!#]\d+/)?.[0] ?? "MR";
      const title = item.row.label?.replace(/^\s*[!#]\d+\s*/, "") ?? "";
      line.text_color(item.historical ? t.dim : t.foreground).child(mark("git-compare"))
        .child(this.externalLink(t, `${item.id}/mr`, item.row, [
          div().flex_none().child(iid),
          div().flex_1().min_w(0).truncate().child(title),
          this.mrState(t, item.row, item.historical),
        ]).flex_1().text_color(item.historical ? t.dim : t.foreground));
      line.h_auto().min_h(28).py(3).flex_wrap().children(this.mrTicketLinks(t, item));
    } else if (item.type === "subtask") {
      line.child(pending ? mark("file-text") : statusMark(t, this.signal(item.row).status))
        .child(div().flex_1().min_w(0).truncate().child(item.row.title ?? item.row.label ?? "Untitled task"));
    } else if (item.type === "disclosure") {
      line.text_color(t.dim).child(mark(item.expanded ? "chevron-down" : "chevron-right"))
        .child(div().min_w(0).truncate().text_size(12).child(item.label));
    } else if (item.type === "main") {
      line.child(icon("folder", 12).text_color(t.dim))
        .child(div().text_size(12).text_color(t.muted).child(item.label));
    }
    // The agent icon aligns with the branch name and MR metadata. Spacing,
    // rather than connecting rules, separates worktree groups.
    if (item.nested) return div().ml(18).child(line);
    // The hairline starts at the text column, as in a grouped list, so icons keep one clean edge.
    return div().when(Boolean(item.groupStart), el => el.mt(item.afterTickets ? 4 : TASK_GROUP_GAP)
      .when(!item.afterTickets, el => el.child(div().ml(24).mb(TASK_GROUP_GAP).h(1).flex_none().bg(t.border)))).child(line);
  }

  addTicket(task) {
    const detail = this.liveState().detail(task);
    this.formOverlay("ticket", {
      task:task.task, title:task.title ?? task.label, project:task.project ?? this.project, row:task,
      tickets:[...detail.tickets.open, ...detail.tickets.closed].map(ticket => ticket.target),
      trees:detail.trees.map(tree => tree.row),
    });
  }

  standaloneTickets(detail, closed = false, historyVisible = false) {
    // An open ticket remains visible above the branches if its only MR is in collapsed History.
    const linked = new Set([...detail.trees, ...detail.openMrs, ...(closed || historyVisible ? detail.history : [])]
      .flatMap(item => item.tickets ?? []));
    return detail.tickets[closed ? "closed" : "open"].filter(row => !linked.has(row.target));
  }

  mrTicketLinks(t, item) {
    const rows = item.parent?.children?.filter(row => row.kind === "ticket") ?? [];
    return (item.tickets ?? []).map(key => {
      const row = rows.find(row => row.target === key);
      return row?.url ? this.externalLink(t, `${item.id}/ticket/${key}`, row, [tag(t, key)], item.parent).flex_none()
        : tag(t, key).text_color(t.dim);
    });
  }

  ticketsLine(t, task, detail) {
    return h_flex().min_h(26).gap(8).items_center().flex_wrap().min_w(0)
      .children(this.standaloneTickets(detail, false, this.history.has(task.id)).map(row => this.externalLink(t, `${task.id}/${row.id}`, row, [
        div().text_size(12).child(row.target ?? row.label ?? "Ticket"),
        div().min_w(0).truncate().text_size(11).text_color(normalizeTicketState(row.state) === "In review" ? t.accent : t.dim)
          .child(normalizeTicketState(row.state)),
      ], task).h(26).max_w("100%").text_color(t.muted)))
      .child(iconButton(t, `${task.id}/add-ticket`, "plus", "Add ticket", () => this.addTicket(task), {size:20, disabled:this.busy}));
  }

  taskResources(t, task, items) {
    return h_flex().id(`${task.id}/resources`).min_w(0).min_h(28).mt(TASK_GROUP_GAP).pt(6).gap(2).items_center().flex_wrap()
      .border_t_1().border_color(t.border)
      .children(items.filter(item => item.footer).map(item => {
        const menu = item.label === "Task actions", note = item.type === "action" && !menu;
        const label = menu ? "⋯" : item.type === "artifacts" ? "Artifacts" : item.label;
        const glyph = menu ? null : note ? "file-text" : item.type === "artifacts" ? "folder" : "clock";
        const control = this.innerRow(t, item).h(28).px(6).gap(4.5).text_size(12).text_color(t.muted).flex_none()
          .accessibility_label(menu ? "Task actions" : note ? "Open note" : `${label}, ${item.expanded ? "expanded" : "collapsed"}`)
          .tooltip(menu ? "Task actions" : note ? "Open note" : `${item.expanded ? "Collapse" : "Expand"} ${label.toLowerCase()}`)
          .when(item.expanded, el => el.bg(this.panelFocused() && this.selected === item.id && this.pointerSelected !== item.id ? t.selected : t.raised).text_color(t.foreground))
          .when(Boolean(glyph), el => el.child(icon(glyph, 12).text_color(t.dim)))
          .child(label)
          .when(Boolean(item.count > 0), el => el.child(countBadge(t, item.count, {active:Boolean(item.expanded)})))
          .when(note, el => el.child(div().text_color(t.dim).child("↗")))
          .when(!note && !menu, el => el.child(icon(item.expanded ? "chevron-down" : "chevron-right", 11).text_color(t.dim)));
        return menu ? h_flex().flex_1().justify_end().child(control) : control;
      }));
  }

  taskBlock(t, task) {
    const waiting = this.waitingItems(task);
    if (task.id !== this.expanded) {
      if (!waiting.length) return this.taskRow(t, task);
      const rows = this.liveState().detail(task);
      return v_flex().child(this.taskRow(t, task)).children(waiting.map(item => {
        const agent = rows.trees.flatMap(tree => tree.agents.map(agent => ({...agent, tree:tree.row})))
          .concat(rows.mainAgents).find(agent => agent.live?.address === item.agent.address);
        return v_flex().child(this.agentLine(t, h_flex().h(24).mx(28).gap(6).items_center().min_w(0)
          .on_mouse_down("right", (_event, cx) => {
            cx.stop_propagation();
            this.openRowMenu({id:item.id, kind:"detail", type:"agent",
              row:agent?.row ?? {kind:"agent", terminal:item.agent.address}}, cx);
          }), agent ?? {
          row:{label:item.agent.title}, live:item.agent, status:"blocked",
        })).child(this.waitingCard(t, item));
      }));
    }
    const detail = this.liveState().detail(task);
    const items = this.detailItems(task, detail);
    const body = v_flex().px(10).pt(6).pb(8).min_w(0);
    if (detail.excerpt) body.child(div().relative().pb(6)
      .child(div().absolute().left(11).top(2).bottom(8).w(2).rounded(1).bg(t.border))
      .child(div().pl(24).pr(6).max_h(32).overflow_hidden().line_height(1.35)
        .whitespace_normal().text_size(12).text_color(t.muted)
        .tooltip("Task preview · open Note for the full text")
        .child(this.clampExcerpt(detail.excerpt))));
    if (detail.stateItems?.length) body.child(this.stateSummaryCard(t, task, detail));
    body.children(items.filter(item => item.type !== "action" && !item.footer && !item.resource).map(item => v_flex().child(this.detailRow(t, item))
        .when(item.ticketsHeader && item.expanded, el => el.child(div().px(6).pb(4).child(this.ticketsLine(t, task, detail))))
        .when(item.type === "agent" && item.live?.status === "blocked", el => {
          const prompt = waiting.find(prompt => prompt.agent.address === item.live.address);
          if (prompt) el.child(this.waitingCard(t, prompt, {nested:true}));
          return el;
        })));
    if (items.some(item => item.type === "action" && !item.footer))
      body.child(this.actionRows(t, items.filter(item => !item.footer)));
    body.children(waiting.filter(prompt => !items.some(item => item.type === "agent" && item.live?.address === prompt.agent.address))
      .map(prompt => this.waitingCard(t, prompt)));
    body.child(this.taskResources(t, task, items));
    body.children(items.filter(item => item.resource).map(item => this.detailRow(t, item)));
    return this.expandedBlock(t, this.taskRow(t, task), body, this.signal(task).liveSpace?.active);
  }

  /** Two lines of the excerpt for the panel's width: an explicit ellipsis instead of a clipped third line. */
  clampExcerpt(text) {
    const limit = Math.max(40, 2 * Math.floor(((this.panelWidth ?? 420) - 68) / 6.3) - 4);
    if (text.length <= limit) return text;
    const head = text.slice(0, limit - 1).trimEnd();
    const space = head.lastIndexOf(" ");
    const wordSafe = space >= head.length - 12 && space >= 24 ? head.slice(0, space).replace(/[,:;—–-]+$/, "") : head;
    return `${wordSafe}…`;
  }

  clampStateLine(text, lines = 2) {
    const perLine = Math.max(26, Math.floor(((this.panelWidth ?? 420) - 92) / 6.3));
    const limit = lines * perLine - 4;
    if (text.length <= limit) return text;
    const head = text.slice(0, limit - 1).trimEnd();
    const space = head.lastIndexOf(" ");
    const wordSafe = space >= head.length - 12 && space >= 20 ? head.slice(0, space).replace(/[,:;—–-]+$/, "") : head;
    return `${wordSafe}…`;
  }

  stateSummaryCard(t, task, detail) {
    const items = detail.stateItems ?? [];
    const hasMore = items.length > 3;
    const expanded = hasMore && this.stateExpanded.has(task.id);
    const shown = expanded ? items : items.slice(0, 3);
    const toggle = cx => {
      if (this.stateExpanded.has(task.id)) this.stateExpanded.delete(task.id);
      else this.stateExpanded.add(task.id);
      cx.notify();
    };
    const header = h_flex().min_w(0).gap(6).items_center();
    if (hasMore) {
      header.child(keyboardControl(h_flex().id(`current-state-toggle-${task.id}`), toggle, this.busy)
        .flex_1().min_w(0).gap(6).items_center().cursor_pointer()
        .tooltip(expanded ? "Collapse state summary" : `Show all ${items.length} state items`)
        .accessibility_label(expanded ? "Collapse state summary" : `Show all ${items.length} state items`)
        .hover(el => el.text_color(t.foreground))
        .on_click((_event, cx) => { cx.stop_propagation(); if (!this.busy) toggle(cx); })
        .child(div().flex_1().min_w(0).text_size(11).font_medium().text_color(t.muted).child("Summary"))
        .child(h_flex().flex_none().gap(3).items_center().text_size(11).text_color(t.dim)
          .child(expanded ? "Less" : `All ${items.length}`)
          .child(icon(expanded ? "chevron-down" : "chevron-right", 10).text_color(t.dim))));
    } else {
      header.child(div().flex_1().min_w(0).text_size(11).font_medium().text_color(t.dim)
        .tooltip("Summary of Current state · open Note for full text").child("Summary"));
    }
    if ((expanded || detail.currentStateTruncated) && task.note) {
      header.child(keyboardControl(h_flex().id(`current-state-note-${task.id}`), () => this.openNote(task), this.busy)
        .flex_none().gap(2).items_center().cursor_pointer().text_size(11).text_color(t.muted)
        .tooltip(detail.currentStateTruncated ? "Current state preview · open Note for the full text" : "Open full task note")
        .accessibility_label("Open full task note")
        .hover(el => el.text_color(t.foreground).underline())
        .on_click((_event, cx) => { cx.stop_propagation(); if (!this.busy) this.openNote(task); })
        .child("Note").child(div().text_color(t.dim).child("↗")));
    }
    return v_flex().id(`current-state-${task.id}`).ml(18).mr(4).mb(6).px(10).py(7).gap(5)
      .rounded(7).bg(tint(t.raised, "70", t.background)).border_1().border_color(tint(t.border, "99", t.border))
      .child(header)
      .children(shown.map(item => {
        const dotColor = item.tone === "blocked" ? t.blocked : item.tone === "accent" ? t.accent
          : item.tone === "done" ? t.done : t.dim;
        const headColor = item.tone === "blocked" ? t.blocked : t.foreground;
        const tip = item.heading ? `${item.heading} — ${item.text}` : item.text;
        const row = h_flex().min_w(0).gap(6).items_start().tooltip(tip)
          .child(div().flex_none().mt(6).size(4).rounded_full().bg(dotColor));
        if (expanded) {
          return row.child(v_flex().flex_1().min_w(0).gap(1)
            .when(Boolean(item.heading), el => el.child(div().min_w(0).truncate().text_size(11.5).font_medium()
              .text_color(headColor).child(item.heading)))
            .child(div().min_w(0).max_h(31).overflow_hidden().line_height(1.32).whitespace_normal()
              .text_size(11.5).text_color(t.muted).child(this.clampStateLine(item.text, 2))));
        }
        if (item.heading && item.heading.length <= 18) {
          return row.child(h_flex().flex_1().min_w(0).gap(5).items_center()
            .child(div().flex_none().text_size(11.5).font_medium().text_color(headColor).child(item.heading))
            .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(item.text)));
        }
        if (item.heading) {
          return row.child(v_flex().flex_1().min_w(0).gap(0.5)
            .child(div().min_w(0).truncate().text_size(11.5).font_medium().text_color(headColor).child(item.heading))
            .child(div().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(item.text)));
        }
        return row.child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(item.text));
      }));
  }

  actionRows(t, items) {
    const actions = h_flex().min_h(28).flex_none().px(6).pt(2).gap(4).items_center().min_w(0).flex_wrap();
    for (const item of items.filter(item => item.type === "action")) {
      if (item.close) actions.child(div().flex_1());
      const pending = this.busy && this.busyAction === item.id;
      actions.child(this.innerRow(t, item).text_size(12).text_color(item.accent ? t.accent : t.muted)
        .when(Boolean(item.accent), el => el.px(10).font_medium().bg(tint(t.accent, "16", t.raised))
          .border_1().border_color(tint(t.accent, "3d", t.border)))
        .justify_center().accessibility_label(item.label)
        .hover(el => item.accent ? el.bg(tint(t.accent, "26", t.hover)).text_color(t.accent) : el.bg(t.hover).text_color(item.close ? t.blocked : t.foreground))
        .when(item.link, el => el.tooltip(item.label).hover(el => el.text_color(t.foreground).underline()))
        .child(div().when(pending, el => el.invisible()).child(item.label))
        .when(pending, el => el.child(h_flex().absolute().inset_0().items_center().justify_center()
          .child(icon("spinner", 11).text_color(t.dim).spin(900)))));
    }
    return actions;
  }

  expandedBlock(t, header, body, active = false) {
    return v_flex().my(6).flex_none().min_w(0).rounded(10).border_1().shadow_sm()
      .border_color(active ? tint(t.accent, "66", t.border) : t.border).bg(t.background)
      .child(header).child(body);
  }

  looseContent(t, row, reason) {
    const tree = row.kind === "tree" ? row : row.children?.find(child => child.kind === "tree");
    const state = tree && this.treeState(t, tree);
    return v_flex().flex_1().min_w(0).gap(2)
      .child(div().min_w(0).truncate().text_size(13).child(row.label ?? row.target ?? "Untitled"))
      .child(h_flex().min_w(0).gap(4).items_center().text_size(11).text_color(t.dim).tooltip(reason)
        .child(div().min_w(0).truncate().child(reason))
        .when(Boolean(state), el => el.child("·").child(state)));
  }

  looseRow(t, row, section) {
    const selected = this.panelFocused() && row.id === this.selected;
    const expanded = row.id === this.expanded;
    const detail = section === "todo" ? (forgeName(row) === "GitHub" ? "GitHub issue" : "Assigned in Jira") : this.liveState().reason(row);
    const reason = this.scopeProjects?.length > 1 && row.project ? `${row.project} · ${detail}` : detail;
    const kindIcon = { ticket:"file-text", tree:"git-branch", mr:"git-compare" }[row.kind] ?? "file-text";
    const line = h_flex().id(`loose-${row.id}`).h(44).flex_none().px(8).gap(10).items_center().rounded(8)
      .when(selected, el => el.bg(t.selected)).hover(el => el.bg(selected ? t.selected : t.hover)).cursor_pointer()
      .opacity(this.busy ? 0.4 : 1)
      .on_hover((hovered, cx) => this.hoverRow(row.id, hovered, cx))
      .on_mouse_down("right", (_event, cx) => {cx.stop_propagation(); this.openRowMenu(row, cx);})
      .on_click((_event, cx) => this.taskClick(row, cx));
    if (row.kind === "agent") {
      const live = row.terminal && this.liveState().live.get(row.terminal);
      return this.agentLine(t, line, {row, live, status:live?.status});
    }
    return line.child(icon(kindIcon).text_color(t.dim))
      .child(this.looseContent(t, row, reason))
      .when(section === "todo" && row.kind === "ticket" && !isClosedTicket(row),
        el => el.child(div().flex_none().when(this.hovered !== row.id, el => el.invisible())
          .child(button(t, `make-task-${row.id}`, "Make task", () => this.makeTask(row), "ghost", this.busy))))
      .child(div().w(22).flex_none().when(!(expanded || this.hovered === row.id || selected), el => el.invisible()).child(iconButton(t, `details-${row.id}`,
        expanded ? "chevron-down" : "chevron-right", expanded ? "Collapse details" : "Expand details",
        cx => {
          this.selected = row.id; this.handle.focus();
          this.setExpanded(expanded ? null : row.id, cx);
        }, {size:22, disabled:this.busy})));
  }

  looseBlock(t, row, section) {
    const header = this.looseRow(t, row, section);
    if (row.id !== this.expanded) return header;
    const items = this.looseItems(row);
    const body = v_flex().pl(24).pr(8).pb(4).min_w(0)
      .child(div().px(6).py(4).text_size(12).text_color(t.muted).whitespace_normal().child(this.liveState().why(row)))
      .children(items.filter(item => item.type !== "action").map(item => this.detailRow(t, item)))
      .child(this.actionRows(t, items));
    return this.expandedBlock(t, header, body);
  }

  mrListRow(t, row) {
    const selected = this.panelFocused() && this.selected === row.id;
    const pending = this.busy && this.busyAction === row.id;
    const flags = mrFlags(row);
    const iidMatch = (row.label ?? "").match(/^\s*([!#]\d+)\s*(.*)$/);
    const iid = iidMatch ? iidMatch[1] : null;
    const cleanTitle = (iidMatch ? iidMatch[2] : (row.label ?? row.title ?? "MR")) || "MR";
    const normTitle = cleanTitle.trim().toLowerCase();
    const distinctTasks = row.tasks.filter(task => {
      const name = String(task.title ?? task.label ?? task.task ?? "").trim().toLowerCase();
      return name && name !== normTitle;
    });
    const context = [
      this.scopeProjects?.length > 1 ? row.project : null,
      row.repository,
      row.tasks.length && !distinctTasks.length && row.branch ? row.branch : null,
      ...distinctTasks.map(task => task.title ?? task.label ?? task.task),
    ];
    if (!row.tasks.length && row.task && row.task.trim().toLowerCase() !== normTitle) context.push(row.task);
    const primaryTask = row.tasks[0] ?? null;
    const spinningCi = !row.completed && flags.ci === "running" && row.ci_freshness !== "Cached";
    const glyphName = pending || spinningCi ? "spinner"
      : row.completed ? "check"
      : flags.ready && !flags.needsYou ? "circle-check" : "git-compare";
    const glyphTone = row.completed || flags.draft ? t.dim
      : flags.needsYou ? t.blocked
      : flags.ready ? t.accent
      : spinningCi ? t.working : t.muted;
    const monoFont = settings()?.font_family;
    return v_flex().id(row.id).flex_none().min_w(0).px(8).py(8).gap(5).rounded(8)
      .when(selected, el => el.bg(t.selected)).hover(el => el.bg(selected ? t.selected : t.hover))
      .cursor_pointer().opacity(this.busy ? 0.4 : 1)
      .tooltip([row.label, row.branch, row.url].filter(Boolean).join("\n"))
      .accessibility_label(`Open ${row.label ?? "MR"}`)
      .on_click((_event, cx) => this.taskClick(row, cx))
      .on_mouse_down("right", (_event, cx) => {cx.stop_propagation(); this.openRowMenu(row, cx);})
      .child(h_flex().min_w(0).gap(6).items_center()
        .child(icon(glyphName, 13).text_color(glyphTone).when(pending || spinningCi, el => el.spin(900)))
        .when(Boolean(iid), el => el.child(div().flex_none().text_size(12).text_color(row.completed ? t.dim : t.muted)
          .when(Boolean(monoFont), m => m.font_family(monoFont)).child(iid)))
        .child(div().flex_1().min_w(0).truncate().text_size(13).font_medium().text_color(row.completed ? t.dim : t.foreground)
          .child(cleanTitle)))
      .when(context.some(Boolean) || Boolean(primaryTask), el => el.child(h_flex().pl(19).min_w(0).gap(6).items_center()
        .when(context.some(Boolean), s => s.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim)
          .tooltip(context.filter(Boolean).join(" · ")).child(context.filter(Boolean).join(" · "))))
        .when(Boolean(primaryTask), s => s.child(keyboardControl(h_flex().id(`${row.id}/task`), cx => {
          setShared("berbr.jumpTarget", {project:primaryTask.project ?? row.project ?? this.project ?? this.data?.project, task:primaryTask.id, row:row.id, kind:"mr"});
          this.receiveJump(cx);
        }, this.busy).flex_none().h(18).px(5).gap(3).items_center().rounded(4)
          .bg(t.raised).border_1().border_color(t.border).text_size(10.5).text_color(t.muted).cursor_pointer()
          .tooltip(`Go to task “${primaryTask.title ?? primaryTask.label ?? primaryTask.task}”`)
          .accessibility_label(`Go to task ${primaryTask.title ?? primaryTask.label ?? primaryTask.task}`)
          .hover(b => b.bg(t.hover).text_color(t.foreground))
          .on_click((_event, cx) => {
            cx.stop_propagation();
            if (this.busy) return;
            setShared("berbr.jumpTarget", {project:primaryTask.project ?? row.project ?? this.project ?? this.data?.project, task:primaryTask.id, row:row.id, kind:"mr"});
            this.receiveJump(cx);
          })
          .child("↳ Task")))))
      .child(h_flex().pl(19).min_w(0).gap(12).flex_wrap().children(mrListPills(row).map(spec => pill(t, spec))));
  }

  banner(t, id, message, dismiss, prefix = "") {
    message = String(message);
    const expanded = this.expandedBanners.get(id) === message;
    const firstLine = message.split(/\r?\n/).find(line => line.trim())?.trim() ?? "Unknown error";
    const summary = prefix + (firstLine.length > 160 ? firstLine.slice(0, 157) + "…" : firstLine);
    const toggle = cx => {
      if (expanded) this.expandedBanners.delete(id); else this.expandedBanners.set(id, message);
      cx.notify();
    };
    const text = "<p>" + message.replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/\r?\n/g, "</p><p>") + "</p>";
    return v_flex().id(`banner-${id}`).flex_none().min_w(0).mx(10).mb(4).px(8).rounded(8).bg(tint(t.blocked, "12", t.raised))
      .border_l(2).border_color(t.blocked)
      .child(h_flex().h(32).flex_none().min_w(0).gap(6).items_center()
        .child(keyboardControl(h_flex().id(`${id}/toggle`), toggle).flex_1().min_w(0).gap(6).items_center().cursor_pointer()
          .tooltip(expanded ? "Hide details" : "Show details").accessibility_label(summary)
          .on_click((_event, cx) => {
            cx.stop_propagation();
            toggle(cx);
          })
          .child(icon(expanded ? "chevron-down" : "chevron-right", 12).text_color(t.dim))
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(summary)))
        .when(Boolean(dismiss), el => el.child(iconButton(t, id, "x", "Dismiss error", cx => {
          this.expandedBanners.delete(id); dismiss(cx);
        }, {size:22}))))
      .when(expanded, el => el.child(div().id(`${id}/details`).h(120).flex_none().min_h(0).overflow_y_scrollbar().pb(8)
        .child(TextView.html(`banner-text-${id}`, text).min_w(0).text_size(12).text_color(t.muted).selectable())));
  }

  render(cx) {
    if (this.form) return this.renderPanel(cx);
    const desired = shared("berbr.project");
    if (desired && desired !== this.project && desired !== this.pendingProject && !this.busy) {
      // Not here: switching notifies, and notifying while rendering throws. spawn
      // runs its body at once, still inside render; the sleep resumes after it.
      this.pendingProject = desired;
      cx.spawn(async cx => { await cx.sleep(0); this.switchProject(desired, cx); });
    } else if (desired === this.project && !this.loading) this.pendingProject = null;
    return this.withLive(() => this.renderPanel(cx));
  }

  renderPanel(cx) {
    const t = theme();
    if (this.data?.setup_required) return formView(this,t);
    if (this.form) return v_flex().size_full().min_h(0).track_focus(this.handle)
      .on_key_down((event, cx) => this.key(event, cx)).child(formView(this, t));
    const panelFocused = this.panelFocused();
    const mrView = this.view === "mrs";
    const sections = this.sections();
    const rows = this.rows(sections);
    if (!rows.some(row => row.id === this.selected) && this.contextRow?.id !== this.selected &&
        (mrView || panelFocused || this.followedSelection !== this.selected ||
          !walk(this.data?.rows).some(row => row.kind === "task" && row.id === this.selected)))
      this.selected = rows.find(row => row.id === this.expanded)?.id ?? rows[0]?.id ?? null;
    const allSections = this.liveState().sections;
    const open = allSections.filter(section => ["needs", "running", "progress", "todo"].includes(section.id))
      .reduce((count, section) => count + section.rows.filter(row => row.kind === "task").length, 0);
    const allOpenMrs = this.liveState().mrs.filter(mr => !mr.completed);
    const openMrCount = allOpenMrs.length;
    const mrAttention = allOpenMrs.some(mr => mrFlags(mr).needsYou);
    const disabled = this.loading || this.busy;
    const list = v_flex().id(mrView ? "berbr-mrs" : "berbr-tasks").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).px(6).py(4);
    let childCount = 0, selectedAt = -1;
    const pushItem = (element, matchesSelection = false) => {
      if (matchesSelection) selectedAt = childCount;
      childCount++;
      list.child(element);
    };
    if (!this.data && this.loading) {
      for (let index = 0; index < 5; index++) list.child(v_flex().h(44).flex_none().px(8).py(6).gap(6)
        .loop("opacity", {from:0.4, to:1, period:1200})
        .child(div().h(10).w("60%").rounded(4).bg(t.raised))
        .child(div().h(8).w("35%").rounded(4).bg(t.raised)));
    } else if (mrView) {
      const mrGroups = this.mrSections();
      if (this.data && !mrGroups.length) list.child(div().p(16).text_size(12).text_color(t.dim)
        .child(this.scopeProjects?.length === 0 ? "Select projects in Filters" : this.filter.trim() ? `Nothing matches “${this.filter.trim()}”` : this.mrAll ? "No MRs available" : "No open MRs"));
      for (const group of mrGroups) {
        pushItem(sectionHeader(t, group.id, group.label, group.rows.length, group.expanded,
          cx => this.toggleMrSection(group.id, cx), {prefix:"mr-section"}));
        if (group.expanded) for (const row of group.rows) pushItem(this.mrListRow(t, row), this.selected === row.id);
      }
    } else {
      if (this.filter.trim() && !sections.length) list.child(div().p(16).text_size(12).text_color(t.dim)
        .child(`Nothing matches “${this.filter.trim()}”`));
      if (this.data && !open && !this.filter.trim()) list.child(v_flex().p(16).gap(8).items_center()
        .child(div().text_size(13).text_color(t.muted).child(this.scopeProjects?.length === 0 ? "Select projects in Filters" : "No open tasks"))
        .child(button(t, "empty-new", "New task", () => this.formOverlay("new"))));
      for (const section of sections) {
        const headerId = `section-${section.id}`;
        const header = sectionHeader(t, section.id, section.label, section.rows.length, section.expanded,
          cx => this.toggleSection(section.id, cx), {selected:panelFocused && this.selected === headerId});
        if (section.id === "cleanup" && this.liveState().mergedTrees.length && (this.scopeProjects === null || this.scopeProjects.length === 1))
          header.child(button(t, "remove-merged", "Remove merged", () => this.formOverlay("remove-merged", {
            trees:this.liveState().trees, project:this.scopeProjects?.[0] ?? this.project,
          }), "ghost", disabled));
        pushItem(header, this.selected === headerId);
        if (section.expanded) for (const row of section.rows) {
          const ownsSelection = this.selected === row.id || Boolean(this.selected?.startsWith(`${row.id}/`));
          pushItem(row.kind === "task" ? this.taskBlock(t, row) : this.looseBlock(t, row, section.id), ownsSelection);
        }
      }
    }
    if (this.selected && this.pointerSelected !== this.selected && (this.selected !== this.revealed || selectedAt !== this.revealedAt)) {
      this.revealed = this.selected;
      this.revealedAt = selectedAt;
      if (selectedAt >= 0) this.scroll.scroll_to_item(selectedAt);
    }
    return v_flex().id("berbr").track_focus(this.handle).on_key_down((event, cx) => this.key(event, cx))
      .on_size_change((size, cx) => {
        if (Math.abs((this.panelWidth ?? 0) - size.width) >= 8) { this.panelWidth = size.width; cx.notify(); }
      })
      .size_full().min_h(0).min_w(0).bg(t.surface).text_color(t.foreground)
      .child(v_flex().id("berbr-search-toolbar").flex_none().px(10).pt(10).pb(6).gap(7)
        .child(h_flex().gap(6).items_center()
          .child(viewSwitcher(this, t, {openTasks:open, openMrs:openMrCount, mrAttention, hasData:Boolean(this.data)}))
          .child(boardFilters(this, t)))
        .child(h_flex().h(32).w_full().min_w(0).px(10).gap(8).items_center()
          .rounded(8).bg(t.raised).border_1().border_color(this.searchFocused ? t.accent : t.raised)
          .child(icon("search").text_color(t.dim))
          .child(Input.new(this.searchInput()).flex_1().min_w(0).h(30).border_0().bg(t.raised)
            .text_color(t.foreground).text_size(13))
          .when(!this.filter, el => el.child(kbd(t, "/")))
          .when(Boolean(this.filter), el => el.child(iconButton(t, "clear-search", "x", "Clear filter", cx => {
            this.clearSearch(); cx.notify();
          }, {size:22})))))
      .when(Boolean(this.error), el => el.child(this.banner(t, "dismiss-error", this.error, cx => {this.error = null; cx.notify();})))
      .when(Boolean(this.data?.warnings?.length), el => el.child(this.banner(t, "warnings", this.data.warnings.join("\n"), null,
        `${this.data.warnings.length} ${this.data.warnings.length === 1 ? "warning" : "warnings"} · `)))
      .child(list)
      .child(h_flex().id("berbr-footer").h(44).flex_none().pl(8).pr(10).gap(4).items_center().border_t_1().border_color(t.border)
        .child(scopePicker(this, t))
        .child(keyboardControl(iconButton(t, "refresh", "refresh", "Refresh (r)", cx => this.refresh(cx, false, true),
          {disabled, spinning:this.loading, size:26}), cx => this.refresh(cx, false, true), disabled))
        .child(keyboardControl(iconButton(t, "settings", "settings", "Settings", () => this.formOverlay("settings"), {disabled, size:26}),
          () => this.formOverlay("settings"), disabled))
        .child(keyboardControl(h_flex().id("new"), () => this.formOverlay("new"), this.busy)
          .h(28).ml(4).pl(8).pr(10).gap(5).flex_none().items_center().rounded(8).cursor_pointer().opacity(this.busy ? 0.4 : 1)
          .bg(t.solid).text_size(12).font_medium().text_color(t.solid_foreground).tooltip("New task (n)").accessibility_label("New task")
          .hover(el => el.opacity(this.busy ? 0.4 : 0.88))
          .on_click((_event, cx) => {cx.stop_propagation(); if (!this.busy) this.formOverlay("new");})
          .child(icon("plus", 12).text_color(t.solid_foreground)).child("New task")));
  }
}
