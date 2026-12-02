import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { state, theme } from "./support/runtime.mjs";

registerHooks({resolve(specifier, context, next) {
  return ["gpui-kit", "gpui-base", "herdr", "fs/promises"].includes(specifier)
    ? {url:new URL("./support/runtime.mjs", import.meta.url).href, shortCircuit:true}
    : next(specifier, context);
}});
const {default:Berbr} = await import("../main.js");
const {pill, button} = await import("../ui.js");
const {combineProjects} = await import("../scope.js");
const snapshot = JSON.parse(await readFile(new URL("../fixtures/sample-snapshot.json", import.meta.url)));
const storage = new Map();
globalThis.localStorage = {getItem:key => storage.get(key) ?? null, setItem:(key, value) => storage.set(key, value)};

function setup({data = snapshot, props = {}, saved = null, collapsed = null, artifactCollapsed = null, views = {}, scope = null, liveSpaces = [], focus = null, keepJobs = false} = {}) {
  storage.clear();
  if (scope !== null) storage.set("berbr.projects", JSON.stringify(scope));
  for (const [project, view] of Object.entries(views)) storage.set(`berbr.view.${project}`, view);
  if (saved) storage.set("berbr.expanded", JSON.stringify(saved));
  if (collapsed) storage.set("berbr.collapsed", JSON.stringify(collapsed));
  if (artifactCollapsed) storage.set("berbr.artifacts.collapsed", JSON.stringify(artifactCollapsed));
  Object.assign(state, {focused:focus, props, spaces:liveSpaces, agents:[], panes:[], shared:new Map(), calls:[], overlays:[], notices:[], execs:[], execResult:null,
    existsCalls:[], existsError:null, reads:[], readResult:null, readError:null, watches:[], watchers:[], terminals:[], hcCalls:[], hcResult:null, hcError:null, hcHandler:null, execHandler:null, runHandler:null, files:null, writes:[], writeError:null, writeResult:null});
  const jobs = [], timers = [];
  const handle = {focused:true, focus() {this.focused = true;}, is_focused() {return this.focused;}};
  const cx = {notify() {}, stop_propagation() {}, focus_handle:() => handle,
    timer:{every:(ms, fn) => timers.push({ms, fn})}, sleep:async ms => state.calls.push(["sleep", ms]), spawn:fn => jobs.push(fn)};
  const view = new Berbr();
  view.init({}, cx);
  if (!keepJobs && props.form !== "note") jobs.length = 0; // Skip the initial snapshot and infinite command listener.
  view.loading = false;
  if (!keepJobs && ["done", "remove-merged"].includes(props.form)) view.planLoading = false;
  view.data = data;
  view.selected = data?.rows?.find(row => row.kind === "task")?.id ?? null;
  return {view, cx, jobs, timers, key:key => view.key({key}, cx)};
}
function nodes(root) {
  return root && typeof root === "object" ? [root, ...root.nodes.flatMap(nodes)] : [];
}
const byId = (root, id) => nodes(root).find(node => node.attributes.id?.[0] === id);
const text = root => root && typeof root === "object" ? root.nodes.map(text).join(" ") : String(root ?? "");
const click = (node, cx) => node.attributes.on_click[0]({}, cx);
function openFilters(view, cx, section = null) {
  if (!view.filtersOpen) click(byId(view.render(cx), "filters"), cx);
  if (section && view.filtersSection !== section) click(byId(view.render(cx), `filter-${section}`), cx);
}
function selectView(view, cx, value) {
  openFilters(view, cx, "view");
  click(byId(view.render(cx), `view-${value}`), cx);
  view.filtersOpen = false;
}

const mrSnapshot = () => ({project:"demo", projects:[{name:"demo"}, {name:"other"}], rows:[
  {kind:"task", id:"task", task:"task-id", title:"Searchable owner", children:[
    {kind:"tree", id:"tree", children:[{kind:"mr", id:"mr-one", label:"!1 First MR", branch:"feature-one",
      state:"opened", url:"https://gitlab.example/group/repo/-/merge_requests/1", ci:"failed", approvals:2, unresolved:1}]}]},
  {kind:"header", children:[{kind:"mr", id:"mr-two", label:"!2 Loose MR", state:"opened",
    url:"https://gitlab.example/group/repo/-/merge_requests/2"},
    {kind:"mr", id:"mr-old", label:"!3 Old MR", state:"merged", url:"https://gitlab.example/group/repo/-/merge_requests/3"}]}]});

const scopedSnapshot = name => ({project:name, store:name === "demo" ? "vault" : "berbr",
  projects:[{name:"demo", cwd:"/projects/demo"}, {name:"other", cwd:"/projects/other"}],
  rows:[{kind:"task", id:"task:same", task:"same", title:`${name} task`, note:`/${name}/note.md`, children:[
    {kind:"tree", id:"tree:same", tree:"same", task:"same", cwd:`/${name}/checkout`, children:[]}]}],
  merge_requests:[{kind:"mr", id:"mr:1", label:`!1 ${name} MR`, state:"opened",
    url:`https://gitlab.example/${name}/-/merge_requests/1`, tasks:[{id:"task:same", task:"same", title:`${name} task`}]}]});

test("search toolbar opens a native filter menu with View, multi-select Projects and completed switch", async () => {
  const {view, cx, jobs, key} = setup({data:scopedSnapshot("demo"), props:{project:"demo"}});
  assert.equal(byId(view.render(cx), "berbr-filters"), undefined);
  assert.ok(byId(view.render(cx), "berbr-search-toolbar"));
  assert.equal(byId(view.render(cx), "board-filters"), undefined);
  openFilters(view, cx, "view");
  let root = view.render(cx);
  assert.match(text(byId(root, "board-filters")), /View options.*Show.*Projects.*Show completed/);
  click(byId(root, "view-mrs"), cx);
  assert.equal(view.view, "mrs"); assert.equal(view.filtersOpen, true);
  openFilters(view, cx, "projects");
  view.cli = async (_args, project) => JSON.stringify(scopedSnapshot(project));
  click(byId(view.render(cx), "filter-project-other"), cx);
  assert.deepEqual(view.scopeProjects, ["demo", "other"]);
  view.didOnline = true; await jobs.shift()(cx);
  assert.equal(view.liveState().mrs.length, 2);
  key("escape"); assert.equal(view.filtersOpen, false);
  assert.equal(byId(view.render(cx), "board-filters"), undefined);
  assert.equal(storage.get("berbr.projects"), '["demo","other"]');
});

test("filter clicks replace the rendered project task list and then switch it to MR rows", async () => {
  const {view,cx,jobs}=setup({data:scopedSnapshot("demo"),props:{project:"demo"}});
  view.cli=async(_args,project)=>JSON.stringify(scopedSnapshot(project));
  openFilters(view,cx,"projects");
  click(byId(view.render(cx),"filter-project-other"),cx);
  click(byId(view.render(cx),"filter-project-demo"),cx);
  view.didOnline=true;
  while(jobs.length) await jobs.shift()(cx);
  let root=view.render(cx);
  assert.deepEqual(view.scopeProjects,["other"]);
  assert.match(text(byId(root,"berbr-tasks")),/other task/);
  assert.doesNotMatch(text(byId(root,"berbr-tasks")),/demo task/);
  selectView(view,cx,"mrs");root=view.render(cx);
  assert.equal(byId(root,"berbr-tasks"),undefined);
  assert.match(text(byId(root,"berbr-mrs")),/other MR/);
  assert.doesNotMatch(text(byId(root,"berbr-mrs")),/demo MR/);
});

test("multi-project task actions, menus and notes retain source-project context for identical task IDs", async () => {
  const {view, cx, jobs} = setup({data:scopedSnapshot("demo"), props:{project:"demo"}});
  const calls=[];
  view.cli = async (args, project) => {calls.push({args,project});return args[0] === "app-snapshot" ? JSON.stringify(scopedSnapshot(project)) : "Done";};
  view.setProjectFilter(["demo", "other"], cx); view.didOnline = true;
  await jobs.shift()(cx);
  assert.equal(view.data.rows.length, 2);
  const other = view.data.rows.find(row => row.project === "other");
  assert.notEqual(other.id, view.data.rows[0].id);
  view.open(other, cx); await jobs.shift()(cx);
  assert.deepEqual(calls.find(call => call.args[0] === "select"), {args:["select", "same", "--tree", "same"], project:"other"});
  view.loading=false;
  view.formOverlay("done", {row:other, task:other.task});
  assert.equal(state.overlays.at(-1).props.project, "other");
  view.formOverlay("ticket", {project:other.project, task:other.task});
  assert.equal(state.overlays.at(-1).props.project, "other");
  view.openNote(other); assert.equal(state.overlays.at(-1).props.vault, false);
  view.formOverlay("new"); assert.equal(state.overlays.at(-1).props.project, "demo");
});

test("project filter changes drop stale responses, permit empty scope and preserve cached data on failure", async () => {
  const {view, cx, jobs} = setup({data:scopedSnapshot("demo"), props:{project:"demo"}});
  let resolveOther;
  view.cli = async (_args, project) => project === "other" ? new Promise(resolve => {resolveOther=resolve;}) : JSON.stringify(scopedSnapshot(project));
  view.setProjectFilter(["other"], cx); view.didOnline = true;
  const old=jobs.shift()(cx);
  view.setProjectFilter(["demo"], cx); view.didOnline = true;
  await jobs.shift()(cx);
  resolveOther(JSON.stringify(scopedSnapshot("other"))); await old;
  assert.deepEqual(view.data.scope_projects, ["demo"]);
  view.snapshots.set("other", scopedSnapshot("other"));
  view.cli = async (_args, project) => {if (project === "other") throw new Error("Offline");return JSON.stringify(scopedSnapshot(project));};
  view.setProjectFilter(["demo", "other"], cx); view.didOnline=true;
  await jobs.shift()(cx);
  assert.equal(view.data.rows.length, 2);
  assert.match(view.data.warnings.join(" "), /other: Offline/);
  view.setProjectFilter([], cx);
  assert.equal(view.data.rows.length, 0); assert.equal(view.loading, false);
  assert.match(text(view.render(cx)), /Select projects in Filters/);
  openFilters(view, cx, "projects");
  assert.ok(byId(view.render(cx), "filter-project-demo"));
});

test("project scope restores from storage and explicit CLI projects use their own cwd and argv", async () => {
  const {view} = setup({data:scopedSnapshot("demo"), props:{project:"demo"}, scope:["other"]});
  assert.deepEqual(view.scopeProjects, ["other"]);
  state.execResult={code:0,stdout:"{}",stderr:""};
  await view.cli(["app-snapshot", "--cached"], "other");
  const call=state.execs.at(-1);
  assert.equal(call[2].cwd, "/projects/other");
  assert.deepEqual(call[1].slice(-4), ["--project", "other", "app-snapshot", "--cached"]);
});

test("single-project filters restore and save that project's view rather than the board's original project", () => {
  const {view,cx}=setup({data:scopedSnapshot("demo"),props:{project:"demo"},views:{demo:"tasks",other:"mrs"}});
  view.setProjectFilter(["other"],cx);
  assert.equal(view.view,"mrs");
  view.switchView("tasks",cx);
  assert.equal(storage.get("berbr.view.other"),"tasks");
  assert.equal(storage.get("berbr.view.demo"),"tasks");
  view.switchView("mrs",cx);
  assert.equal(storage.get("berbr.view.other"),"mrs");
  assert.equal(storage.get("berbr.view.demo"),"tasks");
});

test("reopening with a saved scope excluding the current project bootstraps choices then loads the selected cache", async () => {
  const {view,cx,jobs}=setup({data:null,props:{project:"demo"},scope:["other"],views:{other:"mrs"},keepJobs:true});
  const calls=[];
  view.cli=async(args,project)=>{calls.push([project,args.includes("--cached")]);return JSON.stringify(scopedSnapshot(project));};
  await jobs.shift()(cx);
  view.didOnline=true;
  await jobs.pop()(cx);
  assert.deepEqual(view.data.scope_projects,["other"]);
  assert.equal(view.view,"mrs");
  assert.deepEqual(calls,[["demo",true],["other",true]]);
});

test("a previous online request cannot replace newer data after deselecting and reselecting a project", async () => {
  const {view,cx,jobs}=setup({data:scopedSnapshot("demo"),props:{project:"demo"}});
  let oldResolve,online=0;
  const revision=number=>({...scopedSnapshot("demo"),rows:[{kind:"task",task:"same",id:"same",title:`Revision ${number}`}]});
  view.cli=async args=>args.includes("--cached")?JSON.stringify(revision(2)):++online===1
    ?new Promise(resolve=>{oldResolve=resolve;}):JSON.stringify(revision(3));
  view.setProjectFilter(["demo"],cx);await jobs.shift()(cx);
  const old=jobs.shift()(cx);
  view.setProjectFilter([],cx);view.setProjectFilter(["demo"],cx);
  await jobs.shift()(cx);assert.equal(view.data.rows[0].title,"Revision 2");
  await jobs.shift()(cx);assert.equal(view.data.rows[0].title,"Revision 3");
  oldResolve(JSON.stringify(revision(1)));await old;
  assert.equal(view.data.rows[0].title,"Revision 3");
});

test("clicking Filters again closes it despite outside-dismiss capture; ordinary outside click and Escape dismiss it", () => {
  const {view,cx,key}=setup({data:scopedSnapshot("demo"),props:{project:"demo"}});
  openFilters(view,cx);
  let root=view.render(cx),trigger=byId(root,"filters"),menu=byId(root,"board-filters");
  trigger.attributes.on_hover[0](true,cx);
  menu.attributes.on_mouse_down_out[0]({},cx);
  assert.equal(view.filtersOpen,true);
  click(trigger,cx);assert.equal(view.filtersOpen,false);
  openFilters(view,cx);root=view.render(cx);
  byId(root,"filters").attributes.on_hover[0](false,cx);
  byId(root,"board-filters").attributes.on_mouse_down_out[0]({},cx);
  assert.equal(view.filtersOpen,false);
  openFilters(view,cx);key("escape");assert.equal(view.filtersOpen,false);
});

test("ambiguous cross-project spaces block Start work, task closing and backend close-plan replacement", () => {
  const data=combineProjects(["demo","other"].map(project=>({...scopedSnapshot(project),rows:[{
    kind:"task",id:"same",task:"same",title:"Shared",space:"one-space",note:`/${project}/note.md`,children:[]}]})));
  const {view,cx,jobs}=setup({data,props:{project:"demo"},liveSpaces:[{id:"one-space",name:"Shared"}]});
  view.scopeProjects=["demo","other"];
  const other=data.rows[1];
  const actions=view.detailItems(other).map(item=>item.label);
  assert.ok(!actions.includes("Start work"));assert.ok(!actions.includes("Close task"));
  view.open(other,cx);view.perform(cx,["done","same"],{project:"other"});
  assert.equal(jobs.length,0);assert.match(view.error,/shared by tasks/);
  const dialog=setup({props:{form:"done",project:"other",task:"same",row:other}});
  assert.equal(dialog.jobs.length,0);
  assert.ok(dialog.view.closePlan.blockers.some(text=>text.includes("shared by tasks")));
  dialog.view.perform(dialog.cx,["done","same"]);
  assert.equal(dialog.jobs.length,0);assert.match(dialog.view.error,/shared by tasks/);
});

test("conflicting tasks remain blocked after A+B to B, ordinary project switch, refresh and restart", async () => {
  const source=project=>({...scopedSnapshot(project),rows:[{kind:"task", id:"task:same", task:"same", title:"Shared",
    space:"shared", note:`/${project}/note.md`, children:[]}]});
  const {view,cx,jobs}=setup({data:source("demo"),props:{project:"demo"}});
  view.snapshots.set("other",source("other"));
  view.setProjectFilter(["demo","other"],cx); jobs.length=0; view.loading=false;
  assert.ok(view.data.rows.every(row=>row.scope_space_ambiguous));
  view.setProjectFilter(["other"],cx); jobs.length=0; view.loading=false;
  assert.equal(view.data.rows[0].scope_space_ambiguous,true);
  const remembered=storage.get("berbr.spaceBindings");
  view.switchProject("other",cx);
  assert.equal(view.scopeProjects,null);
  assert.equal(view.data.rows[0].id,"task:same");
  assert.equal(view.data.rows[0].scope_space_ambiguous,true);
  view.cli=async()=>JSON.stringify(source("other")); view.didOnline=true;
  await jobs.shift()(cx);
  assert.equal(view.data.rows[0].scope_space_ambiguous,true);
  view.perform(cx,["done","same"]);
  assert.equal(jobs.length,0);
  assert.match(view.error,/shared by tasks/);
  const restarted=setup({data:null,props:{project:"other"}});
  storage.set("berbr.spaceBindings",remembered);
  restarted.view.init({},restarted.cx);
  restarted.jobs.length=0; restarted.view.loading=false; restarted.view.didOnline=true;
  restarted.view.cli=async()=>JSON.stringify(source("other"));
  restarted.view.refresh(restarted.cx,true);
  await restarted.jobs.shift()(restarted.cx);
  assert.equal(restarted.view.data.rows[0].scope_space_ambiguous,true);
});

test("Tasks / MR switches between the task tree and a searchable flat MR list, retaining each query and task expansion", () => {
  const {view, cx} = setup({data:mrSnapshot(), props:{project:"demo"}});
  view.showDetails(view.data.rows[0], cx);
  view.inputs.search.set_value("Searchable"); view.inputs.search.emit("change", cx);
  view.selected = "task";
  selectView(view, cx, "mrs");
  let root = view.render(cx);
  assert.ok(byId(root, "berbr-mrs")); assert.equal(byId(root, "berbr-tasks"), undefined);
  assert.equal(view.rows().length, 2);
  assert.match(text(root), /group\/repo/); assert.match(text(root), /2 approvals/);
  assert.match(text(root), /1 thread/); assert.match(text(root), /CI failed/);
  assert.doesNotMatch(text(byId(root, "berbr-mrs")), /Old MR/);
  assert.equal(storage.get("berbr.view.demo"), "mrs");
  for (const query of ["feature-one", "Searchable", "task-id", "First MR"]) {
    view.inputs.mrSearch.set_value(query); view.inputs.mrSearch.emit("change", cx);
    assert.equal(view.rows().length, 1, query);
  }
  const selected = view.selected = view.rows()[0].id;
  selectView(view, cx, "tasks");
  assert.equal(view.filter, "Searchable"); assert.equal(view.selected, "task"); assert.equal(view.expanded, "task");
  selectView(view, cx, "mrs");
  assert.equal(view.filter, "First MR"); assert.equal(view.selected, selected);
  click(byId(view.render(cx), "clear-search"), cx);
  assert.equal(view.inputs.mrSearch.value(), ""); assert.equal(view.rows().length, 2);
  view.inputs.mrSearch.set_value("no such MR"); view.inputs.mrSearch.emit("change", cx);
  assert.match(text(view.render(cx)), /Nothing matches/);
});

test("MR mouse and keyboard open the URL, context menu stays available and completed filtering is independent of tasks", async () => {
  const {view, cx, jobs, key} = setup({data:mrSnapshot(), props:{project:"demo"}, views:{demo:"mrs"}});
  let root = view.render(cx);
  const first = view.rows()[0];
  const opened = [];
  view.openUrl = (url, _cx, action) => opened.push({url, action});
  click(byId(root, first.id), cx); key("enter");
  assert.deepEqual(opened, [{url:first.url, action:first.id}, {url:first.url, action:first.id}]);
  assert.equal(view.expanded, null);
  byId(root, first.id).handlers["on_mouse_down:right"]({}, cx);
  assert.equal(state.overlays.at(-1).props.row.url, first.url);
  key("right"); assert.equal(view.expanded, null);
  key("d"); assert.equal(view.rows().length, 3); assert.equal(view.all, false);
  openFilters(view, cx);
  root = view.render(cx); assert.match(text(byId(root, "toggle-done")), /Show completed 1/);
  byId(root, "filter-completed").attributes.on_change[0](false, cx); assert.equal(view.rows().length, 2);
  assert.equal(jobs.length, 0);
});

test("MR view preference survives reopening per project and MR focus is not replaced by terminal task following", () => {
  const data = mrSnapshot();
  const {view, cx} = setup({data, props:{project:"demo"}, views:{demo:"mrs", other:"tasks"},
    liveSpaces:[{id:"task-space", name:"Searchable owner"}]});
  assert.equal(view.view, "mrs");
  view.render(cx); const selection = view.selected;
  view.handle.focused = false;
  state.focused = {space:"task-space", terminal:"another"}; view.syncFocus(cx);
  assert.equal(view.selected, selection);
  view.snapshots.set("demo", data);
  view.snapshots.set("other", {...data, project:"other"});
  view.switchProject("other", cx); assert.equal(view.view, "tasks");
  view.loading = false; view.switchProject("demo", cx); assert.equal(view.view, "mrs");
  assert.equal(view.filter, ""); assert.equal(view.rows().length, 2);
});

test("jumping from MR view reveals a task, and empty MR projects remain usable", () => {
  const {view, cx} = setup({data:mrSnapshot(), props:{project:"demo"}, views:{demo:"mrs"}});
  state.shared.set("berbr.jumpTarget", {project:"demo", task:"task", row:"mr-one", kind:"mr"});
  view.receiveJump(cx);
  assert.equal(view.view, "tasks"); assert.equal(view.expanded, "task");
  view.data = {rows:[]}; view.switchView("mrs", cx);
  assert.match(text(view.render(cx)), /No open MRs/);
  assert.ok(byId(view.render(cx), "filters"));
});

test("opening MR links uses the browser command once, keeps errors visible and allows retry", async () => {
  const {view, cx, jobs, key} = setup({data:mrSnapshot(), props:{project:"demo"}, views:{demo:"mrs"}});
  view.render(cx);
  const row = view.rows()[0];
  state.execResult = {code:1, stdout:"", stderr:"Browser unavailable"};
  click(byId(view.render(cx), row.id), cx); key("enter");
  assert.equal(jobs.length, 1);
  await jobs.shift()(cx);
  assert.deepEqual(state.execs[0], ["open", [row.url]]);
  assert.equal(view.busy, false);
  assert.match(text(view.render(cx)), /Browser unavailable/);
  state.execResult = {code:0, stdout:"", stderr:""};
  key("enter"); await jobs.shift()(cx);
  assert.equal(view.error, null); assert.equal(view.view, "mrs");
});

test("MR view works without storage and the search shortcut targets only the active view", () => {
  const {view, cx, key} = setup({data:mrSnapshot(), props:{project:"demo"}});
  const savedStorage = globalThis.localStorage;
  globalThis.localStorage = {getItem() {throw new Error("Unavailable");}, setItem() {throw new Error("Unavailable");}};
  try {
    assert.equal(view.savedView("demo"), "tasks");
    view.switchView("mrs", cx);
    let focuses = 0; view.inputs.mrSearch.focus = () => focuses++;
    key("/"); assert.equal(focuses, 1);
    view.inputs.mrSearch.set_value("feature-one"); view.inputs.mrSearch.emit("change", cx);
    view.searchFocused = true; key("escape");
    assert.equal(view.filter, ""); assert.equal(view.inputs.mrSearch.value(), "");
  } finally { globalThis.localStorage = savedStorage; }
});

const artifactTask = (root = "/artifacts/demo-1") => ({id:"task:demo-1", kind:"task", task:"demo-1", title:"Demo", artifacts:root, children:[]});
const artifactEntry = (name, kind = "file", extra = {}) => ({name, kind, relative:name, path:`/artifacts/demo-1/${name}`, executable:false, ...extra});

test("large errors and warnings stay compact and reveal bounded, selectable details on demand", () => {
  const {view, cx} = setup();
  view.error = "Command failed\n" + "<error> & diagnostic\n".repeat(100);
  view.data = {...snapshot, warnings:["GitLab is offline\n" + "retry details\n".repeat(80), "Cached data"]};
  let root = view.render(cx);
  assert.ok(byId(root, "berbr-tasks"));
  assert.match(text(byId(root, "banner-dismiss-error")), /Command failed/);
  assert.doesNotMatch(text(byId(root, "banner-dismiss-error")), /diagnostic/);
  assert.match(text(byId(root, "banner-warnings")), /2 warnings · GitLab is offline/);
  assert.equal(byId(root, "warnings/details"), undefined);
  click(byId(root, "dismiss-error/toggle"), cx);
  root = view.render(cx);
  const details = byId(root, "dismiss-error/details");
  assert.equal(details.attributes.h[0], 120);
  assert.ok(details.attributes.flex_none);
  assert.ok(details.attributes.overflow_y_scrollbar);
  assert.ok(nodes(details).some(node => node.attributes.selectable));
  assert.match(text(details), /&lt;error&gt; &amp; diagnostic/);
  assert.match(text(details), /Command failed<\/p><p>&lt;error&gt;/);
  click(byId(root, "dismiss-error/toggle"), cx);
  assert.equal(byId(view.render(cx), "dismiss-error/details"), undefined);
  // Keyboard activation and new messages must not inherit an open wall of text.
  byId(view.render(cx), "warnings/toggle").attributes.on_key_down[0]({key:"enter"}, cx);
  assert.ok(byId(view.render(cx), "warnings/details"));
  view.data = {...view.data, warnings:["New warning"]};
  assert.equal(byId(view.render(cx), "warnings/details"), undefined);
  view.error = "x".repeat(5000);
  assert.ok(text(byId(view.render(cx), "banner-dismiss-error")).length < 250);
  click(byId(view.render(cx), "dismiss-error"), cx);
  assert.equal(view.error, null);
  assert.equal(byId(view.render(cx), "banner-dismiss-error"), undefined);
});

test("Artifacts collapse independently, survive task switches and reloads, and stop hidden polling", async () => {
  const task = artifactTask();
  const {view, cx, jobs, timers, key} = setup({data:{rows:[task]}});
  view.cli = async args => JSON.stringify({project:view.project, task:task.task, path:task.artifacts,
    entries:args.includes("--directory") ? [artifactEntry("data/child.txt")] : [artifactEntry("data", "directory")]});
  view.showDetails(task, cx); await jobs.shift()(cx);
  click(byId(view.render(cx), `${task.id}/artifact/data`), cx); await jobs.shift()(cx);
  const header = `${task.id}/artifacts/header`;
  view.selected = header; key("enter");
  assert.equal(view.selected, header);
  assert.ok(byId(view.render(cx), header));
  assert.equal(byId(view.render(cx), `${task.id}/artifact/data`), undefined);
  assert.deepEqual(JSON.parse(storage.get("berbr.artifacts.collapsed")), [task.artifacts]);
  const poll = timers.find(timer => timer.ms === 5000).fn;
  poll(cx); assert.equal(jobs.length, 0);
  view.setExpanded(null, cx); view.showDetails(task, cx);
  assert.equal(jobs.length, 0);
  click(byId(view.render(cx), header), cx); await jobs.shift()(cx);
  assert.match(text(view.render(cx)), /data\/child.txt/);
  view.switchView("mrs", cx); poll(cx); assert.equal(jobs.length, 0);
  view.switchView("tasks", cx);
  const section = view.sections().find(section => section.rows.some(row => row.id === task.id));
  view.toggleSection(section.id, cx, false); poll(cx); assert.equal(jobs.length, 0);
  view.toggleSection(section.id, cx, true);
  view.inputs.search.set_value("no match"); view.inputs.search.emit("change", cx);
  poll(cx); assert.equal(jobs.length, 0);
  const restored = setup({data:{rows:[task]}, artifactCollapsed:[task.artifacts], saved:task.id});
  restored.view.showDetails(task, restored.cx);
  assert.equal(restored.jobs.length, 0);
  assert.ok(byId(restored.view.render(restored.cx), header));
  assert.equal(byId(restored.view.render(restored.cx), `${task.id}/artifact/data`), undefined);
});

test("empty artifact roots keep their folder and refresh controls available", async () => {
  const task = artifactTask();
  const {view, cx, jobs} = setup({data:{rows:[task]}});
  view.cli = async () => JSON.stringify({project:view.project, task:task.task, path:task.artifacts, entries:[]});
  view.showDetails(task, cx); await jobs.shift()(cx);
  const root = view.render(cx), header = `${task.id}/artifacts/header`;
  assert.match(text(byId(root, `${task.id}/artifact-tools/tools`)), /Empty folder/);
  assert.equal(byId(root, `${task.id}/artifact-status/status/`), undefined);
  assert.ok(byId(root, `${task.id}/artifact-tools/tools/refresh`));
  click(byId(root, `${task.id}/artifact-tools/tools/folder`), cx); await jobs.shift()(cx);
  assert.deepEqual(state.execs.at(-1), ["open", [task.artifacts]]);
  click(byId(view.render(cx), header), cx);
  assert.doesNotMatch(text(view.render(cx)), /Empty folder/);
});

test("collapsed artifacts open their folder from the task menu, with pinned context and preparation errors", async () => {
  const task = {...artifactTask(), project:"other"};
  const {view, cx, jobs} = setup({data:{rows:[task], projects:[{name:"other", cwd:"/other/repo"}]},
    props:{form:"menu", row:task, overlay:"menu", project:"other", cwd:"/other/repo"},
    artifactCollapsed:[task.artifacts], saved:task.id});
  view.data = null; // Real menu overlays do not load a snapshot.
  const calls = [];
  view.cli = async (...args) => {calls.push(args);return task.artifacts;};
  view.chooseMenu(cx, "artifact-folder");
  assert.equal(view.busy, true);
  await jobs.shift()(cx);
  assert.deepEqual(calls[0][0], ["artifacts", task.task]);
  assert.equal(calls[0][1].project, "other");
  assert.equal(calls[0][1].context.cwd, "/other/repo");
  assert.equal(calls[0][1].context.fallback, undefined);
  assert.deepEqual(state.execs.at(-1), ["open", [task.artifacts]]);
  assert.equal(view.artifactLists.size, 0);
  assert.ok(view.artifactCollapsed.has(task.artifacts));
  assert.equal(view.busy, false);
  state.execs = [];
  view.cli = async () => {throw new Error("Artifact folder is unavailable");};
  view.chooseMenu(cx, "artifact-folder"); await jobs.shift()(cx);
  assert.equal(view.error, "Artifact folder is unavailable");
  assert.equal(view.busy, false);
  assert.deepEqual(state.execs, []);
});

test("Artifacts lists arbitrary files and lazily expands folders with keyboard file opening", async () => {
  const task = artifactTask();
  const {view, cx, jobs, key} = setup({data:{rows:[task]}});
  const calls = [];
  view.cli = async args => {
    calls.push(args);
    return JSON.stringify({project:view.project, task:task.task, path:task.artifacts, entries:args.includes("--directory")
      ? [artifactEntry("data/данные.csv", "file", {name:"данные.csv"})]
      : [artifactEntry("data", "directory"), artifactEntry("plan.md"), artifactEntry("page.html"), artifactEntry("unknown.xyz"), artifactEntry(".hidden")]});
  };
  view.render(cx);
  assert.equal(jobs.length, 0);
  view.showDetails(task, cx);
  assert.match(text(view.render(cx)), /Loading artifacts/);
  await jobs.shift()(cx);
  assert.deepEqual(calls, [["artifacts", "demo-1", "--list"]]);
  const rendered = view.render(cx);
  assert.match(text(rendered), /Artifacts.*data.*plan.md.*page.html.*unknown.xyz.*\.hidden/);
  click(byId(rendered, `${task.id}/artifact/data`), cx);
  await jobs.shift()(cx);
  assert.deepEqual(calls[1], ["artifacts", "demo-1", "--list", "--directory", "data"]);
  assert.match(text(view.render(cx)), /данные.csv/);
  view.selected = `${task.id}/artifact/data/данные.csv`;
  key("enter");
  await jobs.shift()(cx);
  assert.deepEqual(state.execs, [["open", ["/artifacts/demo-1/data/данные.csv"]]]);
  click(byId(view.render(cx), `${task.id}/artifact/data`), cx);
  assert.doesNotMatch(text(view.render(cx)), /данные.csv/);
});

test("artifact opening previews Markdown, opens ordinary files, edits scripts and reveals links", async () => {
  const task = artifactTask();
  const entries = [artifactEntry("PLAN.MD"), artifactEntry("page.html"), artifactEntry("arbitrary.xyz"),
    artifactEntry("script.command"), artifactEntry("script-without-extension", "file", {executable:true}), artifactEntry("shortcut", "symlink")];
  const {view, cx, jobs} = setup({data:{rows:[task]}});
  view.cli = async () => JSON.stringify({project:view.project, task:task.task, path:task.artifacts, entries});
  view.showDetails(task, cx); await jobs.shift()(cx);
  for (const entry of entries) {
    click(byId(view.render(cx), `${task.id}/artifact/${entry.relative}`), cx);
    if (jobs.length) await jobs.shift()(cx);
  }
  assert.equal(state.overlays.length, 1);
  assert.equal(state.overlays[0].props.path, entries[0].path);
  assert.equal(state.overlays[0].props.form, "note");
  assert.equal(state.overlays[0].props.vault, false);
  assert.deepEqual(state.execs, [
    ["open", [entries[1].path]], ["open", [entries[2].path]],
    ["open", ["-t", entries[3].path]], ["open", ["-t", entries[4].path]],
    ["open", ["-R", entries[5].path]],
  ]);
  click(byId(view.render(cx), `${task.id}/artifact-tools/tools/folder`), cx);
  await jobs.shift()(cx);
  assert.deepEqual(state.execs.at(-1), ["open", [task.artifacts]]);
});

test("artifact polling refreshes only visible folders and preserves files across a temporary error", async () => {
  const task = artifactTask();
  const {view, cx, jobs, timers} = setup({data:{rows:[task]}});
  let fail = false, entries = [artifactEntry("data", "directory")];
  const calls = [];
  view.cli = async args => {
    calls.push(args);
    if (fail) throw new Error("Cannot read folder");
    return JSON.stringify({project:view.project, task:task.task, path:task.artifacts, entries:args.includes("--directory") ? [] : entries});
  };
  const poll = timers.find(timer => timer.ms === 5000).fn;
  view.showDetails(task, cx); await jobs.shift()(cx);
  click(byId(view.render(cx), `${task.id}/artifact/data`), cx); await jobs.shift()(cx);
  assert.match(text(view.render(cx)), /Empty folder/);
  calls.length = 0;
  poll(cx); poll(cx);
  assert.equal(jobs.length, 2); // root + open folder; no overlapping reads
  while (jobs.length) await jobs.shift()(cx);
  assert.equal(calls.length, 2);
  click(byId(view.render(cx), `${task.id}/artifact/data`), cx);
  entries = [...entries, artifactEntry("new.csv")];
  poll(cx); await jobs.shift()(cx);
  assert.match(text(view.render(cx)), /new.csv/);
  fail = true; poll(cx); await jobs.shift()(cx);
  assert.match(text(view.render(cx)), /Cannot read folder.*new.csv/);
  fail = false; poll(cx); await jobs.shift()(cx);
  assert.doesNotMatch(text(view.render(cx)), /Cannot read folder/);
  view.setExpanded(null, cx); poll(cx);
  assert.equal(jobs.length, 0);
});

test("pending artifact reads stay with their project when task IDs are shared", async () => {
  const first = artifactTask("/first/demo-1"), second = artifactTask("/second/demo-1");
  const {view, cx, jobs} = setup({data:{rows:[first]}});
  let resolve;
  view.cli = () => new Promise(done => {resolve = done;});
  view.showDetails(first, cx);
  const pending = jobs.shift()(cx);
  view.data = {rows:[second]};
  view.cli = async () => JSON.stringify({project:view.project, task:second.task, path:second.artifacts, entries:[artifactEntry("second.txt")]});
  view.showDetails(second, cx); await jobs.shift()(cx);
  resolve(JSON.stringify({project:null, task:first.task, path:first.artifacts, entries:[artifactEntry("first.txt")]}));
  await pending;
  assert.match(text(view.render(cx)), /second.txt/);
  assert.doesNotMatch(text(view.render(cx)), /first.txt/);
});

test("aggregate artifact reads use the task's project and project cwd", async () => {
  const task={...artifactTask("/other/artifacts/same"),project:"other"};
  const {view,cx,jobs}=setup({data:{project:"demo",projects:[{name:"demo",cwd:"/demo/repo"},{name:"other",cwd:"/other/repo"}],rows:[task]},props:{project:"demo"}});
  state.focused={cwd:"/demo/repo",space:"demo-space"};
  state.execResult={code:0,stderr:"",stdout:JSON.stringify({project:"other",task:task.task,path:task.artifacts,entries:[artifactEntry("other.txt")]})};
  view.showDetails(task,cx);await jobs.shift()(cx);
  const [,args,options]=state.execs.at(-1);
  assert.equal(args[args.indexOf("--project")+1],"other");
  assert.equal(options.cwd,"/other/repo");
  assert.match(text(view.render(cx)),/other.txt/);
});

test("artifact requests pin project and cwd before deferred execution, including retries", async () => {
  const task = artifactTask("/A/demo-1");
  const data = {project:"A", projects:[{name:"A", cwd:"/A/repo"}], rows:[task]};
  const {view, cx, jobs} = setup({data});
  view.project = "A";
  state.focused = {cwd:"/A/deleted", space:"space-A"};
  view.showDetails(task, cx);
  // Switch before the queued callback even starts, rather than after cli().
  view.project = "B"; view.data = {projects:[{name:"B", cwd:"/B/repo"}], rows:[]};
  state.focused = {cwd:"/B/repo", space:"space-B"};
  state.execHandler = async () => {
    if (state.execs.length === 1) throw new Error("os error 2");
    return {code:0, stderr:"", stdout:JSON.stringify({project:"A", task:task.task, path:task.artifacts, entries:[artifactEntry("A.txt")]})};
  };
  await jobs.shift()(cx);
  assert.equal(state.execs.length, 2);
  for (const [, args] of state.execs) {
    assert.equal(args[args.indexOf("--project") + 1], "A");
    assert.ok(args.includes("HERDR_WORKSPACE_ID=space-A"));
    assert.ok(!args.includes("HERDR_WORKSPACE_ID=space-B"));
  }
  assert.deepEqual(state.execs.map(call => call[2]), [{cwd:"/A/deleted"}, {cwd:"/A/repo"}]);
  view.project = "A"; view.data = data;
  assert.match(text(view.render(cx)), /A.txt/);
  // A mismatched backend result must not replace the last successful list.
  state.execHandler = async () => ({code:0, stderr:"", stdout:JSON.stringify({project:"B", task:task.task, path:"/B/demo-1", entries:[artifactEntry("B.txt")]})});
  click(byId(view.render(cx), `${task.id}/artifact-tools/tools/refresh`), cx);
  await jobs.shift()(cx);
  assert.match(text(view.render(cx)), /another project or task/);
  assert.match(text(view.render(cx)), /A.txt/);
  assert.doesNotMatch(text(view.render(cx)), /B.txt/);
});

test("click and Enter on empty, stale, merged, closed and unowned worktrees never launch or remove", () => {
  for (const fields of [{task:"Demo"}, {task:"Demo", merged:true}, {task:"Demo", mr_state:"closed"}, {}]) {
    const tree = {kind:"tree", id:"tree", tree:"Demo", cwd:"/home/demo/worktree", ...fields,
      children:[{kind:"agent", id:"stale", terminal:"gone", state:"working"}]};
    const task = {kind:"task", id:"task", children:[tree]};
    const {view, cx, jobs, key} = setup({data:{rows:[task]}});
    view.showDetails(task, cx);
    const item = view.detailItems(task).find(item => item.type === "tree");
    click(byId(view.render(cx), item.id), cx);
    assert.equal(view.selected, item.id);
    assert.equal(byId(view.render(cx), item.id).attributes.tooltip[0], "No live agent — open a terminal or start an agent from the menu");
    key("enter");
    assert.equal(view.selected, item.id);
    view.taskClick(tree, cx);
    view.enter(tree, cx);
    assert.equal(view.selected, tree.id);
    assert.deepEqual(state.calls, []);
    assert.deepEqual(state.execs, []);
    assert.deepEqual(state.hcCalls, []);
    assert.deepEqual(state.overlays, []);
    assert.equal(jobs.length, 0);
    assert.equal(view.expanded, task.id);
  }
});

test("worktree click and Enter focus its newest working live agent, with no CLI or agent launch", () => {
  const tree = {kind:"tree", id:"tree", tree:"Demo", task:"Demo", children:[
    {kind:"agent", id:"idle", terminal:"idle-pane"},
    {kind:"agent", id:"older", terminal:"older-pane"},
    {kind:"agent", id:"newer", terminal:"newer-pane"}]};
  const task = {kind:"task", id:"task", children:[tree]};
  const {view, cx, jobs, key} = setup({data:{rows:[task]}});
  state.agents = [
    {address:"idle-agent", pane:"idle-pane", status:"idle", seq:100},
    {address:"older-agent", pane:"older-pane", status:"working", seq:2},
    {address:"newer-agent", pane:"newer-pane", status:"working", seq:3}];
  view.showDetails(task, cx);
  const item = view.detailItems(task).find(item => item.type === "tree");
  click(byId(view.render(cx), item.id), cx);
  key("enter");
  assert.deepEqual(state.calls, Array.from({length:2}, () => ["agent.focus", {terminal:"newer-agent"}]));
  state.agents = state.agents.map(agent => ({...agent, status:"idle"}));
  key("enter");
  assert.deepEqual(state.calls.at(-1), ["agent.focus", {terminal:"idle-agent"}]);
  assert.deepEqual(state.execs, []);
  assert.deepEqual(state.overlays, []);
  assert.equal(jobs.length, 0);
});

test("unlinked live agents match a worktree by pane cwd and win over shell terminals", () => {
  const tree = {kind:"tree", id:"tree", tree:"Demo", cwd:"/home/demo/worktree/", merged:true};
  const {view, cx, jobs} = setup();
  state.agents = [
    {address:"unrelated", pane:"elsewhere", status:"working", seq:100},
    {address:"agent", pane:"agent-pane", status:"idle", seq:1}];
  state.panes = [
    {terminal:"unrelated", cwd:"/home/demo/worktree-other/src"},
    {terminal:"shell", cwd:"/home/demo/worktree", tab:"shell-tab", focused:true},
    {terminal:"agent", pane:"agent-pane", cwd:"/home/demo/worktree/src", tab:"agent-tab"}];
  view.taskClick(tree, cx);
  assert.deepEqual(state.calls, [["agent.focus", {terminal:"agent"}]]);
  assert.deepEqual(state.execs, []);
  assert.deepEqual(state.overlays, []);
  assert.equal(jobs.length, 0);
});

test("worktree click focuses a live shell tab and terminal, ignoring mod panes and sibling paths", () => {
  const tree = {kind:"tree", id:"tree", tree:"Demo", cwd:"/home/demo/worktree"};
  const {view, cx, jobs} = setup();
  state.panes = [
    {terminal:null, mod:"demo", cwd:tree.cwd, tab:"mod-tab", focused:true},
    {terminal:"unrelated", cwd:tree.cwd + "-other", tab:"wrong-tab", focused:true},
    {terminal:"shell", cwd:tree.cwd + "/src", tab:"shell-tab"}];
  view.taskClick(tree, cx);
  view.enter(tree, cx);
  assert.deepEqual(state.calls, [
    ["tab.select", {id:"shell-tab"}], ["pane.focus", {terminal:"shell"}],
    ["tab.select", {id:"shell-tab"}], ["pane.focus", {terminal:"shell"}]]);
  assert.deepEqual(state.execs, []);
  assert.deepEqual(state.overlays, []);
  assert.equal(jobs.length, 0);
});

test("pills are a colored glyph and word without a container and expose accessible CI status", () => {
  for (const tone of ["blocked", "working", "done", "dim", "accent"]) {
    const rendered = pill({...theme(), [tone]:"#123abc"}, {label:"Status", tone});
    assert.equal(rendered.attributes.bg, undefined);
    assert.equal(Boolean(rendered.attributes.font_medium), tone !== "dim");
    assert.equal(rendered.attributes.text_color[0], "#123abc");
    assert.equal(rendered.attributes.h[0], 18);
    assert.ok(rendered.attributes.flex_none);
  }
  const rendered = pill(theme(), {label:"CI running", tone:"working", glyph:"spinner", spin:true,
    tooltip:"CI running — open !123 in GitLab"});
  assert.equal(rendered.attributes.text_color[0], "working");
  assert.equal(rendered.attributes.accessibility_label[0], "CI running — open !123 in GitLab");
  assert.equal(rendered.nodes[0].attributes.spin[0], 900);
  assert.ok(rendered.nodes[0].asset.path.endsWith("spinner.svg"));
  assert.ok(pill(theme(), {label:"CI passed", tone:"done", glyph:"check"}).nodes[0].asset.path.endsWith("check.svg"));
});

test("the focus timer follows spaces and terminals only outside panel focus, preserving disclosure state", () => {
  const first = {kind:"task", id:"first", task:"First", children:[{kind:"agent", terminal:"pane-a"}]};
  const second = {kind:"task", id:"second", task:"Second", children:[{kind:"agent", terminal:"pane-b"}]};
  const {view, cx, timers} = setup({data:{rows:[first, second]}, focus:{space:"a", terminal:"pane-a"},
    liveSpaces:[{id:"a", name:"First"}, {id:"b", name:"Second"}]});
  view.expanded = first.id;
  view.collapsed.add("progress");
  view.history.add(first.id);
  view.handle.focused = false;
  const saved = [...storage];
  const tick = () => timers.find(timer => timer.ms === 1000).fn(cx);
  state.focused = {space:"b", terminal:"pane-b"};
  tick();
  assert.equal(view.selected, second.id);
  view.render(cx); // A hidden row must not be replaced with a visible section header.
  assert.equal(view.selected, second.id);
  assert.equal(view.expanded, first.id);
  assert.ok(view.collapsed.has("progress"));
  assert.ok(view.history.has(first.id));
  assert.deepEqual([...storage], saved);
  assert.equal(view.handle.focused, false);
  view.handle.focused = true;
  state.focused = {space:"a", terminal:"pane-a"};
  tick();
  assert.equal(view.selected, second.id);
  view.handle.focused = false;
  view.searchFocused = true;
  state.focused = {space:"b", terminal:"pane-b"};
  tick();
  assert.equal(view.selected, second.id);
  view.searchFocused = false;
  state.focused = {space:"b", terminal:"pane-a"};
  tick();
  assert.equal(view.selected, first.id); // Terminal ownership wins within the same space.
  assert.deepEqual(state.calls, []);
  assert.deepEqual(state.execs, []);
  view.data = {rows:[second]};
  view.render(cx);
  assert.notEqual(view.selected, first.id); // A deleted task cannot remain the followed selection.
});

test("expanded agent and longest matching worktree get a focus marker separate from keyboard selection", () => {
  const parent = {kind:"tree", id:"parent", tree:"parent", cwd:"/home/demo/project"};
  const nested = {kind:"tree", id:"nested", tree:"nested", cwd:"/home/demo/project/nested", children:[
    {kind:"agent", id:"agent", terminal:"pane"}, {kind:"agent", id:"other", terminal:"other"}]};
  const task = {kind:"task", id:"task", children:[parent, nested]};
  const {view, cx, timers} = setup({data:{rows:[task]}, focus:{space:"a", terminal:"address", cwd:nested.cwd + "/src"}});
  state.agents = [{address:"address", pane:"pane", status:"idle"}];
  view.expanded = task.id;
  const marked = root => nodes(root).some(node => node.attributes.accessibility_label?.[0] === "You are here");
  const items = view.detailItems(task);
  for (const item of items.filter(item => ["tree", "agent"].includes(item.type))) {
    view.selected = item.id;
    const row = byId(view.detailRow(theme(), item), item.id);
    assert.equal(row.attributes.bg[0], "selected");
    assert.equal(marked(row), ["nested", "agent"].includes(item.row.id));
  }
  state.focused = {...state.focused, cwd:parent.cwd + "/src", terminal:"other"};
  timers.find(timer => timer.ms === 1000).fn(cx);
  for (const item of items.filter(item => ["tree", "agent"].includes(item.type)))
    assert.equal(marked(view.detailRow(theme(), item)), ["parent", "other"].includes(item.row.id));
});

test("docked CLI and overlays capture live caller env and cwd; explicit overlays retain their invocation", async () => {
  const before = {space:"a", tab:"tab-a", terminal:"pane-a", cwd:"/home/demo/a"};
  const after = {space:"b", tab:"tab-b", terminal:"pane-b", cwd:"/home/demo/b"};
  const {view} = setup({focus:before});
  state.focused = after;
  await view.cli(["select", "Demo"]);
  let [, argv, options] = state.execs.at(-1);
  for (const value of ["HERDR_WORKSPACE_ID=b", "HERDR_TAB_ID=tab-b", "HERDR_PANE_ID=pane-b"]) assert.ok(argv.includes(value));
  assert.ok(!argv.includes("HERDR_TAB_ID=tab-a"));
  assert.deepEqual(options, {cwd:after.cwd});
  view.formOverlay("new");
  assert.deepEqual(state.overlays.at(-1).props.opening, after);
  assert.equal(state.overlays.at(-1).props.cwd, after.cwd);
  const overlay = setup({props:{form:"new", opening:before, cwd:before.cwd}, focus:after});
  await overlay.view.cli(["start", "Demo"]);
  [, argv, options] = state.execs.at(-1);
  assert.ok(argv.includes("HERDR_TAB_ID=tab-a"));
  assert.ok(!argv.includes("HERDR_TAB_ID=tab-b"));
  assert.deepEqual(options, {cwd:before.cwd});
  const dock = setup({focus:before});
  state.focused = {space:"c", tab:"tab-c", terminal:null, cwd:null};
  await dock.view.cli(["app-snapshot"]);
  argv = state.execs.at(-1)[1];
  assert.ok(argv.includes("HERDR_PANE_ID")); // Cleared from the inherited environment.
  assert.ok(!argv.some(value => value.startsWith("HERDR_PANE_ID=")));
  dock.view.project = "demo";
  dock.view.data = {rows:[], projects:[{name:"demo", cwd:"/home/demo/repo"}]};
  await dock.view.cli(["app-snapshot"]);
  assert.deepEqual(state.execs.at(-1)[2], {cwd:"/home/demo/repo"});
});

test("task summary keeps one worst pill and the additional MR count while details include CI", () => {
  const task = {kind:"task", id:"task", children:[
    {kind:"mr", id:"mr", state:"opened", label:"!123 Demo", unresolved:2, ci:"running"},
    {kind:"mr", id:"second-mr", state:"opened", label:"!124 Other", ci:"success"}]};
  const {view} = setup({data:{rows:[task]}});
  const summary = view.taskRow(theme(), task);
  const pills = root => nodes(root).filter(node => node.attributes.accessibility_label?.[0]?.includes(" — open "));
  assert.deepEqual(pills(summary).map(node => node.attributes.tooltip[0]), ["2 threads — open !123 in GitLab"]);
  assert.ok(text(summary).includes("+1"));
  assert.ok(nodes(summary).some(node => node.attributes.truncate));
  assert.deepEqual(pills(view.mrState(theme(), task.children[0])).map(node => node.attributes.tooltip[0]),
    ["2 threads — open !123 in GitLab", "CI running — open !123 in GitLab"]);
});

test("worktree terminal remains visible at the right edge and keeps Review in the menu only", () => {
  const {view} = setup({data:{rows:[]}});
  const mr = {kind:"mr", label:"!123 Demo", state:"merged"};
  const row = {kind:"tree", id:"tree", tree:"Demo", task:"Demo", diff:{adds:8, dels:2}, children:[mr]};
  const item = {id:"detail-tree", type:"tree", row, mr};
  view.selected = null;
  const hidden = byId(view.detailRow(theme(), item), item.id);
  const heading = byId(hidden, `${item.id}/heading`), actions = heading.nodes.at(-1);
  assert.equal(actions.attributes.invisible, undefined);
  assert.deepEqual(actions.nodes.map(node => node.attributes.tooltip[0]), ["Open terminal in worktree"]);
  assert.equal(heading.nodes.indexOf(actions), heading.nodes.length - 1);
  assert.ok(byId(byId(hidden, `${item.id}/metadata`), `${item.id}/mr`));
  assert.equal(byId(hidden, `${item.id}/review`), undefined);
  view.hovered = item.id;
  const shown = byId(view.detailRow(theme(), item), item.id);
  assert.deepEqual(shown.nodes.map(node => node.attributes.id), hidden.nodes.map(node => node.attributes.id));
  const shownActions = byId(shown, `${item.id}/heading`).nodes.at(-1);
  assert.deepEqual(shownActions.nodes.map(node => node.attributes.size), actions.nodes.map(node => node.attributes.size));
  assert.equal(shownActions.attributes.invisible, undefined);
  const task = {kind:"task", id:"task", task:"Demo"};
  view.hovered = null;
  const chevron = view.taskRow(theme(), task).nodes.at(-1);
  assert.equal(chevron.attributes.w[0], 22);
  assert.equal(chevron.attributes.opacity[0], 0);
  assert.deepEqual(chevron.attributes.transition, ["opacity", 120]);
  view.hovered = task.id;
  assert.equal(view.taskRow(theme(), task).nodes.at(-1).attributes.w[0], 22);
});

test("working task and agent rows show the newest activity, elapsed time and extra agents", () => {
  const task = {id:"activity", kind:"task", title:"Work", children:[
    {id:"first", kind:"agent", terminal:"first-pane"},
    {id:"second", kind:"agent", terminal:"second"},
  ]};
  const {view, cx} = setup({data:{rows:[task]}});
  state.agents = [
    {address:"first", pane:"first-pane", space:"space", tab:"old", status:"working", seq:1,
      title:"Codex — Reading files", app:"codex"},
    {address:"second", space:"space", tab:"new", status:"working", seq:9,
      title:"✳ Claude Code — Fixing tests", app:"claude-code"},
  ];
  state.spaces = [{id:"space", tabs:[{id:"old", working_since:null},
    {id:"new", working_since:Date.now() - 4320000}]}];
  const line = byId(view.render(cx), "task-activity");
  assert.ok(text(line).includes("Fixing tests 1h 12m +1"));
  assert.ok(!text(line).includes("2 working"));
  assert.equal(nodes(line).find(node => text(node) === "1h 12m").attributes.text_color[0], "dim");
  view.showDetails(task, cx);
  const rendered = view.render(cx);
  const items = view.detailItems(task).filter(item => item.type === "agent");
  assert.ok(text(byId(rendered, items[0].id)).includes("Reading files"));
  assert.ok(!text(byId(rendered, items[0].id)).includes("working"));
  assert.ok(text(byId(rendered, items[1].id)).includes("Fixing tests"));
  assert.ok(text(byId(rendered, items[1].id)).includes("1h 12m"));
  state.agents[1].title = "Claude Code — Writing tests";
  state.agents[1].seq++;
  assert.ok(text(view.render(cx)).includes("Writing tests"));
});

test("task and loose agents lead with program images or tinted SVGs and put the spinner on the right", () => {
  for (const [name, path, tint] of [["Codex", "icons/codex.png", false], ["Claude", "icons/claude.svg", true]]) {
    const row = {id:"agent", kind:"agent", terminal:"pane", label:"Snapshot title"};
    const loose = {...row, id:"loose-agent"};
    const task = {id:"task", kind:"task", children:[row]};
    const {view, cx} = setup({data:{rows:[task, loose]}});
    state.agents = [{address:"address", pane:"pane", status:"working", title:`${name} — Fixing tests`,
      app:name.toLowerCase(), program:{name, icon:path, tint}}];
    view.collapsed.clear();
    view.showDetails(task, cx);
    const rendered = view.render(cx);
    const item = view.detailItems(task).find(item => item.type === "agent");
    for (const id of [item.id, "loose-loose-agent"]) {
      const line = byId(rendered, id);
      const mark = line.nodes[0];
      assert.deepEqual(mark.asset, {kind:tint ? "svg" : "image", path});
      assert.equal(mark.attributes.size[0], 14);
      assert.equal(mark.attributes.text_color?.[0], tint ? "muted" : undefined);
      assert.equal(mark.attributes.tooltip[0], name);
      assert.equal(mark.attributes.accessibility_label[0], name);
      const spinner = line.nodes[2].nodes[0];
      assert.ok(spinner.asset.path.endsWith("spinner.svg"));
      assert.equal(spinner.attributes.size[0], 11);
      assert.equal(spinner.attributes.spin[0], 900);
      assert.equal(spinner.attributes.text_color[0], "working");
      assert.ok(text(line).includes("Fixing tests"));
      assert.ok(!text(line).includes(name));
    }
  }
});

test("collapsed activity and expanded agent titles omit their parent worktree suffix", () => {
  const tree = {id:"tree", kind:"tree", tree:"demo-branch", children:[{id:"agent", kind:"agent", terminal:"pane"}]};
  const task = {id:"task", kind:"task", title:"Work", children:[tree]};
  const {view, cx} = setup({data:{rows:[task]}});
  state.agents = [{address:"address", pane:"pane", status:"working", app:"codex", seq:1,
    title:"Codex — Read feed task context | DEMO-BRANCH"}];
  assert.ok(text(byId(view.render(cx), "task-task")).includes("Read feed task context"));
  assert.ok(!text(byId(view.render(cx), "task-task")).includes("| DEMO-BRANCH"));
  view.showDetails(task, cx);
  const agent = view.detailItems(task).find(item => item.type === "agent");
  assert.ok(!text(byId(view.render(cx), agent.id)).includes("| DEMO-BRANCH"));
  state.agents[0].status = "idle";
  state.agents[0].title = "Reviewing changes · demo-branch";
  state.agents[0].seq++;
  assert.ok(text(byId(view.render(cx), agent.id)).includes("Reviewing changes"));
  assert.ok(!text(byId(view.render(cx), agent.id)).includes("· demo-branch"));
});

test("agents without a live program icon fall back to a dim terminal icon", () => {
  const row = {id:"agent", kind:"agent", terminal:"pane", label:"Stopped title",
    program:{name:"Old program", icon:"icons/stale.svg", tint:true}};
  const task = {id:"task", kind:"task", children:[row]};
  const {view, cx} = setup({data:{rows:[task, {...row, id:"loose-agent"}]}});
  view.collapsed.clear();
  view.showDetails(task, cx);
  for (const live of [null, {address:"pane", status:"idle", title:"Live title", program:{name:"Codex", icon:null}}]) {
    state.agents = live ? [live] : [];
    const rendered = view.render(cx);
    const item = view.detailItems(task).find(item => item.type === "agent");
    for (const id of [item.id, "loose-loose-agent"]) {
      const mark = byId(rendered, id).nodes[0];
      assert.deepEqual(mark.asset, {kind:"svg", path:"mods/berbr/icons/terminal.svg"});
      assert.equal(mark.attributes.text_color[0], "dim");
      assert.equal(mark.attributes.tooltip[0], live ? "Codex" : "Terminal");
      assert.equal(mark.attributes.accessibility_label[0], live ? "Codex" : "Terminal");
      assert.ok(!text(byId(rendered, id)).includes("Codex"));
    }
  }
});

test("agent rows always show a status indicator on the right without default text", () => {
  const row = {id:"agent", kind:"agent", terminal:"pane", label:"Snapshot title"};
  const task = {id:"task", kind:"task", children:[row]};
  const {view, cx} = setup({data:{rows:[task, {...row, id:"loose-agent"}]},
    liveSpaces:[{id:"space", tabs:[{id:"tab", working_since:Date.now() - 240000}]}]});
  view.collapsed.clear();
  view.showDetails(task, cx);
  for (const [status, expected, tone] of [
    ["working", "4m", "dim"], ["blocked", "Waiting for you", "blocked"],
    ["done", "finished", "done"], ["idle", "", null], ["unknown", "", null], [null, "stopped", "dim"],
  ]) {
    state.agents = status ? [{address:"pane", status, space:"space", tab:"tab", title:"Live title"}] : [];
    const rendered = view.render(cx);
    const item = view.detailItems(task).find(item => item.type === "agent");
    for (const id of [item.id, "loose-loose-agent"]) {
      const line = byId(rendered, id);
      assert.equal(line.nodes[0].asset.path, "mods/berbr/icons/terminal.svg");
      assert.equal(line.nodes.length, 3);
      const right = line.nodes[2];
      assert.equal(right.attributes.text_size[0], 11);
      assert.equal(right.attributes.text_color[0], tone ?? "dim");
      if (expected) assert.ok(text(right).includes(expected));
      // A saved conversation shows its word only; live idle agents keep a quiet ring.
      if (!status) assert.equal(right.nodes.length, 1);
      if (["idle", "unknown"].includes(status)) {
        const ring = right.nodes[0].nodes[0];
        assert.equal(ring.attributes.border[0], 1.5);
        assert.equal(ring.attributes.border_color[0], status === "idle" ? "muted" : "dim");
      }
      if (["blocked", "done"].includes(status)) assert.equal(right.nodes[0].nodes[0].nodes[0].attributes.bg[0], status);
      if (status !== "working") assert.ok(!text(right).includes("spinner.svg"));
      assert.ok(!text(line).includes("idle"));
      assert.ok(!text(line).includes("unknown"));
    }
  }
});

test("task status columns keep rings for open tasks and ideas and meaningful active marks", () => {
  const {view} = setup({data:{rows:[]}});
  for (const [status, done, stateName, expected] of [
    [null, false, "active", "ring"], [null, false, "idea", "ring"],
    ["working", false, "active", "spinner"], ["blocked", false, "active", "blocked"],
    ["done", false, "active", "done"], [null, true, "active", "check"],
  ]) {
    const task = {id:"task", kind:"task", title:"Work", done, state:stateName,
      children:[{kind:"agent", terminal:"pane"}]};
    state.agents = status ? [{address:"pane", status}] : [];
    const mark = view.taskRow(theme(), task).nodes[0].nodes[0];
    assert.equal(mark.attributes.w[0], 16);
    assert.equal(mark.attributes.h[0], 16);
    if (expected === "ring") {
      assert.equal(mark.nodes[0].attributes.border[0], 1.5);
      assert.equal(mark.nodes[0].attributes.border_color[0], stateName === "idea" ? "dim" : "muted");
    }
    else if (["blocked", "done"].includes(expected)) assert.equal(mark.nodes[0].nodes[0].attributes.bg[0], expected);
    else assert.ok(text(mark).includes(`${expected}.svg`));
  }
});

test("the existing 30 second refresh timer updates elapsed only for visible working tasks", () => {
  const task = {id:"clock", kind:"task", title:"Clock", children:[{kind:"agent", terminal:"agent"}]};
  const {view, cx, timers} = setup({data:{rows:[task]}});
  assert.deepEqual(timers.map(timer => timer.ms), [5000, 1000, 30000, 300000]);
  let refreshed = 0, notified = 0;
  view.refresh = (_cx, cached) => {assert.equal(cached, true); refreshed++;};
  cx.notify = () => notified++;
  const tick = () => timers.find(timer => timer.ms === 30000).fn(cx);
  tick();
  assert.equal(notified, 0);
  state.agents = [{address:"agent", status:"working"}];
  tick();
  assert.equal(notified, 1);
  view.filter = "hidden";
  tick();
  assert.equal(notified, 1);
  view.filter = "";
  state.agents[0].status = "idle";
  tick();
  assert.equal(notified, 1);
  assert.equal(refreshed, 4);
});

test("blocked reasons read once per address and seq, show once below the task, and show done review", async () => {
  const task = {id:"blocked", kind:"task", title:"Work", children:[{id:"agent", kind:"agent", terminal:"pane"}]};
  const {view, cx, jobs} = setup({data:{rows:[task]}});
  const agent = {address:"address", pane:"pane", status:"blocked", seq:1, title:"Agent"};
  state.agents = [agent];
  // The collapsed task leaves the reason to the agent line right below it.
  assert.ok(!text(byId(view.render(cx), "task-blocked")).includes("Waiting for you"));
  assert.ok(text(view.render(cx)).includes("Waiting for you"));
  view.syncBlocked(view.liveState().rows, cx); view.render(cx);
  assert.equal(jobs.length, 1);
  assert.deepEqual(state.hcCalls, []);
  state.hcResult = {code:0, stdout:"$ npm test\nDo you want to proceed?\n1. Yes", stderr:""};
  await jobs.shift()(cx);
  assert.deepEqual(state.hcCalls, [["get", "address"], ["read", "address"]]);
  assert.ok(!text(byId(view.render(cx), "task-blocked")).includes("Asks permission"));
  assert.ok(text(view.render(cx)).includes("Asks permission · npm test"));
  view.showDetails(task, cx);
  assert.ok(text(view.render(cx)).includes("Asks permission · npm test"));
  assert.equal(jobs.length, 0);
  agent.seq++;
  view.syncBlocked(view.liveState().rows, cx); view.render(cx);
  state.hcResult.stdout = "Old question?\nWhich branch should I use?\nEnter to send";
  await jobs.shift()(cx);
  assert.ok(text(view.render(cx)).includes("Asks: Which branch should I use?"));
  assert.equal(state.hcCalls.length, 4);
  agent.status = "done"; agent.seq++;
  view.setExpanded(null, cx);
  assert.ok(text(view.render(cx)).includes("Finished · review"));
  view.showDetails(task, cx);
  const item = view.detailItems(task).find(item => item.type === "agent");
  assert.ok(text(byId(view.render(cx), item.id)).includes("finished"));
  assert.equal(jobs.length, 0);
});

test("blocked reads skip hidden and unrelated agents, fail silently and ignore stale results", async () => {
  const task = {id:"blocked", kind:"task", title:"Work", children:[{kind:"agent", terminal:"agent"}]};
  const {view, cx, jobs} = setup({data:{rows:[task]}});
  state.agents = [{address:"agent", status:"blocked", seq:1}, {address:"other", status:"blocked", seq:2}];
  view.filter = "hidden";
  view.syncBlocked(view.liveState().rows, cx); view.render(cx);
  assert.equal(jobs.length, 0);
  view.filter = "";
  view.syncBlocked(view.liveState().rows, cx); view.render(cx);
  state.hcError = new Error("Cannot read terminal");
  await jobs.shift()(cx);
  assert.equal(state.hcCalls.length, 2);
  assert.equal(view.error, null);
  assert.ok(text(view.render(cx)).includes("Waiting for you"));
  assert.equal(jobs.length, 0);
  state.hcError = null;
  state.agents[0].seq++;
  state.hcResult = {code:1, stdout:"Allow command?", stderr:"Failed"};
  view.syncBlocked(view.liveState().rows, cx); view.render(cx);
  await jobs.shift()(cx);
  assert.ok(text(view.render(cx)).includes("Waiting for you"));
  let finish;
  state.agents[0].seq++;
  state.hcResult = new Promise(resolve => {finish = resolve;});
  view.syncBlocked(view.liveState().rows, cx); view.render(cx);
  const pending = jobs.shift()(cx);
  state.agents[0].status = "working"; state.agents[0].seq++;
  view.syncBlocked(view.liveState().rows, cx); view.render(cx);
  finish({code:0, stdout:"Allow command?", stderr:""});
  await pending;
  assert.equal(view.blockedReasons.size, 0);
  assert.ok(!text(view.render(cx)).includes("Asks permission"));
});

test("close acceptance card is modal, shows the snapshot plan and disables blocked closure", () => {
  const {view, cx} = setup();
  const task = snapshot.rows[0];
  view.showDetails(task, cx);
  click(byId(view.render(cx), `${task.id}/action/menu`), cx);
  const menu = setup({props:state.overlays.at(-1).props});
  menu.view.chooseMenu(menu.cx, "done");
  const spec = state.overlays.at(-1);
  assert.equal(spec.kind, "dialog");
  assert.equal(spec.modal, true);
  assert.equal(spec.width, 520);
  assert.equal(spec.props.row, task);
  const dialog = setup({props:{...spec.props, overlay:"accept"}});
  const rendered = dialog.view.render(dialog.cx);
  for (const label of ["Close “Demo refactor”?", "Blocks closing", "MR !122 is open", "Will be removed",
    "Closes your open tickets: DEMO-45", "Tickets assigned to someone else stay open.",
    "Marks the note done", "6 MRs merged", "Berbr re-checks Jira and GitLab before closing."])
    assert.ok(text(rendered).includes(label), label);
  const confirm = byId(rendered, "done");
  assert.equal(confirm.attributes.tooltip[0], "Resolve the blockers first");
  assert.equal(confirm.attributes.opacity[0], 0.4);
  click(confirm, dialog.cx);
  assert.equal(dialog.jobs.length, 0);
  assert.equal(state.calls.length, 0);
});

test("close acceptance card shows dirty loss, live space, proof link and CLI errors without force", async () => {
  const task = {task:"safe task", title:"Safe task", space:"live", children:[
    {id:"tree", kind:"tree", tree:"checkout", body:"/checkout\n +2"},
    {id:"mr", kind:"mr", label:"!8 Merged work", state:"merged", url:"https://gitlab/mr/8"},
  ]};
  const {view, cx, jobs} = setup({props:{form:"done", task:task.task, label:task.title, row:task, overlay:"accept"},
    liveSpaces:[{id:"live"}]});
  let rendered = view.render(cx);
  assert.ok(text(rendered).includes("checkout — WARNING: deletes 2 uncommitted file(s)"));
  assert.ok(text(rendered).includes("Closes the Herdr space"));
  assert.ok(!text(rendered).includes("Jira Tickets assigned"));
  const dirty = nodes(rendered).find(node => text(node).includes("checkout — WARNING: deletes 2 uncommitted file(s)"));
  assert.ok(dirty);
  click(byId(rendered, "close-proof"), cx);
  await jobs.shift()(cx);
  assert.deepEqual(state.execs.at(-1), ["open", ["https://gitlab/mr/8"]]);
  const args = [];
  let fail = true;
  view.cli = async values => {args.push(values); if (fail) throw new Error("Jira unavailable"); return "Closed";};
  click(byId(view.render(cx), "done"), cx);
  await jobs.shift()(cx);
  assert.ok(text(view.render(cx)).includes("Jira unavailable"));
  assert.ok(!state.calls.some(([command]) => command === "closeOverlay"));
  fail = false;
  click(byId(view.render(cx), "done"), cx);
  await jobs.shift()(cx);
  assert.deepEqual(args, [["done", "safe task", "--yes"], ["done", "safe task", "--yes"]]);
  assert.ok(state.calls.some(([command, id]) => command === "closeOverlay" && id === "accept"));
});

test("task clicks toggle one persisted expansion; Enter goes to a live space", () => {
  const {view, cx, key} = setup();
  const task = snapshot.rows[0];
  state.spaces = [{id:"live"}];
  const liveTask = {...task, space:"live"};
  view.taskClick(liveTask, cx);
  assert.equal(view.expanded, task.id);
  assert.equal(state.overlays.length, 0);
  assert.equal(state.calls.length, 0);
  assert.equal(JSON.parse(storage.get("berbr.expanded")), task.id);
  view.enter(liveTask, cx);
  assert.deepEqual(state.calls, [["space.select", {id:"live"}]]);
  view.taskClick(liveTask, cx);
  assert.equal(view.expanded, null);
  key("right");
  assert.equal(view.expanded, task.id);
  key("left");
  assert.equal(view.expanded, null);
  key("space");
  assert.equal(view.expanded, task.id);
  const other = snapshot.rows.find(row => row.kind === "task" && row.id !== task.id);
  view.taskClick(other, cx);
  assert.equal(view.expanded, other.id);
  view.taskClick(other, cx);
  key("enter");
  assert.equal(view.expanded, other.id);
});

test("navigation includes inner rows and disclosure contents, excludes ticket chips, and respects focus", () => {
  const {view, cx, key} = setup();
  const task = snapshot.rows[0];
  view.showDetails(task, cx);
  assert.deepEqual(view.rows().slice(2, 9).map(row => row.type), ["disclosure", "tree", "tree", "disclosure", "action", "disclosure", "action"]);
  key("down");
  assert.equal(view.chosen().ticketsHeader, true);
  key("down");
  assert.equal(view.chosen().type, "tree");
  key("left");
  assert.equal(view.selected, task.id);
  const history = view.rows().find(row => row.label === "History");
  view.selected = history.id;
  key("enter");
  assert.equal(view.rows().filter(row => row.historical).length, 5);
  key("j");
  assert.equal(view.chosen().label, "Task actions");
  key("j");
  assert.equal(view.chosen().type, "mr");
  key("k"); key("k");
  assert.equal(view.selected, history.id);
  key("enter");
  assert.equal(view.rows().filter(row => row.historical).length, 0);
  view.handle.focused = false;
  key("down");
  assert.equal(view.selected, history.id);
  view.searchFocused = true;
  key("n");
  assert.equal(state.overlays.length, 0);
  key("up");
  assert.equal(view.chosen().label, "Note");
  view.filter = "search";
  key("escape");
  assert.equal(view.filter, "");
});

test("first snapshot expands the invoking terminal's task, once; saved Done expansion remains visible", async () => {
  const task = {id:"task", kind:"task", task:"work", children:[{kind:"agent", terminal:"caller", task:"work"}]};
  const data = {project:"test", rows:[task]};
  const {view, cx, jobs} = setup({data:null, props:{opening:{terminal:"caller"}}});
  view.cli = async () => JSON.stringify(data);
  view.refresh(cx);
  await jobs.shift()(cx);
  assert.equal(view.expanded, task.id);
  assert.equal(view.selected, task.id);
  view.setExpanded(null, cx);
  view.refresh(cx);
  await jobs.shift()(cx);
  assert.equal(view.expanded, null);
  const done = {...task, done:true};
  const restored = setup({data:null, saved:done.id});
  restored.view.cli = async () => JSON.stringify({project:"test", rows:[done]});
  restored.view.refresh(restored.cx);
  await restored.jobs.shift()(restored.cx);
  assert.equal(restored.view.all, true);
  assert.equal(restored.view.rows()[0].id, "section-done");
  assert.equal(restored.view.rows()[1].id, done.id);
});

test("expanded rendering wires MR and terminal separately and shows live or stopped agents", async () => {
  const {view, cx, jobs} = setup();
  const task = snapshot.rows[0];
  const tree = structuredClone(task.children.find(row => row.tree === "demo-checkout-03"));
  tree.children.push({id:"agent", kind:"agent", label:"Old title", terminal:"pane", state:"done"},
    {id:"stopped", kind:"agent", label:"Stopped agent", terminal:"gone", state:"working"});
  const rich = {...task, children:[tree]};
  state.agents = [{pane:"pane", address:"address", title:"Live title", program:{name:"Codex"}, status:"working"}];
  view.data = {rows:[rich]};
  view.setExpanded(rich.id, cx);
  const item = view.rows().find(row => row.type === "tree");
  view.selected = item.id;
  let rendered = view.render(cx);
  assert.ok(text(rendered).includes("Live title"));
  assert.ok(!text(rendered).includes("Codex ·"));
  assert.ok(text(rendered).includes("stopped"));
  assert.ok(text(rendered).includes("CI running"));
  assert.ok(!text(rendered).includes("Old title"));
  view.cli = async () => {throw new Error("resume failed");};
  assert.equal(byId(rendered, `${item.id}/review`), undefined);
  click(byId(rendered, `${item.id}/shell`), cx);
  assert.equal(view.busy, true);
  rendered = view.render(cx);
  const review = byId(rendered, `${item.id}/shell`);
  assert.ok(text(review).includes("spinner.svg"));
  assert.equal(review.attributes.opacity[0], 1);
  const other = view.rows().find(row => row.type === "agent");
  assert.equal(byId(rendered, other.id).attributes.opacity[0], 0.4);
  await jobs.shift()(cx);
  assert.equal(view.busy, false);
  assert.equal(view.busyAction, null);
  assert.equal(view.error, "resume failed");
  click(byId(view.render(cx), `${item.id}/mr`), cx);
  assert.equal(view.busyAction, `${item.id}/mr`);
  await jobs.shift()(cx);
  assert.deepEqual(state.execs, [["open", [tree.children[0].url]]]);
  assert.equal(state.calls.length, 0);
});

test("inner Enter only focuses existing agents and opens subtask notes", async () => {
  const tree = {id:"tree", kind:"tree", tree:"branch", task:"work", children:[{id:"agent", kind:"agent", terminal:"pane"}]};
  const subtask = {id:"subtask", kind:"task", note:"/notes/subtask.md"};
  const task = {id:"task", kind:"task", task:"work", children:[tree, subtask]};
  const {view, cx, jobs, key} = setup({data:{rows:[task]}});
  state.agents = [{address:"pane", pane:"pane", status:"working", seq:1}];
  view.showDetails(task, cx);
  const args = [];
  view.cli = async values => {args.push(values); return "";};
  key("down");
  key("enter");
  assert.equal(jobs.length, 0);
  assert.deepEqual(args, []);
  assert.deepEqual(state.calls.at(-1), ["agent.focus", {terminal:"pane"}]);
  jobs.length = 0; view.loading = false;
  key("down");
  key("enter");
  assert.deepEqual(state.calls.at(-1), ["agent.focus", {terminal:"pane"}]);
  view.selected = view.rows().find(row => row.type === "disclosure").id;
  key("enter"); key("down"); key("enter");
  assert.equal(state.overlays.at(-1).props.path, subtask.note);
  assert.equal(state.overlays.at(-1).props.form, "note");
  assert.equal(state.overlays.at(-1).key, "berbr-note");
  assert.deepEqual(state.execs, []);
});

test("every fixture task renders expanded with tickets and both disclosures open", () => {
  const {view, cx} = setup();
  view.all = true;
  for (const task of snapshot.rows.filter(row => row.kind === "task")) {
    view.setExpanded(task.id, cx);
    view.history.add(task.id); view.subtasks.add(task.id); view.ticketLists.add(task.id); view.mergedTreesOpen.add(task.id);
    const rendered = view.render(cx);
    assert.ok(byId(rendered, `task-${task.id}`));
    assert.ok(byId(rendered, `${task.id}/action/menu`));
    if (view.standaloneTickets(view.liveState().detail(task), false, true).length) assert.ok(byId(rendered, `${task.id}/add-ticket`));
    for (const item of view.rows().filter(row => row.kind === "detail")) assert.ok(byId(rendered, item.id), item.id);
  }
});

test("main checkout is a label; subtask notes and link failures leave the panel usable", async () => {
  const task = {id:"task", kind:"task", task:"work", children:[
    {id:"agent", kind:"agent", label:"Fallback title", terminal:"terminal"},
    {id:"subtask", kind:"task", note:"/note.md"},
  ]};
  const {view, cx, jobs} = setup({data:{rows:[task]}});
  state.agents = [{address:"terminal", title:"  ", app:"Codex", status:"unknown"}];
  view.showDetails(task, cx);
  const rendered = view.render(cx);
  assert.ok(text(rendered).includes("Main checkout"));
  assert.ok(text(rendered).includes("Fallback title"));
  assert.ok(!text(rendered).includes("Codex ·"));
  assert.equal(byId(rendered, `${task.id}/main/header`).attributes.on_click, undefined);
  state.execResult = {code:1, stdout:"", stderr:"could not open"};
  view.openUrl("/note.md", cx);
  view.taskClick(task, cx);
  assert.equal(view.expanded, task.id);
  await jobs.shift()(cx);
  assert.equal(view.error, "could not open");
  assert.equal(view.busy, false);
  view.taskClick(task, cx);
  assert.equal(view.expanded, null);
});

test("small ticket dialogs retain CLI verbs and show the busy action's spinner", async () => {
  for (const [worktree, verb, id] of [[false, "attach", "attach"], [true, "add", "add"]]) {
    const {view, cx, jobs} = setup({props:{form:"ticket", task:"work"}});
    view.values.ticket = "DEMO-123";
    const args = [];
    view.cli = async values => {args.push(values); return "Done";};
    view.submitTicket(cx, worktree);
    const rendered = view.render(cx);
    assert.ok(text(byId(rendered, id)).includes("spinner.svg"));
    const inactive = byId(rendered, id === "add" ? "attach" : "add");
    assert.equal(inactive.attributes.opacity[0], 0.4);
    click(inactive, cx);
    assert.equal(jobs.length, 1);
    await jobs.shift()(cx);
    assert.deepEqual(args, [worktree ? [verb, "work", "DEMO-123"] : [verb, "DEMO-123", "work"]]);
  }
});


test("loose sections default to active work visible and Cleanup collapsed; old Unsorted state migrates", () => {
  let {view, cx} = setup();
  assert.ok(!view.sections().some(section => section.id === "notInTask"));
  assert.ok(view.sections().find(section => section.id === "progress").rows.some(row => row.kind === "ticket"));
  assert.equal(view.sections().find(section => section.id === "cleanup").expanded, false);
  assert.equal(view.rows().filter(row => row.id?.startsWith("loose:")).length, 6);
  ({view, cx} = setup({collapsed:["inbox", "unsorted"]}));
  assert.deepEqual([...view.collapsed], ["cleanup"]);
  assert.deepEqual(JSON.parse(storage.get("berbr.collapsed")), ["cleanup"]);
  view.toggleSection("cleanup", cx);
  assert.equal(view.sections().find(section => section.id === "cleanup").expanded, true);
  assert.deepEqual(JSON.parse(storage.get("berbr.collapsed")), []);
});

test("Not in a task gives a second-line reason; Make task prefills both loose and Todo tickets", () => {
  const {view, cx} = setup();
  view.collapsed.clear();
  for (const target of ["DEMO-61", "DEMO-44"]) {
    const row = view.rows().find(row => row.target === target);
    view.taskClick(row, cx);
    const rendered = view.render(cx);
    const action = byId(rendered, `${row.id}/loose/action/make-task`);
    assert.ok(text(action).includes("Make task"));
    click(action, cx);
    const props = state.overlays.at(-1).props;
    assert.equal(props.form, "new");
    assert.equal(props.prefill.ticket, target);
    assert.equal(props.prefill.title, row.label.slice(target.length).trim());
    state.props = props;
    const dialog = new Berbr();
    dialog.init({}, cx);
    assert.equal(dialog.source, "jira");
    assert.equal(dialog.ticket, target);
    state.props = {};
    if (target === "DEMO-61") {
      const loose = byId(rendered, `loose-${row.id}`);
      assert.equal(loose.attributes.h[0], 44);
      assert.ok(text(loose).includes("merged · worktree left"));
      assert.equal(loose.nodes[1].nodes[1].attributes.tooltip[0], "merged · worktree left");
    }
  }
  const cleanup = view.rows().find(row => row.target === "DEMO-38");
  const rendered = view.render(cx);
  const row = byId(rendered, `loose-${cleanup.id}`);
  assert.ok(text(row).includes("ticket closed · 2 MRs open"));
  assert.ok(!text(row).includes("Closed"));
  assert.equal(row.attributes.h[0], 44);
  assert.equal(row.nodes.length, 3);
  const reason = row.nodes[1].nodes[1];
  assert.equal(text(reason), "ticket closed · 2 MRs open");
  assert.equal(reason.attributes.tooltip[0], "ticket closed · 2 MRs open");
  assert.equal(reason.attributes.text_size[0], 11);
  assert.equal(reason.attributes.text_color[0], "dim");
  assert.deepEqual(reason.nodes[0].attributes.truncate, []);
  assert.equal(reason.attributes.max_w, undefined);
});

test("expanded details use panel width, clip the excerpt and mute completed worktrees", () => {
  const {view, cx} = setup();
  const task = snapshot.rows[0];
  assert.ok(byId(view.taskRow(theme(), task), `task-title-${task.id}`).attributes.truncate);
  view.showDetails(task, cx);
  const block = view.taskBlock(theme(), task);
  const taskTitle = byId(block, `task-title-${task.id}`);
  assert.ok(taskTitle.attributes.whitespace_normal);
  assert.equal(taskTitle.attributes.truncate, undefined);
  const body = block.nodes[1];
  const contentEdge = 10 + 6;
  const clip = nodes(body).find(node => node.attributes.max_h?.[0] === 32);
  assert.ok(clip);
  assert.equal(clip.attributes.line_height[0], 1.35);
  assert.equal(clip.attributes.text_size[0], 12);
  assert.equal(clip.attributes.pb, undefined);
  // The excerpt sits under the title: past the row's 12px icon and 6px gap.
  assert.equal(body.attributes.px[0] + clip.attributes.pl[0], contentEdge + 12 + 6);
  for (const item of view.detailItems(task)) {
    const row = byId(block, item.id);
    if (!row) continue;
    if (!item.footer) assert.equal(body.attributes.px[0] + row.attributes.px[0], contentEdge);
    if (item.type === "tree") {
      const title = byId(row, `${item.id}/name`);
      assert.equal(title.attributes.text_color[0], ["merged", "closed"].includes(item.mr?.state) ? "muted" : "foreground");
    }
  }
  const item = {id:"agent", type:"agent", action() {}, row:{label:"Agent"}};
  const agent = view.detailRow(theme(), item);
  assert.equal(agent.attributes.pl, undefined);
  assert.equal(body.attributes.px[0] + agent.nodes[0].attributes.px[0], contentEdge);
});


test("task-owned worktree clicks only select; terminal uses the explicit worktree path", async () => {
  const {view, cx, jobs} = setup();
  const task = snapshot.rows[0];
  view.showDetails(task, cx);
  const item = view.rows().find(row => row.type === "tree" && row.mr?.state === "opened");
  const args = [];
  view.cli = async values => {args.push(values); return "Done";};
  view.handle.focused = false;
  click(byId(view.render(cx), item.id), cx);
  assert.equal(view.selected, item.id);
  assert.equal(view.handle.focused, true);
  assert.equal(jobs.length, 0);
  assert.deepEqual(args, []);
  assert.deepEqual(state.execs, []);
  const rendered = view.render(cx);
  const line = byId(rendered, item.id);
  assert.ok(byId(byId(line, `${item.id}/heading`), `${item.id}/shell`));
  assert.ok(byId(byId(line, `${item.id}/metadata`), `${item.id}/mr`));
  const resume = byId(rendered, `${item.id}/shell`);
  assert.equal(resume.attributes.tooltip[0], "Open terminal in worktree");
  assert.equal(resume.attributes.size[0], 20);
  click(resume, cx);
  await jobs.shift()(cx);
  assert.deepEqual(args, [["open", item.row.cwd || item.row.body.split("\n")[0], "--shell"]]);
});

test("merged worktrees navigate on click; the button opens a shell and removal stays in the menu", async () => {
  const {view, cx, jobs, key} = setup();
  view.showDetails(snapshot.rows[0], cx);
  click(byId(view.render(cx), `${snapshot.rows[0].id}/disclosure/merged-trees`), cx);
  const item = view.rows().find(row => row.type === "tree" && row.mr?.state === "merged");
  const args = []; view.cli = async values => {args.push(values); return "";};
  click(byId(view.render(cx), item.id), cx);
  assert.equal(jobs.length, 0);
  const shell = byId(view.render(cx), `${item.id}/shell`);
  assert.equal(shell.attributes.tooltip[0], "Open terminal in worktree");
  click(shell, cx); await jobs.shift()(cx);
  assert.deepEqual(args, [["open", item.row.cwd || item.row.body.split("\n")[0], "--shell"]]);
  jobs.length = 0; view.loading = false;
  key("enter"); assert.equal(jobs.length, 0);
  assert.equal(byId(view.render(cx), `${item.id}/remove`), undefined);
  view.openRowMenu(item, cx);
  const menu = setup({props:state.overlays.at(-1).props});
  menu.view.chooseMenu(menu.cx, "remove-tree");
  assert.equal(state.overlays.at(-1).props.form, "remove-tree");
  assert.equal(state.overlays.at(-1).props.tree.tree, item.row.tree);
});

test("remove confirmation uses an explicit worktree target and closes on success", async () => {
  const tree = {kind:"tree", tree:"branch", cwd:"/home/dev/demo/worktrees/branch", repo:"/home/dev/demo"};
  const mr = {kind:"mr", label:"!42 Title", state:"merged"};
  const {view, cx, jobs} = setup({props:{form:"remove-tree", tree, mr, rows:[], overlay:"confirm"}});
  const args = [];
  view.cli = async values => {args.push(values); return values[0] === "app-snapshot" ? JSON.stringify({rows:[]}) : "Removed";};
  const rendered = view.render(cx);
  assert.ok(text(rendered).includes("Remove worktree “branch”?"));
  assert.ok(text(rendered).includes("Its MR !42 is merged."));
  assert.ok(text(rendered).includes("unknown unpushed commits, or local commits not covered by a merged/closed MR"));
  click(byId(rendered, "remove-tree"), cx);
  assert.equal(view.busy, true);
  await jobs.shift()(cx);
  assert.deepEqual(args, [["done", "--tree", tree.cwd, "--yes", "--repo", tree.repo]]);
  assert.ok(args.every(values => !values.includes("--force")));
  assert.equal(view.busy, false);
  assert.ok(state.calls.some(([command, id]) => command === "closeOverlay" && id === "confirm"));
});

test("task IDs, titles and ticket aliases cannot change a removal target", async () => {
  for (const row of [{task:"branch"}, {task:"demo-0", title:"branch"}, {task:"demo-0", children:[{kind:"ticket", target:"branch"}]}]) {
    const {view, cx, jobs} = setup({props:{form:"remove-tree", tree:{tree:"branch"}, rows:[{kind:"task", ...row}]}});
    const args = [];
    view.cli = async values => {args.push(values); return "Removed";};
    view.submitRemoveTree(cx);
    await jobs.shift()(cx);
    assert.deepEqual(args, [["done", "--tree", "branch", "--yes"]]);
    assert.equal(view.error, null);
  }
});

test("Delete anyway appears only with blockers and is the one path that passes --force", async () => {
  const tree = {kind:"tree", tree:"branch", cwd:"/home/dev/demo/worktrees/branch", body:"/home/dev/demo/worktrees/branch\n +3"};
  let {view, cx, jobs} = setup({props:{form:"remove-tree", tree:{kind:"tree", tree:"clean"}, rows:[]}});
  assert.equal(byId(view.render(cx), "remove-tree-force"), undefined);
  ({view, cx, jobs} = setup({props:{form:"remove-tree", tree, rows:[], overlay:"confirm"}}));
  const args = [];
  view.cli = async values => {args.push(values); return "removed branch";};
  click(byId(view.render(cx), "remove-tree"), cx);
  await jobs.shift()(cx);
  click(byId(view.render(cx), "remove-tree-force"), cx);
  assert.equal(view.busyAction, "remove-tree-force");
  await jobs.shift()(cx);
  assert.deepEqual(args, [["done", "--tree", tree.cwd, "--yes"], ["done", "--tree", tree.cwd, "--yes", "--force"]]);
  ({view, cx, jobs} = setup({props:{form:"remove-tree", tree:{kind:"tree", tree:"clean"}, rows:[]}}));
  view.cli = async () => { throw new Error("\"clean\" is not finished: clean: unpushed commits and no MR"); };
  view.submitRemoveTree(cx);
  await jobs.shift()(cx);
  assert.ok(byId(view.render(cx), "remove-tree-force"));
});

test("remove confirmation displays CLI blockers and retains the form", async () => {
  const {view, cx, jobs} = setup({props:{form:"remove-tree", tree:{tree:"branch"}, rows:[]}});
  view.cli = async () => { throw new Error("Worktree has uncommitted changes"); };
  view.submitRemoveTree(cx);
  await jobs.shift()(cx);
  assert.equal(view.busy, false);
  assert.equal(view.busyAction, null);
  assert.ok(text(view.render(cx)).includes("Worktree has uncommitted changes"));
  assert.equal(state.calls.length, 0);
});

test("Cleanup expands without starting work and offers removal on its inner worktree rows", () => {
  const {view, cx, jobs, key} = setup();
  view.collapsed.delete("cleanup");
  const tree = view.rows().find(row => row.kind === "tree");
  click(byId(view.render(cx), `loose-${tree.id}`), cx);
  assert.equal(view.selected, tree.id);
  assert.equal(view.expanded, null);
  click(byId(view.render(cx), `details-${tree.id}`), cx);
  assert.equal(view.expanded, tree.id);
  assert.equal(jobs.length, 0);
  assert.equal(state.calls.length, 0);
  const inner = view.looseItems(tree).find(item => item.type === "tree");
  view.selected = inner.id;
  let rendered = view.render(cx);
  assert.equal(byId(rendered, `${inner.id}/resume`), undefined);
  view.removeTree(inner.row, inner.mr);
  assert.equal(state.overlays.at(-1).props.tree.tree, tree.tree);
  key("enter");
  assert.equal(state.overlays.length, 1);
  view.selected = tree.id;
  key("enter");
  assert.equal(view.expanded, tree.id);
  click(byId(view.render(cx), `details-${tree.id}`), cx);
  assert.equal(view.expanded, null);
  const ticket = view.rows().find(row => row.target === "DEMO-54");
  view.taskClick(ticket, cx);
  const leftover = view.looseItems(ticket).find(item => item.type === "tree");
  view.selected = leftover.id;
  rendered = view.render(cx);
  view.removeTree(leftover.row, leftover.mr);
  assert.equal(state.overlays.at(-1).props.tree.tree, leftover.row.tree);
  assert.equal(jobs.length, 0);
  assert.equal(state.calls.length, 0);
});

test("MR and ticket links have explicit destinations, stop propagation and underline on hover", async () => {
  const {view, cx, jobs} = setup();
  const task = snapshot.rows[0];
  view.showDetails(task, cx);
  const item = view.rows().find(row => row.type === "tree" && row.mr?.state === "opened");
  const link = byId(view.render(cx), `${item.id}/mr`);
  assert.equal(link.attributes.tooltip[0], `${item.mr.label}\nOpen !122 in GitLab`);
  link.attributes.hover[0](link);
  assert.equal(link.attributes.text_color[0], "foreground");
  assert.deepEqual(link.attributes.underline, []);
  let stopped = 0;
  cx.stop_propagation = () => stopped++;
  click(link, cx);
  assert.equal(stopped, 1);
  await jobs.shift()(cx);
  assert.deepEqual(state.execs.at(-1), ["open", [item.mr.url]]);
  assert.equal(view.selected, task.id);
  assert.equal(state.calls.length, 0);
  const ticket = task.children.find(row => row.target === "DEMO-45");
  view.ticketLists.add(task.id);
  const chip = byId(view.render(cx), `${task.id}/${ticket.id}`);
  assert.equal(chip.attributes.tooltip[0], "DEMO-45  Demo change\nOpen DEMO-45 in Jira");
  click(chip, cx);
  await jobs.shift()(cx);
  assert.deepEqual(state.execs.at(-1), ["open", [ticket.url]]);
  assert.equal(stopped, 2);
});


test("loose worktrees open shells by absolute path, including children of loose tickets", async () => {
  const {view, cx, jobs} = setup();
  view.collapsed.clear();
  const trees = view.sections().filter(section => ["cleanup", "progress"].includes(section.id)).flatMap(section => section.rows)
    .filter(row => row.kind !== "task").flatMap(row => row.kind === "tree" ? [row] : (row.children ?? []).filter(child => child.kind === "tree"));
  assert.ok(trees.length > 1);
  const args=[]; view.cli=async values=>{args.push(values);return "";};
  for (const tree of trees) {
    view.loading=false; jobs.length=0; view.selected=tree.id;
    const actions=view.treeActions(theme(),tree,null,tree.id)[0].nodes;
    assert.equal(actions.length,1);
    assert.equal(actions[0].attributes.tooltip[0],"Open terminal in worktree");
    click(actions[0],cx); await jobs.shift()(cx);
    assert.deepEqual(args.at(-1),["open",tree.cwd || tree.body.split("\n")[0],"--shell"]);
  }
  assert.equal(state.overlays.length,0);
});

test("task-owned trees among loose rows navigate on click and open a terminal with the button", async () => {
  const tree={id:"loose-tree",kind:"tree",tree:"loose",cwd:"/home/dev/loose",task:"old task"};
  const {view,cx,jobs}=setup({data:{rows:[tree]}}); view.collapsed.clear();view.showDetails(tree,cx);
  const inner=view.looseItems(tree).find(item=>item.type==="tree");view.selected=inner.id;
  click(byId(view.render(cx),inner.id),cx);assert.equal(jobs.length,0);
  const args=[];view.cli=async values=>{args.push(values);return "";};
  click(byId(view.render(cx),`${inner.id}/shell`),cx);await jobs.shift()(cx);
  assert.deepEqual(args,[["open",tree.cwd,"--shell"]]);
  assert.equal(state.overlays.length,0);
});

test("all merged and closed markers retain only the terminal shortcut", async () => {
  for(const fields of [{merged:true},{mr_state:"merged"},{mr_state:"closed"},{state:"finished"}]) {
    const row={kind:"tree",tree:"demo",task:"task",cwd:"/home/dev/demo",...fields};
    const {view,cx,jobs}=setup();view.selected="demo";
    const actions=view.treeActions(theme(),row,null,"demo")[0].nodes;
    assert.equal(actions.length,1);assert.equal(actions[0].attributes.tooltip[0],"Open terminal in worktree");
    const args=[];view.cli=async values=>{args.push(values);return "";};
    click(actions[0],cx);await jobs.shift()(cx);
    assert.deepEqual(args,[["open",row.cwd,"--shell"]]);
  }
});

test("CLI errors clean both streams and preserve zsh invocation and stdout on success", async () => {
  const {view} = setup();
  const noise = "(eval):1: can't change option: zle";
  const message = 'Error: no task or ticket "demo-checkout-01"';
  for (const [stderr, stdout, expected] of [
    [noise + noise + message, "", message],
    [noise, noise + message, message],
    [noise + noise, noise, "berbr exited 3"],
    ["  specific error  ", "other error", "specific error"],
  ]) {
    state.execResult = {code:3, stderr, stdout};
    await assert.rejects(view.cli(["select", "task"]), {message:expected});
    const [binary, args] = state.execs.at(-1);
    assert.equal(binary, "zsh");
    assert.deepEqual(args.slice(0, 3), ["-lic", 'exec "$@"', "berbr-env"]);
  }
  state.execResult = {code:0, stderr:noise, stdout:'{"rows":[]}\n'};
  assert.equal(await view.cli(["app-snapshot"]), '{"rows":[]}\n');
});

test("loose ticket click and Enter toggle the shared accordion without opening a URL", () => {
  const {view, cx, jobs, key} = setup();
  view.showDetails(snapshot.rows[0], cx);
  view.collapsed.clear();
  const row = view.rows().find(row => row.target === "DEMO-61");
  view.handle.focused = false;
  click(byId(view.render(cx), `loose-${row.id}`), cx);
  assert.equal(view.expanded, row.id);
  assert.equal(view.selected, row.id);
  assert.equal(view.handle.focused, true);
  assert.equal(JSON.parse(storage.get("berbr.expanded")), row.id);
  assert.deepEqual(state.execs, []);
  assert.deepEqual(state.calls, []);
  assert.equal(jobs.length, 0);
  const rendered = view.render(cx);
  assert.ok(text(rendered).includes("The branch is merged; its worktree is still on disk."));
  assert.ok(text(rendered).includes("Open in Jira"));
  const ticket = view.looseItems(row).find(item => item.type === "ticket");
  assert.equal(byId(rendered, `${ticket.id}/ticket`).attributes.tooltip[0], "Open in Jira");
  key("down");
  assert.equal(view.chosen().type, "ticket");
  key("down");
  assert.equal(view.chosen().type, "tree");
  key("left");
  assert.equal(view.selected, row.id);
  key("enter");
  assert.equal(view.expanded, null);
  key("enter");
  assert.equal(view.expanded, row.id);
  assert.deepEqual(state.execs, []);
});

test("loose ticket worktree terminal shortcut never resumes a ticket or removes a checkout", async () => {
  const {view,cx,jobs}=setup();const row=view.rows().find(row=>row.target==="DEMO-61");view.taskClick(row,cx);
  const tree=view.looseItems(row).find(item=>item.type==="tree");view.selected=tree.id;
  const args=[];view.cli=async values=>{args.push(values);return "";};
  click(byId(view.render(cx),`${tree.id}/shell`),cx);await jobs.shift()(cx);
  assert.deepEqual(args,[["open",tree.row.cwd || tree.row.body.split("\n")[0],"--shell"]]);
  jobs.length=0;view.loading=false;view.enter(view.chosen(),cx);
  assert.equal(jobs.length,0);assert.equal(state.overlays.length,0);
});

test("Attach popup lists open tasks and runs attach KEY task, showing errors and retrying", async () => {
  const {view, cx} = setup();
  const row = view.rows().find(row => row.target === "DEMO-61");
  view.taskClick(row, cx);
  const attach = view.looseItems(row).find(item => item.label === "Attach to task…");
  click(byId(view.render(cx), attach.id), cx);
  const spec = state.overlays.at(-1);
  assert.equal(spec.kind, "popup");
  assert.equal(spec.at, "pointer");
  assert.equal(spec.props.form, "attach-task");
  assert.equal(spec.props.ticket, "DEMO-61");
  assert.ok(spec.props.tasks.length > 1);
  assert.ok(spec.props.tasks.every(task => !task.done));
  const popup = setup({props:{...spec.props, overlay:"attach-popup"}});
  const task = spec.props.tasks[0];
  const id = `attach-task-${task.id}`;
  const args = [];
  let fail = true;
  popup.view.cli = async values => {args.push(values); if (fail) throw new Error("Attach failed"); return "Attached";};
  click(byId(popup.view.render(popup.cx), id), popup.cx);
  assert.ok(text(byId(popup.view.render(popup.cx), id)).includes("spinner.svg"));
  await popup.jobs.shift()(popup.cx);
  assert.ok(text(popup.view.render(popup.cx)).includes("Attach failed"));
  assert.equal(state.calls.length, 0);
  fail = false;
  click(byId(popup.view.render(popup.cx), id), popup.cx);
  await popup.jobs.shift()(popup.cx);
  assert.deepEqual(args, [["attach", "DEMO-61", task.task], ["attach", "DEMO-61", task.task]]);
  assert.ok(state.calls.some(([command, id]) => command === "closeOverlay" && id === "attach-popup"));
});

test("Attach popup handles no available tasks and missing ticket keys", () => {
  let {view, cx, jobs} = setup({props:{form:"attach-task", ticket:"KEY-1", tasks:[]}});
  assert.ok(text(view.render(cx)).includes("No open tasks"));
  assert.equal(jobs.length, 0);
  ({view, cx, jobs} = setup({props:{form:"attach-task", tasks:[{id:"task", task:"work"}]}}));
  click(byId(view.render(cx), "attach-task-task"), cx);
  assert.equal(view.error, "Ticket or task name is unavailable.");
  assert.equal(jobs.length, 0);
});

test("worktree state is visible in task details, collapsed loose reasons and loose details", () => {
  const data = structuredClone(snapshot);
  const task = data.rows[0];
  const tree = task.children.find(row => row.kind === "tree");
  tree.body = "/checkout\n +1 ↑3 ✓ merged quiet 35d";
  const loose = data.rows.find(row => row.target === "DEMO-61");
  loose.children.find(row => row.kind === "tree").body = tree.body;
  const {view, cx} = setup({data});
  view.showDetails(task, cx);
  let rendered = view.render(cx);
  const item = view.detailItems(task).find(item => item.row === tree);
  const line = byId(rendered, item.id);
  for (const [label, tone] of [["↑3", "blocked"], ["merged", "dim"], ["35d", "dim"]]) {
    const part = nodes(line).find(node => text(node) === label);
    assert.ok(part, label);
    assert.equal(part.attributes.text_color[0], tone);
  }
  assert.equal(byId(line, `${item.id}/name`).attributes.min_w[0], 0);
  assert.ok(nodes(line).find(node => node.nodes.includes(byId(line, `${item.id}/name`))).attributes.flex_1);
  assert.equal(byId(line, `${item.id}/metadata`).attributes.max_w, undefined);
  const dot = nodes(line).find(node => node.attributes.tooltip?.[0] === "1 uncommitted file");
  assert.equal(dot.attributes.size[0], 6);
  assert.equal(dot.attributes.bg[0], "working");
  const marks = nodes(line).find(node => node.attributes.tooltip?.[0].startsWith("3 unpushed commits"));
  assert.equal(marks.attributes.tooltip[0], "3 unpushed commits · quiet 35d");
  assert.ok(!text(line).includes("uncommitted"));
  assert.ok(!text(line).includes("unpushed"));
  const header = byId(rendered, `loose-${loose.id}`);
  assert.ok(text(header).includes("merged · worktree left · 1 uncommitted"));
  assert.ok(text(header).includes("↑3 unpushed"));
  view.showDetails(loose, cx);
  rendered = view.render(cx);
  const checkout = view.looseItems(loose).find(item => item.type === "tree");
  assert.ok(text(byId(rendered, checkout.id)).includes("35d"));
  assert.ok(!text(byId(rendered, checkout.id)).includes("quiet 35d"));
  assert.ok(text(byId(rendered, checkout.id)).includes("dev/demo-checkout-16"));
  assert.equal(view.treeState(theme(), {body:"/clean\n"}), null);
  const clean = view.looseContent(theme(), {kind:"tree", body:"/clean\n"}, "no ticket");
  assert.equal(text(clean.nodes[1]), "no ticket");
  for (const part of nodes(view.treeState(theme(), tree))) {
    for (const attribute of ["hover", "cursor_pointer", "id", "on_click"])
      assert.equal(part.attributes[attribute], undefined);
  }
  assert.equal(text(view.treeState(theme(), {state:"finished"})), "merged");
});

test("all loose fixture rows expand with navigable content and explicit links", () => {
  const {view, cx, jobs} = setup();
  view.collapsed.clear();
  const sections = view.sections();
  for (const section of sections) for (const row of section.rows.filter(row => row.kind !== "task")) {
    if (row.kind === "tree") view.showDetails(row, cx);
    else view.taskClick(row, cx);
    const rendered = view.render(cx);
    const items = view.looseItems(row);
    for (const item of items) assert.ok(byId(rendered, item.id), item.id);
    if (row.kind === "ticket") assert.ok(items.some(item => item.label === "Attach to task…"));
    if (row.kind === "mr") assert.equal(items.filter(item => item.type === "mr").length, 1);
    assert.equal(jobs.length, 0);
    assert.equal(state.execs.length, 0);
  }
});

test("task Note opens a keyed Herdr window without executing open", () => {
  const task = {id:"task", kind:"task", title:"My task", note:"/notes/task.md"};
  const {view, cx, jobs} = setup({data:{rows:[task]}});
  view.showDetails(task, cx);
  click(byId(view.render(cx), "task/action/note"), cx);
  assert.deepEqual(state.overlays, [{mod:"berbr", kind:"window", key:"berbr-note", width:720, height:0.75,
    props:{form:"note", path:task.note, title:task.title, vault:false, tickets:[]}}]);
  view.openNote({note:"/notes/other.md", title:"Other"});
  assert.equal(state.overlays.at(-1).key, "berbr-note");
  assert.equal(state.overlays.at(-1).props.path, "/notes/other.md");
  view.openNote({});
  assert.equal(state.overlays.length, 2);
  assert.deepEqual(state.execs, []);
  assert.equal(jobs.length, 0);
});

test("snapshot previews lead to full note viewing and editing, including machine history", async () => {
  const path = "/home/dev/notes/demo-1.md";
  const task = {id:"task:demo-1", kind:"task", task:"demo-1", title:"Demo", note:path,
    body:"Human criteria.", body_truncated:true};
  const panel = setup({data:{version:3, rows:[task]}});
  panel.view.showDetails(task, panel.cx);
  const rendered = panel.view.render(panel.cx);
  assert.ok(text(rendered).includes("Human criteria.…"));
  assert.ok(nodes(rendered).some(node => node.attributes.tooltip?.[0] === "Task preview · open Note for the full text"));
  panel.view.openNote(task);
  const form = state.overlays.at(-1).props;
  assert.equal(form.path, path);
  assert.equal("body" in form, false);

  const source = `---\ntitle: Demo\n---\nHuman criteria.\n\n${"Long human text. ".repeat(300)}\n\n## Agent notes\nFull machine history.\n\n## Sessions\nFull session log.`;
  const {view, cx, jobs} = setup({props:form});
  state.files = new Map([[path, source]]);
  await jobs.shift()(cx);
  assert.deepEqual(state.reads, [path]);
  assert.ok(text(view.render(cx)).includes("Full machine history."));
  assert.ok(text(view.render(cx)).includes("Full session log."));
  assert.equal(view.note.source, source);
  click(byId(view.render(cx), "note-edit"), cx);
  assert.equal(view.note.editor.value(), source);
  view.note.editor.edit(source + "\nHuman edit.", cx);
  click(byId(view.render(cx), "note-save"), cx);
  await jobs.pop()(cx);
  assert.equal(state.writes.at(-1).expected, source);
  assert.equal(state.files.get(path), source + "\nHuman edit.");
});

test("note window loads selectable markdown and wires title bar controls and Escape", async () => {
  const path = "/notes/My task #1.md";
  const {view, cx, jobs, key} = setup({props:{form:"note", path, title:"My task", overlay:"note-window", vault:true}});
  assert.ok(text(view.render(cx)).includes("Loading note…"));
  state.readResult = "---\ntitle: Hidden\n---\n# Visible\n\n[[Page|Link]]\n![[image.png]]";
  await jobs.shift()(cx);
  assert.deepEqual(state.reads, [path]);
  assert.deepEqual(state.existsCalls, ["/notes/Page.md"]);
  let rendered = view.render(cx);
  const markdown = nodes(rendered).find(node => node.attributes.selectable);
  assert.equal(text(markdown), "Visible");
  assert.ok(text(rendered).includes("[Link](berbr-note:"));
  assert.ok(text(rendered).includes("image.png"));
  assert.equal(markdown.attributes.text_size[0], 24);
  const body = byId(rendered, "note-body");
  assert.ok(body.attributes.overflow_y_scrollbar);
  assert.equal(body.attributes.px[0], 24);
  assert.equal(body.attributes.py[0], 16);
  assert.equal(body.nodes[0].attributes.max_w[0], 680);
  const titlebar = rendered.nodes[0].nodes[0];
  assert.equal(titlebar.attributes.h[0], 40);
  assert.equal(titlebar.nodes[0].attributes.text_size[0], 15);
  assert.ok(titlebar.nodes[0].attributes.truncate);
  let stopped = 0;
  cx.stop_propagation = () => stopped++;
  for (const [id, tooltip] of [["note-obsidian", "Open in Obsidian"], ["note-reload", "Reload"], ["note-close", "Close"]]) {
    const control = byId(rendered, id);
    assert.equal(control.attributes.size[0], 20);
    assert.equal(control.attributes.tooltip[0], tooltip);
    assert.equal(control.attributes.on_mouse_down[0], "left");
    control.attributes.on_mouse_down[1]({}, cx);
  }
  assert.equal(stopped, 3);
  click(byId(rendered, "note-obsidian"), cx);
  // Leave the folder watch pending; this job only opens the explicit Obsidian URI.
  await jobs.pop()(cx);
  assert.deepEqual(state.execs, [["open", ["obsidian://open?path=%2Fnotes%2FMy%20task%20%231.md"]]]);
  state.readResult = "Updated";
  click(byId(rendered, "note-reload"), cx);
  await jobs.pop()(cx);
  rendered = view.render(cx);
  assert.equal(view.note.text, "Updated");
  click(byId(rendered, "note-close"), cx);
  view.busy = true;
  key("escape");
  assert.deepEqual(state.calls, [["closeOverlay", "note-window"], ["closeOverlay", "note-window"]]);
});

test("note states distinguish empty, missing and unreadable content and allow retry", async () => {
  const {view, cx, jobs} = setup({props:{form:"note", path:"/note.md"}});
  jobs.shift(); // Exercise all reads through the Reload control.
  for (const [source, error, expected] of [
    [null, null, "/note.md: File not found"],
    [null, new Error("Permission denied"), "/note.md: Permission denied"],
    ["---\ntitle: Only metadata\n---\n", null, "Empty note"],
    ["Recovered", null, "Recovered"],
  ]) {
    state.readResult = source; state.readError = error;
    click(byId(view.render(cx), "note-reload"), cx);
    await jobs.pop()(cx);
    assert.ok(text(view.render(cx)).includes(expected));
    assert.equal(view.note.loading, false);
  }
});

test("note watch reloads only the file or folder root and stops with its copy", async () => {
  const {view, cx, jobs} = setup({props:{form:"note", path:"/notes/task.md"}});
  state.readResult = "Initial";
  await jobs.shift()(cx);
  const watch = jobs.shift()(cx);
  assert.deepEqual(state.watches, ["/notes"]);
  state.watchers.shift().resolve(["/notes/unrelated.md"]);
  await Promise.resolve();
  assert.equal(jobs.length, 0);
  for (const path of ["/notes/task.md", "/notes"]) {
    state.readResult = path;
    state.watchers.shift().resolve([path]);
    await Promise.resolve();
    assert.equal(jobs.length, 1);
    await jobs.shift()(cx);
    assert.equal(view.note.text, path);
  }
  const watched = state.watches.length;
  cx.notify = () => {throw new Error("copy closed");};
  state.watchers.shift().resolve(["/notes/task.md"]);
  await assert.rejects(watch, {message:"copy closed"});
  assert.equal(state.watches.length, watched);
  assert.equal(jobs.length, 0);
});

test("watch errors keep the note readable and concurrent reads keep the latest result", async () => {
  const {view, cx, jobs} = setup({props:{form:"note", path:"/task.md"}});
  let finish;
  state.readResult = new Promise(resolve => {finish = resolve;});
  const first = jobs.shift()(cx);
  const watch = jobs.shift()(cx);
  state.watchers.shift().reject(new Error("Watch unavailable"));
  await watch;
  state.readResult = "Latest";
  click(byId(view.render(cx), "note-reload"), cx);
  await jobs.shift()(cx);
  finish("Stale");
  await first;
  assert.equal(view.note.text, "Latest");
  const rendered = view.render(cx);
  assert.ok(text(rendered).includes("Latest"));
  assert.ok(text(rendered).includes("Live reload unavailable: Watch unavailable"));
});

const backendPlan = overrides => ({kind:"task", name:"Demo", blockers:[],
  remove:[{tree:"clean", path:"/home/dev/demo/clean", uncommitted:0, unpushed:0, merged:true}],
  keep:[{tree:"dirty", reason:"uncommitted changes"}], close_tickets:["DEMO-12"], leave_tickets:["DEMO-13"],
  note_done:true, close_space:true, steps:["remove worktree clean"], ...overrides});

test("close card waits for backend dry-run and uses its removals, keep list, tickets and blockers", async () => {
  const {view, cx, jobs} = setup({props:{form:"done", task:"Demo", row:{children:[]}}, keepJobs:true});
  const args = [];
  view.cli = async values => {args.push(values); return JSON.stringify(backendPlan({blockers:["MR !7 is open"],
    remove:[...backendPlan().remove, {tree:"dirty-open", path:"/home/dev/demo/dirty-open", uncommitted:3, unpushed:0}]}));};
  let rendered = view.render(cx);
  assert.ok(text(rendered).includes("Checking close plan…"));
  assert.ok(text(rendered).includes("spinner.svg"));
  click(byId(rendered, "done"), cx);
  assert.equal(jobs.length, 1);
  await jobs.shift()(cx);
  assert.deepEqual(args, [["done", "Demo", "--dry-run", "--json"]]);
  rendered = view.render(cx);
  for (const value of ["MR !7 is open", "/home/dev/demo/clean", "dirty — uncommitted changes", "DEMO-12", "DEMO-13"])
    assert.ok(text(rendered).includes(value), value);
  assert.ok(text(rendered).includes("dirty-open · /home/dev/demo/dirty-open — WARNING: deletes 3 uncommitted file(s)"));
  assert.equal(byId(rendered, "done").attributes.opacity[0], 0.4);
  click(byId(rendered, "done"), cx);
  assert.equal(jobs.length, 0);
});

test("unknown dry-run flags quietly fall back; operational errors prevent acceptance", async () => {
  for (const [message, fallback] of [["error: unexpected argument '--dry-run' found", true],
    ["unknown flag: --dry-run", true], ["unknown option --json", true], ["GitLab unavailable", false], ["bad JSON", false]]) {
    const {view, cx, jobs} = setup({props:{form:"done", task:"Demo", row:{children:[]}}, keepJobs:true});
    view.cli = async () => {if (message === "bad JSON") return "not json"; throw new Error(message);};
    await jobs.shift()(cx);
    assert.equal(Boolean(view.error), !fallback);
    assert.equal(view.planLoading, false);
    assert.equal(byId(view.render(cx), "done").attributes.opacity[0], fallback ? 1 : 0.4);
  }
});

test("merged metadata offers explicit worktree removal without an MR child", () => {
  const tree = {id:"tree", kind:"tree", tree:"merged", task:"Demo", mr_state:"merged"};
  const task = {id:"task", kind:"task", task:"Demo", children:[tree]};
  const {view, cx, jobs} = setup({data:{version:2, rows:[task]}});
  view.showDetails(task, cx);
  const item = view.detailItems(task).find(item => item.type === "tree");
  view.selected = item.id;
  const rendered = view.render(cx);
  assert.ok(text(byId(rendered, item.id)).includes("merged"));
  assert.equal(byId(rendered, "section-cleanup"), undefined);
  assert.ok(byId(rendered, `${item.id}/shell`));
  view.removeTree(item.row, item.mr);
  assert.equal(state.overlays.at(-1).props.form, "remove-tree");
  assert.equal(jobs.length, 0);
});

test("Cleanup offers bulk removal for task-owned trees and confirms backend plans before done --merged", async () => {
  const tree = {id:"tree", kind:"tree", tree:"clean", cwd:"/home/dev/demo/clean", merged:true};
  const {view, cx, jobs} = setup({data:{version:2, rows:[{id:"task", kind:"task", children:[tree, {...tree}]},
    {id:"closed-ticket", kind:"ticket", label:"Old ticket", state:"Closed"}]}});
  const rendered = view.render(cx);
  const header = byId(rendered, "section-cleanup");
  assert.ok(byId(header, "remove-merged"));
  click(byId(header, "remove-merged"), cx);
  assert.equal(jobs.length, 0);
  const spec = state.overlays.at(-1);
  assert.equal(spec.modal, true);
  assert.equal(spec.props.form, "remove-merged");
  assert.equal(spec.props.trees.length, 1);
  const dialog = setup({props:{...spec.props, overlay:"bulk"}, keepJobs:true});
  const args = [];
  dialog.view.cli = async values => {args.push(values); return values.includes("--dry-run")
    ? JSON.stringify(backendPlan({kind:"trees", note_done:false, close_space:false})) : "Removed";};
  let modal = dialog.view.render(dialog.cx);
  assert.ok(text(modal).includes("Checking worktrees…"));
  click(byId(modal, "confirm-remove-merged"), dialog.cx);
  assert.equal(dialog.jobs.length, 1);
  await dialog.jobs.shift()(dialog.cx);
  modal = dialog.view.render(dialog.cx);
  for (const value of ["clean", "/home/dev/demo/clean", "dirty — uncommitted changes", "Remove 1 worktrees"])
    assert.ok(text(modal).includes(value), value);
  click(byId(modal, "confirm-remove-merged"), dialog.cx);
  await dialog.jobs.shift()(dialog.cx);
  assert.deepEqual(args, [["done", "--merged", "--dry-run", "--json"], ["done", "--merged", "--yes"]]);
  assert.ok(state.calls.some(([command, id]) => command === "closeOverlay" && id === "bulk"));
});

test("bulk fallback keeps dirty and unmerged trees, handles no candidates and backend blockers", async () => {
  const trees = [{kind:"tree", tree:"clean", merged:true}, {kind:"tree", tree:"dirty", merged:true, body:"+2"},
    {kind:"tree", tree:"ahead", merged:true, body:"↑3"}, {kind:"tree", tree:"unmerged"}];
  for (const mode of ["old", "blocked", "empty", "error"]) {
    const {view, cx, jobs} = setup({props:{form:"remove-merged", trees}, keepJobs:true});
    view.cli = async () => {
      if (mode === "old") throw new Error("unknown option --dry-run");
      if (mode === "error") throw new Error("Git unavailable");
      return JSON.stringify(backendPlan({kind:"trees", remove:[], blockers:mode === "blocked" ? ["Worktree locked"] : []}));
    };
    await jobs.shift()(cx);
    const rendered = view.render(cx);
    if (mode === "old") {
      assert.equal(view.error, null);
      for (const value of ["dirty — uncommitted changes", "ahead — unpushed commits", "unmerged — not merged"])
        assert.ok(text(rendered).includes(value));
      assert.equal(view.bulkPlan.remove.length, 1);
    } else {
      assert.equal(byId(rendered, "confirm-remove-merged").attributes.opacity[0], 0.4);
      click(byId(rendered, "confirm-remove-merged"), cx);
      assert.equal(jobs.length, 0);
    }
  }
  const {view, cx} = setup({data:{rows:[{kind:"tree", id:"tree", merged:false}]}});
  assert.equal(byId(view.render(cx), "remove-merged"), undefined);
});

async function loadedNote(source, extra = {}) {
  const context = setup({props:{form:"note", path:"/home/dev/notes/Demo.md", title:"Demo", overlay:"note", ...extra}});
  state.files = new Map([["/home/dev/notes/Demo.md", source]]);
  await context.jobs.shift()(context.cx);
  context.jobs.length = 0;
  return context;
}

test("note properties show only human metadata, tickets link externally, and editor holds the whole file", async () => {
  const source = "---\nstate: active\ntags: [demo, example]\ncreated: 2026-01-01\ntickets: [DEMO-12]\nsessions:\n  - machine-session-secret\nagent: machine-agent-secret\n---\n# Heading\n\nRead [docs](https://example.com).\n\n```js\nconst demo = 1;\n```\n![[diagram]]";
  const {view, cx, jobs, key} = await loadedNote(source, {tickets:[{key:"DEMO-12", url:"https://jira.example.com/browse/DEMO-12"}]});
  let rendered = view.render(cx);
  for (const value of ["active", "#demo", "#example", "2026-01-01", "DEMO-12", "Heading", "diagram"])
    assert.ok(text(rendered).includes(value));
  for (const value of ["machine-session-secret", "machine-agent-secret", "![[diagram]]"])
    assert.ok(!text(rendered).includes(value));
  assert.equal(byId(rendered, "note-ticket-DEMO-12").attributes.text_color[0], "accent");
  click(byId(rendered, "note-ticket-DEMO-12"), cx);
  await jobs.shift()(cx);
  assert.deepEqual(state.execs.at(-1), ["open", ["https://jira.example.com/browse/DEMO-12"]]);
  assert.ok(nodes(rendered).some(node => node.attributes.bg?.[0] === "background" && text(node).includes("const demo")));
  key("e");
  assert.equal(view.note.editing, true);
  assert.equal(view.note.editor.value(), source);
  assert.equal(view.note.editor.options.language, "markdown");
  assert.equal(view.note.editor.options.font_family, "Test Mono");
  view.note.editor.edit(source + "\nEdited", cx);
  rendered = view.render(cx);
  assert.ok(text(rendered).includes("Demo · Unsaved"));
  view.key({key:"s", modifiers:{platform:true}}, cx);
  assert.ok(text(view.render(cx)).includes("spinner.svg"));
  await jobs.shift()(cx);
  assert.deepEqual(state.writes, [{path:view.note.path, value:source + "\nEdited", expected:source}]);
  assert.equal(view.note.dirty, false);
  click(byId(view.render(cx), "note-done"), cx);
  await jobs.shift()(cx);
  assert.equal(view.note.editing, false);
  assert.ok(text(view.render(cx)).includes("Edited"));
});

test("note conflict offers Reload and Overwrite and keeps unrelated write errors visible", async () => {
  const {view, cx, jobs} = await loadedNote("Original");
  click(byId(view.render(cx), "note-edit"), cx);
  view.note.editor.edit("Local", cx);
  state.files.set(view.note.path, "External");
  click(byId(view.render(cx), "note-save"), cx);
  await jobs.shift()(cx);
  assert.equal(view.note.editor.value(), "Local");
  assert.ok(text(view.render(cx)).includes("Changed on disk"));
  assert.equal(state.files.get(view.note.path), "External");
  click(byId(view.render(cx), "note-conflict-reload"), cx);
  await jobs.shift()(cx);
  assert.equal(view.note.editor.value(), "External");
  assert.equal(view.note.dirty, false);
  view.note.editor.edit("New local", cx);
  state.files.set(view.note.path, "External again");
  click(byId(view.render(cx), "note-save"), cx);
  await jobs.shift()(cx);
  click(byId(view.render(cx), "note-overwrite"), cx);
  await jobs.shift()(cx);
  assert.deepEqual(state.writes.at(-1), {path:view.note.path, value:"New local", expected:"External again"});
  assert.equal(state.files.get(view.note.path), "New local");
  assert.equal(view.note.conflict, false);
  view.note.editor.edit("Another edit", cx);
  state.writeError = new Error("Permission denied");
  click(byId(view.render(cx), "note-save"), cx);
  await jobs.shift()(cx);
  assert.ok(text(view.render(cx)).includes("Permission denied"));
  assert.equal(view.note.dirty, true);
});

test("Escape and close ask about unsaved edits; save does not erase edits made during writing", async () => {
  const {view, cx, jobs, key} = await loadedNote("Original");
  key("e");
  view.note.editor.edit("Local", cx);
  key("escape");
  assert.ok(text(view.render(cx)).includes("Unsaved changes"));
  assert.deepEqual(state.calls, []);
  click(byId(view.render(cx), "note-keep-editing"), cx);
  assert.equal(view.note.ask, null);
  click(byId(view.render(cx), "note-close"), cx);
  assert.equal(view.note.ask, "close");
  click(byId(view.render(cx), "note-keep-editing"), cx);
  let finish;
  state.writeResult = new Promise(resolve => {finish = resolve;});
  view.key({key:"s", modifiers:{platform:true}}, cx);
  const pending = jobs.shift()(cx);
  view.note.editor.edit("Newer local", cx);
  finish(); await pending;
  assert.equal(view.note.dirty, true);
  assert.equal(view.note.source, "Local");
  key("escape");
  click(byId(view.render(cx), "note-discard"), cx);
  assert.equal(view.note.editing, false);
  await jobs.shift()(cx);
  key("e"); view.note.editor.edit("Edit again", cx);
  click(byId(view.render(cx), "note-close"), cx);
  click(byId(view.render(cx), "note-discard"), cx);
  assert.deepEqual(state.calls, [["closeOverlay", "note"]]);
});

test("note links navigate existing files in the same window and reject missing or unrelated schemes", async () => {
  const source = "[[Page|Alias]] [[Missing]] ![[drawing]] `![[literal]]`\n\n[Docs](https://example.com)";
  const {view, cx, jobs} = setup({props:{form:"note", path:"/home/dev/notes/Demo.md", title:"Demo"}});
  state.files = new Map([["/home/dev/notes/Demo.md", source], ["/home/dev/notes/Page.md", "# Another note"]]);
  await jobs.shift()(cx); jobs.length = 0;
  let rendered = view.render(cx);
  assert.ok(text(rendered).includes("Missing"));
  assert.ok(!text(rendered).includes("[[Missing]]"));
  assert.ok(text(rendered).includes("`![[literal]]`"));
  const link = nodes(rendered).find(node => node.attributes.on_link_click && text(node).includes("Alias"));
  link.attributes.on_link_click[0]("berbr-note:%2Fhome%2Fdev%2Fnotes%2FMissing.md", cx);
  link.attributes.on_link_click[0]("file:///home/dev/notes/Other.md", cx);
  assert.equal(jobs.length, 0);
  link.attributes.on_link_click[0]("berbr-note:%2Fhome%2Fdev%2Fnotes%2FPage.md", cx);
  await jobs.shift()(cx);
  rendered = view.render(cx);
  assert.equal(view.note.path, "/home/dev/notes/Page.md");
  assert.ok(text(rendered).includes("Another note"));
  assert.equal(state.overlays.length, 0);
  const markdown = nodes(rendered).find(node => node.attributes.on_link_click);
  markdown.attributes.on_link_click[0]("https://example.com", cx);
  await jobs.shift()(cx);
  assert.deepEqual(state.execs.at(-1), ["open", ["https://example.com"]]);
});

test("view watches never replace an editor buffer and resume on Done", async () => {
  const {view, cx, jobs, key} = setup({props:{form:"note", path:"/home/dev/notes/Demo.md"}});
  state.files = new Map([[view.note.path, "Original"]]);
  await jobs.shift()(cx);
  const watch = jobs.shift()(cx);
  key("e"); view.note.editor.edit("Local", cx);
  state.files.set(view.note.path, "External");
  state.watchers.shift().resolve([view.note.path]);
  await Promise.resolve();
  assert.equal(jobs.length, 0);
  assert.equal(view.note.editor.value(), "Local");
  key("escape"); click(byId(view.render(cx), "note-discard"), cx);
  await jobs.shift()(cx);
  assert.equal(view.note.text, "External");
  state.watchers.shift().reject(new Error("Stop watch"));
  await watch;
});

function sectionPanel() {
  const context = setup({data:{rows:[
    {id:"needs-task", kind:"task", title:"Demo needs", children:[{kind:"agent", terminal:"blocked"}]},
    {id:"running-task", kind:"task", title:"Demo running", children:[{kind:"agent", terminal:"working"}]},
    {id:"progress-task", kind:"task", title:"Demo progress"},
    {id:"idea-task", kind:"task", title:"Demo idea", state:"idea"},
    {id:"done-task", kind:"task", title:"Demo done", done:true},
    {kind:"header", label:"no task", children:[
      {id:"loose-ticket", kind:"ticket", target:"DEMO-101", label:"Demo loose", state:"New"},
      {id:"loose-tree", kind:"tree", tree:"demo-tree", label:"Demo tree"},
    ]},
    {kind:"header", label:"assigned to me in Jira", children:[
      {id:"assigned-ticket", kind:"ticket", target:"DEMO-102", label:"Demo assigned", state:"New"},
    ]},
  ]}});
  state.agents = [{address:"blocked", status:"blocked", seq:1}, {address:"working", status:"working", seq:1}];
  context.view.all = true;
  return context;
}

test("every section header toggles and persists, with the specified initial expansion", () => {
  const {view, cx} = sectionPanel();
  const defaults = new Map([["needs", true], ["running", true], ["progress", true], ["todo", true],
    ["cleanup", false], ["done", true]]);
  assert.equal(view.sections().length, defaults.size);
  for (const [id, expanded] of defaults) {
    let section = view.sections().find(section => section.id === id);
    assert.equal(section.expanded, expanded, id);
    let header = byId(view.render(cx), `section-${id}`);
    assert.ok(text(header).includes(`chevron-${expanded ? "down" : "right"}.svg`), id);
    assert.equal(text(header.nodes.at(-1)), ["todo", "progress"].includes(id) ? "2" : "1");
    view.handle.focused = false;
    click(header, cx);
    assert.equal(view.handle.focused, true);
    assert.equal(view.selected, `section-${id}`);
    assert.equal(view.sections().find(section => section.id === id).expanded, !expanded);
    assert.equal(JSON.parse(storage.get("berbr.collapsed")).includes(id), expanded);
    header = byId(view.render(cx), `section-${id}`);
    assert.equal(header.attributes.bg[0], "selected");
    assert.ok(text(header).includes(`chevron-${expanded ? "right" : "down"}.svg`));
    click(header, cx);
    assert.equal(view.sections().find(section => section.id === id).expanded, expanded);
  }
  view.all = false;
  assert.equal(byId(view.render(cx), "section-done"), undefined);
  view.all = true;
  assert.equal(view.sections().find(section => section.id === "done").expanded, true);
});

test("stored section ids migrate together, preserving every new id and removing unknowns", () => {
  const saved = ["needs", "running", "progress", "ideas", "done", "notInTask", "unsorted", "inbox", "unknown", "needs"];
  const expected = ["needs", "running", "progress", "todo", "done", "cleanup"];
  let {view} = setup({collapsed:saved});
  assert.deepEqual([...view.collapsed], expected);
  assert.deepEqual(JSON.parse(storage.get("berbr.collapsed")), expected);
  ({view} = setup({collapsed:expected}));
  assert.deepEqual([...view.collapsed], expected);
  ({view} = setup({collapsed:[]}));
  assert.deepEqual([...view.collapsed], []);
  ({view} = setup({collapsed:["inbox", "cleanup"]}));
  assert.deepEqual([...view.collapsed], ["cleanup"]);
  for (const [saved, expected] of [
    [["ideas"], ["todo"]], [["inbox"], []], [["todo", "ideas", "inbox"], ["todo"]],
  ]) {
    ({view} = setup({collapsed:saved}));
    assert.deepEqual([...view.collapsed], expected);
    assert.deepEqual(JSON.parse(storage.get("berbr.collapsed")), expected);
  }
});

test("Todo renders idea rings and assigned ticket icons together; hover Make task prefills the dialog", () => {
  const {view, cx} = sectionPanel();
  let rendered = view.render(cx);
  const list = byId(rendered, "berbr-tasks");
  const header = byId(list, "section-todo");
  const index = list.nodes.indexOf(header);
  assert.equal(text(header.nodes.at(-2)), "Todo");
  assert.equal(text(header.nodes.at(-1)), "2");
  assert.equal(list.nodes[index + 1].attributes.id[0], "task-idea-task");
  assert.equal(list.nodes[index + 2].attributes.id[0], "loose-assigned-ticket");
  assert.equal(list.nodes[index + 3].attributes.id[0], "section-cleanup");
  const idea = byId(list, "task-idea-task");
  assert.equal(idea.nodes[0].nodes[0].nodes[0].attributes.border[0], 1.5);
  const ticket = byId(list, "loose-assigned-ticket");
  assert.ok(ticket.nodes[0].asset.path.endsWith("file-text.svg"));
  assert.ok(text(ticket).includes("Assigned in Jira"));
  assert.ok(ticket.nodes.find(node => byId(node, "make-task-assigned-ticket")).attributes.invisible);
  ticket.attributes.on_hover[0](true, cx);
  rendered = view.render(cx);
  click(byId(rendered, "make-task-assigned-ticket"), cx);
  const props = state.overlays.at(-1).props;
  assert.equal(props.form, "new");
  assert.deepEqual(props.prefill, {title:"Demo assigned", ticket:"DEMO-102"});
  const dialog = setup({props}).view;
  assert.equal(dialog.source, "jira");
  assert.equal(dialog.ticket, "DEMO-102");
  assert.equal(dialog.inputs.title.value(), "Demo assigned");
});

test("open count includes ideas and excludes assigned tickets regardless of collapse or filter", () => {
  const idea = {id:"idea", kind:"task", title:"Demo idea", state:"idea"};
  const assigned = {kind:"header", label:"assigned to me in Jira", children:[
    {id:"ticket", kind:"ticket", target:"DEMO-1", label:"Demo ticket"},
  ]};
  const done = {id:"done", kind:"task", title:"Demo done", done:true};
  for (const collapsed of [[], ["todo"]]) {
    const {view, cx} = setup({data:{rows:[idea, assigned, done]}, collapsed});
    openFilters(view, cx);
    assert.ok(!text(view.render(cx)).includes("No open tasks"));
    assert.equal(text(byId(view.render(cx), "toggle-done")).trim(), "Show completed 1");
    view.data = {rows:[assigned, done]};
    assert.ok(text(view.render(cx)).includes("No open tasks"));
    view.filter = "Demo";
    assert.ok(!text(view.render(cx)).includes("No open tasks"));
    assert.equal(text(byId(view.render(cx), "toggle-done")).trim(), "Show completed 1");
  }
});

test("Todo keyboard navigation, filtering and jumps reveal both kinds of rows", () => {
  const {view, cx, key} = sectionPanel();
  view.project = "demo";
  view.collapsed.add("todo");
  view.selected = "section-todo";
  key("right");
  key("down");
  assert.equal(view.chosen().id, "idea-task");
  key("down");
  assert.equal(view.chosen().id, "assigned-ticket");
  view.collapsed.add("todo");
  for (const query of ["Demo idea", "DEMO-102"]) {
    view.filter = query;
    assert.equal(view.sections()[0].id, "todo");
    assert.equal(view.sections()[0].expanded, true);
    assert.equal(view.sections()[0].rows.length, 1);
    assert.ok(view.collapsed.has("todo"));
  }
  for (const [row, kind] of [["idea-task", "task"], ["assigned-ticket", "ticket"]]) {
    view.collapsed.add("todo");
    state.shared.set("berbr.jumpTarget", {project:"demo", row, kind});
    view.receiveJump(cx);
    assert.equal(view.collapsed.has("todo"), false);
    assert.equal(view.filter, "");
    assert.equal(view.expanded, row);
    assert.equal(view.selected, row);
    assert.ok(byId(view.render(cx), `${kind === "task" ? "task" : "loose"}-${row}`));
  }
});

test("arrows stop on collapsed headers; Enter toggles and Right or Left set expansion", () => {
  const {view, cx, key} = sectionPanel();
  const ids = view.sections().map(section => section.id);
  view.collapsed = new Set(ids);
  view.selected = null;
  view.render(cx);
  assert.deepEqual(view.rows().map(row => row.id), ids.map(id => `section-${id}`));
  assert.equal(view.selected, "section-needs");
  for (const id of ids.slice(1)) {key("down"); assert.equal(view.chosen().id, `section-${id}`);}
  key("down");
  assert.equal(view.chosen().id, "section-done");
  key("up");
  assert.equal(view.chosen().id, "section-cleanup");
  key("enter");
  assert.equal(view.collapsed.has("cleanup"), false);
  key("down");
  assert.equal(view.chosen().id, "loose-tree");
  key("up");
  key("left"); key("left");
  assert.equal(view.collapsed.has("cleanup"), true);
  key("right"); key("right");
  assert.equal(view.collapsed.has("cleanup"), false);
  assert.equal(view.selected, "section-cleanup");
  key("enter");
  assert.equal(view.collapsed.has("cleanup"), true);
  assert.equal(view.expanded, null);
  assert.deepEqual(state.calls, []);
  assert.deepEqual(state.execs, []);
});

test("collapsing a task's section hides its details and restores the persisted task expansion", () => {
  const {view, cx} = sectionPanel();
  const task = view.sections().find(section => section.id === "progress").rows[0];
  view.showDetails(task, cx);
  assert.ok(byId(view.render(cx), `${task.id}/action/menu`));
  click(byId(view.render(cx), "section-progress"), cx);
  assert.equal(view.expanded, task.id);
  assert.equal(JSON.parse(storage.get("berbr.expanded")), task.id);
  assert.equal(view.selected, "section-progress");
  assert.equal(view.rows().some(row => row.id === task.id || row.parent?.id === task.id), false);
  assert.equal(byId(view.render(cx), `task-${task.id}`), undefined);
  click(byId(view.render(cx), "section-progress"), cx);
  assert.ok(byId(view.render(cx), `${task.id}/action/menu`));
  assert.equal(view.expanded, task.id);
});

test("filtering expands all matching sections while retaining collapsed choices and attention counts", () => {
  const {view, cx} = sectionPanel();
  view.collapsed = new Set(view.sections().map(section => section.id));
  const before = [...view.collapsed];
  let rendered = view.render(cx);
  let needs = byId(rendered, "section-needs");
  assert.equal(needs.nodes.at(-1).attributes.text_color[0], "blocked");
  assert.equal(text(needs.nodes.at(-1)), "1");
  assert.equal(byId(rendered, "section-running").nodes.at(-1).attributes.text_color[0], "dim");
  view.filter = "demo";
  rendered = view.render(cx);
  assert.ok(view.sections().every(section => section.expanded));
  assert.deepEqual([...view.collapsed], before);
  for (const id of before) assert.ok(text(byId(rendered, `section-${id}`)).includes("chevron-down.svg"));
  needs = byId(rendered, "section-needs");
  assert.equal(needs.nodes.at(-1).attributes.text_color[0], "dim");
  assert.ok(byId(rendered, "task-needs-task"));
  view.filter = "";
  rendered = view.render(cx);
  assert.ok(view.sections().every(section => !section.expanded));
  assert.equal(byId(rendered, "task-needs-task"), undefined);
  assert.equal(byId(rendered, "section-needs").nodes.at(-1).attributes.text_color[0], "blocked");
});

test("the 20px monitor button is the only Go to space control and stops propagation", () => {
  const task = {id:"space-task", kind:"task", task:"Demo", space:"live", title:"Demo", note:"/notes/demo.md"};
  const {view, cx, jobs} = setup({data:{rows:[task]}, liveSpaces:[{id:"live"}]});
  const actions = view.detailItems(task).filter(item => item.type === "action").map(item => item.label);
  assert.deepEqual(actions, ["Note", "Task actions"]);
  const control = byId(view.render(cx), `task-space-${task.id}`);
  assert.equal(control.attributes.size[0], 20);
  assert.equal(control.attributes.tooltip[0], "Go to space");
  assert.equal(control.attributes.accessibility_label[0], "Go to space");
  assert.ok(text(control).includes("monitor.svg"));
  let stopped = 0;
  cx.stop_propagation = () => stopped++;
  click(control, cx);
  assert.equal(stopped, 1);
  assert.equal(view.expanded, null);
  assert.equal(jobs.length, 0);
  assert.deepEqual(state.calls, [["space.select", {id:"live"}]]);
  view.busy = true;
  click(byId(view.render(cx), `task-space-${task.id}`), cx);
  assert.equal(state.calls.length, 1);
  view.busy = false; state.spaces = [];
  assert.equal(byId(view.render(cx), `task-space-${task.id}`), undefined);
});

test("worktree terminal status appears once after the MR key, retaining other Git marks", () => {
  const {view} = setup({data:{rows:[]}});
  for (const [fields, mrState, expected] of [
    [{merged:true}, "merged", "merged"], [{}, "merged", "merged"],
    [{merged:true}, "opened", "merged"], [{mr_state:"merged"}, null, "merged"],
    [{}, "closed", "closed"], [{mr_state:"closed"}, "opened", "closed"],
  ]) {
    const mr = {kind:"mr", label:"!42 Demo change", state:mrState, url:"https://git.example.com/demo/merge_requests/42"};
    const row = {kind:"tree", tree:"demo-checkout", task:"Demo", body:"/home/dev/demo\n +2 ↑3 quiet 9d", children:[mr], ...fields};
    const line = view.detailRow(theme(), {id:"tree-detail", type:"tree", row, mr});
    const label = text(line);
    assert.equal((label.match(new RegExp(`\\b${expected}\\b`, "g")) ?? []).length, 1, label);
    assert.ok(label.indexOf("!42") < label.indexOf(expected), label);
    for (const mark of ["↑3", "9d"]) assert.ok(label.includes(mark));
    const marks = nodes(line).find(node => node.attributes.tooltip?.[0].startsWith("2 uncommitted"));
    assert.ok(!marks.attributes.tooltip[0].includes(expected));
  }
  const row = {kind:"tree", tree:"demo-checkout", merged:true};
  assert.ok(text(view.detailRow(theme(), {id:"no-mr", type:"tree", row})).includes("merged"));
});

test("working task summaries contain only activity, elapsed and extra agent count; signals remain in details", () => {
  for (const blocked of [false, true]) {
    const mr = {id:"mr", kind:"mr", label:"!42 Demo change", state:"opened", body:"ci✗", url:"https://git.example.com/demo/merge_requests/42"};
    const task = {id:"working-task", kind:"task", task:"Demo", title:"Demo task", children:[
      {id:"ticket", kind:"ticket", target:"DEMO-12", label:"DEMO-12 Demo ticket", state:"In review", url:"https://jira.example.com/browse/DEMO-12"},
      {id:"tree", kind:"tree", tree:"demo-checkout", task:"Demo", children:[mr, {id:"agent", kind:"agent", terminal:"first"}]},
      {id:"second-agent", kind:"agent", terminal:"second"},
      ...(blocked ? [{id:"blocked-agent", kind:"agent", terminal:"blocked"}] : []),
    ]};
    const {view, cx} = setup({data:{rows:[task]}, liveSpaces:[{id:"live", tabs:[{id:"tab", working_since:Date.now() - 120000}]}]});
    state.agents = [{address:"first", status:"working", seq:1, title:"Codex — Reading files"},
      {address:"second", status:"working", seq:9, title:"Codex — Reviewing demo", app:"codex", space:"live", tab:"tab"},
      ...(blocked ? [{address:"blocked", status:"blocked", seq:10}] : [])];
    let rendered = view.render(cx);
    const summary = text(byId(rendered, `task-${task.id}`));
    assert.ok(summary.includes("Reviewing demo 2m +1"), summary);
    for (const signal of ["DEMO-12", "in review", "!42", "CI failed", "Waiting for you"])
      assert.ok(!summary.includes(signal), signal);
    assert.equal(byId(rendered, `task-mr-${task.id}`), undefined);
    view.showDetails(task, cx);
    rendered = view.render(cx);
    for (const signal of ["Tickets without MR · 1", "!42", "CI failed"])
      assert.ok(text(rendered).includes(signal), signal);
  }
});

async function waitingPanel({screen, status} = {}) {
  const task = {id:"waiting-task", kind:"task", title:"Demo", children:[
    {id:"tree", kind:"tree", tree:"demo", children:[{id:"agent", kind:"agent", terminal:"terminal"}]}]};
  const panel = setup({data:{project:"demo", rows:[task]}});
  panel.view.project = "demo";
  state.agents = [{address:"address", pane:"terminal", status:"blocked", seq:1, title:"Choose a colour"}];
  const promptStatus = status ?? {state:"blocked", kind:"question", msg:"answer: Which colour?"};
  const promptScreen = screen ?? await readFile(new URL("fixtures/numbered-permission.txt", import.meta.url), "utf8");
  state.hcHandler = async args => ({code:0, stderr:"", stdout:args[0] === "get" ? JSON.stringify({status:promptStatus}) : args[0] === "read" ? promptScreen : ""});
  panel.timers.find(timer => timer.ms === 1000).fn(panel.cx);
  await panel.jobs.shift()(panel.cx);
  return {...panel, task, status:promptStatus, card:panel.view.waitingItems(task)[0]};
}

test("waiting cards render quiet prompts; keyboard 2 sends hc keys once and retains unanswered prompts", async () => {
  const {view, cx, jobs, key, card} = await waitingPanel();
  const rendered = view.render(cx), prompt = byId(rendered, card.id);
  assert.ok(text(prompt).includes("Which colour?"));
  assert.ok(!text(prompt).includes("answer:"));
  assert.ok(text(prompt).includes("2 Yes, and don't ask again"));
  assert.ok(view.rows().some(row => row.id === card.id));
  const question = nodes(prompt).find(node => node.attributes.max_h?.[0] === 49);
  assert.equal(question.attributes.text_color[0], "foreground");
  assert.equal(question.attributes.text_size[0], 12);
  view.selected = card.id;
  state.hcCalls = [];
  key("2");
  key("2");
  assert.equal(jobs.length, 1);
  click(byId(view.render(cx), `${card.id}/1`), cx);
  assert.equal(jobs.length, 1);
  await jobs.shift()(cx);
  assert.deepEqual(state.hcCalls, [["keys", "address", "2"], ["get", "address"]]);
  assert.ok(state.calls.some(call => call[0] === "sleep" && call[1] === 1000));
  assert.ok(text(byId(view.render(cx), card.id)).includes("Not answered — go to agent"));
  click(byId(view.render(cx), `${card.id}/focus`), cx);
  assert.deepEqual(state.calls.at(-1), ["agent.focus", {terminal:"address"}]);
  assert.deepEqual(state.execs, []);
});

test("Reply input submits literal text via hc send and clears the answered card", async () => {
  const {view, cx, jobs, key, card} = await waitingPanel();
  click(byId(view.render(cx), `${card.id}/reply`), cx);
  const entry = view.blockedReasons.get("address");
  entry.input.emit("focus", cx);
  entry.input.set_value("Use green; keep the label");
  key("2");
  assert.equal(jobs.length, 0);
  state.hcHandler = async args => ({code:0, stdout:args[0] === "get" ? JSON.stringify({status:{state:"working"}}) : "", stderr:""});
  state.hcCalls = [];
  entry.input.emit("submit", cx);
  await jobs.shift()(cx);
  assert.deepEqual(state.hcCalls, [["send", "address", "Use green; keep the label"], ["get", "address"]]);
  assert.equal(view.blockedReasons.has("address"), false);
  assert.equal(view.replyFocused, null);
});

test("waiting card handles no choices, failed sends, changed prompts and stale seq without sending", async () => {
  const {view, cx, jobs, card} = await waitingPanel({screen:"No numbered prompt"});
  assert.equal(byId(view.render(cx), `${card.id}/1`), undefined);
  view.answerAgent(card, "1", cx);
  assert.equal(jobs.length, 0);
  const entry = view.blockedReasons.get("address");
  view.replyTo(card, cx); entry.input.set_value("Try again");
  state.hcHandler = async () => ({code:1, stdout:"", stderr:"Terminal unavailable"});
  view.answerAgent(card, "Try again", cx, true);
  await jobs.shift()(cx);
  assert.ok(text(byId(view.render(cx), card.id)).includes("Terminal unavailable"));
  assert.equal(entry.busy, false);
  state.agents[0].seq++;
  state.hcCalls = [];
  view.answerAgent(card, "Try again", cx, true);
  assert.deepEqual(state.hcCalls, []);
  entry.seq++;
  state.hcHandler = async args => ({code:0, stderr:"", stdout:args[0] === "get"
    ? JSON.stringify({status:{state:"blocked", kind:"question", msg:"answer: New question?"}}) : "1. New answer\n2. Other answer"});
  view.answerAgent(card, "Try again", cx, true);
  await jobs.shift()(cx);
  assert.equal(entry.question, "New question?");
  assert.equal(entry.choices[0].label, "New answer");
  assert.equal(entry.feedback, null);
});

test("blocked fetches stay outside render and refresh can reload the same seq", async () => {
  const {view, cx, jobs, timers} = await waitingPanel();
  state.hcCalls = [];
  view.render(cx); view.render(cx);
  assert.deepEqual(state.hcCalls, []);
  assert.equal(jobs.length, 0);
  timers.find(timer => timer.ms === 1000).fn(cx);
  assert.equal(jobs.length, 0);
  view.syncBlocked(view.liveState().rows, cx, true);
  await jobs.shift()(cx);
  assert.deepEqual(state.hcCalls, [["get", "address"], ["read", "address"]]);
});

test("v3 MR action reasons, ready state and diff render while v2 labels stay unchanged", () => {
  for (const [fields, expected, tone] of [[{ci:"failed"}, "CI failed", "blocked"], [{conflict:true}, "conflict", "blocked"],
    [{unresolved:2}, "2 threads", "blocked"], [{ready:true}, "ready to merge", "accent"], [{draft:true}, "draft", "dim"],
    [{ci:"running"}, "CI running", "working"]]) {
    const mr = {id:"mr", kind:"mr", label:"!123 Demo", state:"opened", ci:"success", conflict:false, unresolved:0, draft:false, ready:false, ...fields};
    const tree = {id:"tree", kind:"tree", task:"Demo", label:"Demo tree", diff:{adds:214, dels:38, files:3}, children:[mr]};
    const task = {id:"task", kind:"task", title:"Demo", children:[tree]};
    const {view, cx} = setup({data:{version:3, rows:[task]}});
    if (tone === "blocked") assert.equal(view.sections().find(section => section.id === "needs").rows[0], task);
    if (fields.ready || tone === "blocked") {
      const summary = byId(view.render(cx), "task-task");
      assert.ok(text(summary).includes("!123"));
      assert.ok(text(summary).includes(expected));
    }
    view.showDetails(task, cx);
    const item = view.detailItems(task).find(item => item.type === "tree");
    const line = byId(view.render(cx), item.id);
    assert.ok(text(line).includes(expected));
    assert.ok(nodes(line).some(node => node.nodes.includes(expected) && node.attributes.text_color?.[0] === tone));
    assert.ok(text(line).includes("+214 −38"));
    assert.ok(nodes(line).some(node => node.nodes.includes("+214") && node.attributes.text_color?.[0] === "ansi2"));
    tree.diff = {adds:0, dels:0};
    assert.ok(!text(byId(view.render(cx), item.id)).includes("+0"));
  }
  const mr = {id:"mr", kind:"mr", label:"!123 Demo", state:"opened", body:"ci✗"};
  const task = {id:"task", kind:"task", children:[mr]};
  const {view, cx} = setup({data:{version:2, rows:[task]}});
  assert.equal(view.sections()[0].id, "progress");
  assert.ok(text(byId(view.render(cx), "task-task")).includes("CI failed"));
});

test("nested agent groups share 28px rows and quiet text without border guides; only blocked marks breathe", () => {
  const agent = {id:"agent", kind:"agent", terminal:"a"};
  const task = {id:"task", kind:"task", children:[{id:"tree", kind:"tree", children:[agent]}, {...agent, id:"main", terminal:"b"}]};
  const {view, cx} = setup({data:{rows:[task]}});
  state.agents = [{address:"a", status:"blocked", seq:1}, {address:"b", status:"idle", seq:1}];
  view.showDetails(task, cx);
  const rendered = view.render(cx), items = view.detailItems(task);
  assert.equal(byId(rendered, items.find(item => item.type === "tree").id).attributes.h[0], 28);
  for (const item of items.filter(item => item.type === "agent")) {
    const line = byId(rendered, item.id);
    assert.equal(line.attributes.h[0], 28);
    assert.equal(line.attributes.text_color[0], "muted");
    const wrapper = nodes(rendered).find(node => node.nodes.includes(line));
    assert.ok(wrapper);
    assert.equal(wrapper.attributes.border_l_1, undefined);
  }
  for (const node of nodes(rendered).filter(node => node.attributes.loop)) {
    assert.equal(node.nodes[0].attributes.bg[0], "blocked");
    assert.deepEqual(node.attributes.loop, ["opacity", {from:0.45, to:1, period:1200}]);
  }
  assert.ok(items.find(item => item.type === "main").groupStart);
});

test("cmd-k opens a centered dialog; task/tree/MR jumps reveal the section, expand the task and focus the selected row", () => {
  const mr = {id:"mr", kind:"mr", label:"!123 Demo MR", state:"opened", url:"https://example.com/123"};
  const tree = {id:"tree", kind:"tree", branch:"feature/button", children:[mr]};
  const task = {id:"task", kind:"task", title:"Demo refactor", children:[tree]};
  const data = {project:"demo", rows:[task], projects:[{name:"demo"}, {name:"other"}]};
  for (const kind of ["task", "tree", "mr"]) {
    const panel = setup({data}); panel.view.project = "demo";
    panel.view.collapsed.add("progress");
    panel.view.key({key:"k", keystroke:"cmd-k", modifiers:{platform:true}}, panel.cx);
    const spec = state.overlays.at(-1);
    assert.equal(spec.kind, "dialog"); assert.equal(spec.props.form, "jump");
    assert.equal(spec.width, 560);
    assert.equal(spec.height, 0.6);
    assert.equal(spec.at, undefined);
    const popup = setup({props:{...spec.props, overlay:"jump"}});
    popup.view.inputs.search.set_value(kind === "task" ? "dm rfct" : kind === "tree" ? "btn" : "123");
    popup.view.inputs.search.emit("change", popup.cx);
    assert.ok(text(popup.view.render(popup.cx)).includes(kind === "task" ? "Demo refactor" : kind === "tree" ? "Worktree" : "!123 Demo MR"));
    const target = popup.view.jumpMatches().findIndex(item => item.kind === kind);
    for (let index = 0; index < target; index++) popup.key("down");
    popup.view.inputs.search.emit("submit", popup.cx);
    state.props = {};
    panel.view.handle.focused = false;
    panel.view.receiveJump(panel.cx);
    assert.equal(panel.view.expanded, "task");
    assert.equal(panel.view.selected, kind === "task" ? "task" : panel.view.detailItems(task).find(item => item.row?.id === "tree").id);
    assert.equal(panel.view.collapsed.has("progress"), false);
    assert.equal(panel.view.handle.is_focused(), true);
    const rendered = panel.view.render(panel.cx);
    assert.ok(byId(rendered, "berbr-tasks").attributes.overflow_y_scrollbar);
    assert.ok(byId(rendered, kind === "task" ? "task-task" : panel.view.selected));
    assert.ok(!state.calls.some(call => call[0] === "scroll"));
    assert.deepEqual(state.execs, []);
  }
});

test("a project chosen in the picker switches the panel outside render", async () => {
  const {view, cx} = setup();
  state.shared.set("berbr.project", "other");
  // As in Herdr.app: spawn runs its body at once, and notifying while rendering throws.
  let rendering = false;
  const started = [];
  const real = {...cx, notify() { if (rendering) throw new Error("notify during render"); },
    spawn: fn => { started.push(fn(real)); }};
  real.sleep = async () => { await new Promise(resolve => setTimeout(resolve, 0)); };
  rendering = true;
  view.render(real);
  rendering = false;
  assert.equal(started.length, 1);
  await started.shift();
  assert.equal(view.project, "other");
  assert.ok(state.execs.some(([, args]) => args.includes("app-snapshot") && args[args.indexOf("--project") + 1] === "other"),
    "the switch loads the new project itself, not on the next 30-second refresh");
});

test("choosing a project mid-load starts it at once and drops the old project's snapshot", async () => {
  const {view, cx, jobs} = setup();
  const pending = [];
  state.execHandler = (_program, args) => new Promise(resolve => pending.push({project:args[args.indexOf("--project") + 1], resolve}));
  view.project = "demo";
  view.refresh(cx);
  const old = jobs.shift()(cx);
  assert.equal(view.loading, true);
  state.shared.set("berbr.project", "other");
  view.render(cx);
  await jobs.shift()(cx);
  const next = jobs.shift()(cx);
  assert.deepEqual(pending.map(run => run.project), ["demo", "other"]);
  const reply = project => ({code:0, stderr:"", stdout:JSON.stringify({project, rows:[], projects:[{name:"demo"}, {name:"other"}]})});
  pending[1].resolve(reply("other"));
  await next;
  assert.equal(view.data.project, "other");
  pending[0].resolve(reply("demo"));
  await old;
  assert.equal(view.project, "other");
  assert.equal(view.data.project, "other");
  assert.equal(state.shared.get("berbr.project"), "other");
});

test("switching back shows the project's last snapshot at once, then the fresh one", async () => {
  const {view, cx, jobs} = setup();
  const pending = [];
  state.execHandler = (_program, args) => new Promise(resolve => pending.push({project:args[args.indexOf("--project") + 1], resolve}));
  const reply = (project, title) => ({code:0, stderr:"",
    stdout:JSON.stringify({project, rows:[{kind:"task", id:`task:${title}`, task:title, title}], projects:[{name:"demo"}, {name:"other"}]})});
  view.project = "demo";
  view.refresh(cx);
  const first = jobs.shift()(cx);
  pending.shift().resolve(reply("demo", "old"));
  await first;
  jobs.length = 0;
  state.shared.set("berbr.project", "other");
  view.switchProject("other", cx);
  assert.equal(view.data, null, "never shown yet: nothing to show");
  const other = jobs.shift()(cx);
  pending.shift().resolve(reply("other", "theirs"));
  await other;
  jobs.length = 0;
  state.shared.set("berbr.project", "demo");
  view.switchProject("demo", cx);
  assert.equal(view.project, "demo");
  assert.equal(view.data.rows[0].title, "old", "the last snapshot, without waiting");
  const fresh = jobs.shift()(cx);
  pending.shift().resolve(reply("demo", "new"));
  await fresh;
  assert.equal(view.data.rows[0].title, "new");
});

test("jump opens loose links, focuses agents, switches projects and closes on Escape", async () => {
  const data = {project:"demo", rows:[{kind:"ticket", id:"ticket", target:"DEMO-12", url:"https://example.com/ticket"},
    {kind:"mr", id:"mr", label:"!123", url:"https://example.com/mr"}, {kind:"agent", id:"agent", terminal:"terminal"}], projects:[{name:"other"}]};
  for (const kind of ["ticket", "mr", "agent", "project"]) {
    const {view, cx, jobs, key} = setup({props:{form:"jump", project:"demo", snapshot:data, overlay:"jump"}});
    const item = view.jumpMatches().find(item => item.kind === kind);
    view.chooseJump(cx, item);
    if (["ticket", "mr"].includes(kind)) {
      await jobs.shift()(cx);
      assert.deepEqual(state.execs, [["open", [item.row.url]]]);
    } else if (kind === "agent") assert.ok(state.calls.some(call => call[0] === "agent.focus" && call[1].terminal === "terminal"));
    else assert.equal(state.shared.get("berbr.project"), "other");
    key("escape");
    assert.deepEqual(state.calls.at(-1), ["closeOverlay", "jump"]);
  }
});

test("an in-flight answer survives a newer seq and keeps same-message feedback after the deferred check", async () => {
  const {view, cx, jobs, card} = await waitingPanel();
  let finishDelay, started;
  const sleeping = new Promise(resolve => {started = resolve;});
  cx.sleep = () => new Promise(resolve => {finishDelay = resolve; started();});
  view.answerAgent(card, "2", cx);
  const pending = jobs.shift()(cx);
  await sleeping;
  state.agents[0].seq++;
  view.syncBlocked(view.liveState().rows, cx);
  assert.equal(jobs.length, 0);
  finishDelay();
  await pending;
  const entry = view.blockedReasons.get("address");
  assert.equal(entry.seq, 2);
  assert.equal(entry.feedback, "Not answered — go to agent");
  view.syncBlocked(view.liveState().rows, cx);
  assert.equal(jobs.length, 0);
});

test("MR jumps reveal history rows and merged labels remain dim despite stale v3 flags", () => {
  const mr = {id:"history", kind:"mr", state:"merged", ready:true, ci:"failed", label:"!123 Demo"};
  const task = {id:"task", kind:"task", children:[mr]};
  const {view, cx} = setup({data:{project:"demo", rows:[task]}});
  view.project = "demo";
  state.shared.set("berbr.jumpTarget", {project:"demo", task:"task", row:"history", kind:"mr"});
  view.receiveJump(cx);
  assert.ok(view.history.has("task"));
  assert.equal(view.chosen().row.id, "history");
  assert.equal(view.mrState(theme(), mr).attributes.text_color[0], "dim");
});

test("jumping to a subtask reveals its row inside the containing task without opening its note", () => {
  const child = {kind:"task", id:"child", title:"Demo child", note:"/home/dev/demo/child.md"};
  const task = {kind:"task", id:"task", title:"Demo parent", children:[child]};
  const data = {project:"demo", rows:[task]};
  const panel = setup({data}); panel.view.project = "demo";
  const popup = setup({props:{form:"jump", project:"demo", snapshot:data, overlay:"jump"}});
  popup.view.chooseJump(popup.cx, popup.view.jumpMatches().find(item => item.row?.id === "child"));
  state.props = {};
  panel.view.receiveJump(panel.cx);
  assert.equal(panel.view.expanded, "task");
  assert.equal(panel.view.chosen().row.id, "child");
  assert.deepEqual(state.overlays, []);
  assert.deepEqual(state.execs, []);
});

test("worktree names truncate beside fixed diff counts while MR status wraps below", () => {
  const {view} = setup({data:{rows:[]}});
  for (const [state, fields, flag] of [["opened", {ci:"running"}, "CI running"],
    ["opened", {ready:true}, "ready to merge"], ["merged", {}, "merged"]]) {
    const mr = {kind:"mr", label:"!12345 Demo change", state, ...fields};
    const row = {kind:"tree", label:"demo-config-folder-with-a-long-name", task:"Demo", diff:{adds:468, dels:63}};
    const line = byId(view.detailRow(theme(), {id:"tree-priority", type:"tree", row, mr}), "tree-priority");
    const heading = byId(line, "tree-priority/heading"), name = byId(line, "tree-priority/name"), right = byId(line, "tree-priority/metadata");
    const link = byId(line, "tree-priority/mr"), iid = link.nodes.find(node => text(node) === "!12345");
    assert.equal(byId(line, "tree-priority/ci"), undefined);
    const flagText = link.nodes.find(node => nodes(node).some(child => child.attributes.accessibility_label?.[0]?.startsWith(flag)));
    const diff = byId(heading, "tree-priority/diff");
    assert.equal(text(diff), "+468 −63");
    assert.ok(!text(right).includes("+468"));
    assert.ok(iid.attributes.flex_none);
    assert.equal(iid.attributes.truncate, undefined);
    assert.ok(diff.attributes.flex_none);
    assert.ok(diff.nodes.every(node => node.attributes.flex_none && !node.attributes.truncate));
    assert.ok(flagText.attributes.flex_none);
    assert.equal(flagText.attributes.truncate, undefined);
    assert.equal(flagText.attributes.w, undefined);
    assert.equal(right.attributes.min_w[0], 0);
    assert.equal(right.attributes.max_w, undefined);
    assert.ok(line.attributes.flex_col);
    assert.ok(line.nodes.indexOf(heading) < line.nodes.indexOf(right));
    assert.ok(!text(heading).includes("!12345"));
    assert.ok(!text(right).includes(row.label));
    assert.ok(right.attributes.flex_wrap);
    assert.equal(right.attributes.overflow_hidden, undefined);
    assert.equal(link.attributes.overflow_hidden, undefined);
    assert.ok(link.attributes.flex_wrap);
    assert.ok(flagText.attributes.flex_wrap);
    assert.equal(diff.attributes.flex_wrap, undefined);
    assert.ok(line.attributes.h_auto);
    assert.equal(line.attributes.min_h[0], 28);
    assert.ok(right.attributes.tooltip[0].includes(flag));
    assert.ok(heading.nodes.at(-1).attributes.flex_none);
    assert.ok(name.attributes.truncate);
    assert.equal(name.attributes.min_w[0], 0);
    assert.ok(heading.nodes.find(node => node.nodes.includes(name)).attributes.flex_1);
  }
  // A worktree without an MR says nothing about it: the absence needs no row.
  const line = byId(view.detailRow(theme(), {id:"tree-no-mr", type:"tree", row:{kind:"tree", label:"Demo tree"}}), "tree-no-mr");
  assert.equal(byId(line, "tree-no-mr/metadata"), undefined);
  assert.ok(!text(line).includes("no MR"));
});

test("Open MRs and History keep iid and state fixed while the separate title truncates", () => {
  const {view} = setup({data:{rows:[]}});
  for (const [historical, state, fields, flag] of [[false, "opened", {ci:"running"}, "CI running"],
    [false, "opened", {ready:true}, "ready to merge"], [true, "merged", {}, "merged"], [true, "closed", {}, "closed"]]) {
    const row = {kind:"mr", label:"!12345 Demo change with a long title", state, ...fields};
    const rendered = view.detailRow(theme(), {id:"mr-fixed", type:"mr", row, historical, tickets:[]});
    const link = byId(rendered, "mr-fixed/mr");
    const iid = link.nodes.find(node => text(node) === "!12345");
    const title = link.nodes.find(node => text(node) === "Demo change with a long title");
    assert.equal(byId(rendered, "mr-fixed/ci"), undefined);
    const status = link.nodes.find(node => nodes(node).some(child => child.attributes.accessibility_label?.[0]?.startsWith(flag)));
    for (const node of [iid, status]) {
      assert.ok(node.attributes.flex_none);
      assert.equal(node.attributes.truncate, undefined);
    }
    assert.ok(title.attributes.flex_1);
    assert.equal(title.attributes.min_w[0], 0);
    assert.ok(title.attributes.truncate);
  }
});

test("agent name and status truncate within their budgets with full tooltips", () => {
  const {view} = setup({data:{rows:[]}});
  for (const [status, label] of [["blocked", "Waiting for you"], ["done", "finished"], [null, "stopped"]]) {
    const live = status ? {address:"demo", status, title:"Demo agent with a long name"} : null;
    const rendered = view.detailRow(theme(), {id:"agent-fixed", type:"agent", row:{label:"Demo stopped agent"}, live, status});
    const line = byId(rendered, "agent-fixed"), name = line.nodes[1], right = line.nodes[2];
    const statusText = right.nodes.find(node => text(node) === label);
    assert.equal(right.attributes.max_w[0], "50%");
    assert.equal(right.attributes.min_w[0], 0);
    assert.ok(statusText.attributes.truncate);
    assert.equal(statusText.attributes.tooltip[0], label);
    assert.ok(name.attributes.flex_1);
    assert.equal(name.attributes.min_w[0], 0);
    assert.ok(name.attributes.truncate);
  }
});

test("uncommitted files keep a 6px warning dot beside the worktree name, with singular and plural tooltips", () => {
  const {view} = setup({data:{rows:[]}});
  for (const count of [0, 1, 2]) for (const diff of [null, {adds:376, dels:38, files:4}]) {
    const mr = {kind:"mr", label:"!12345 Demo change", state:"merged"};
    const row = {kind:"tree", tree:"demo", body:`/home/dev/demo\n +${count} ↑3`, diff};
    const rendered = view.detailRow(theme(), {id:"dirty-tree", type:"tree", row, mr});
    const right = byId(rendered, "dirty-tree/metadata");
    const tooltip = `${count} uncommitted ${count === 1 ? "file" : "files"}`;
    const dot = nodes(byId(rendered, "dirty-tree/heading")).find(node => node.attributes.tooltip?.[0] === tooltip);
    assert.equal(Boolean(dot), count > 0);
    assert.ok(!nodes(right).some(node => node.attributes.tooltip?.[0] === tooltip));
    assert.ok(!nodes(right).some(node => node.nodes.includes(`+${count}`)));
    assert.ok(text(right).includes("↑3"));
    if (!count) continue;
    assert.equal(dot.attributes.size[0], 6);
    assert.equal(dot.attributes.bg[0], "working");
    assert.equal(dot.attributes.accessibility_label[0], tooltip);
    assert.ok(dot.attributes.flex_none);
    if (diff) assert.equal(text(byId(rendered, "dirty-tree/diff")), "+376 −38");
  }
});

test("loose and Cleanup worktree marks spell out uncommitted counts without a plus sign", () => {
  const {view} = setup({data:{rows:[]}});
  for (const count of [1, 2]) {
    const row = {kind:"tree", tree:"demo", body:`/home/dev/demo\n +${count} ↑3`};
    const summary = view.looseContent(theme(), row, "worktree left");
    const detail = view.detailRow(theme(), {id:"loose-dirty", type:"tree", row, loose:true});
    for (const rendered of [summary, detail]) {
      assert.ok(text(rendered).includes(`${count} uncommitted`));
      assert.ok(!text(rendered).includes(`+${count}`));
      assert.ok(text(rendered).includes("↑3"));
      const mark = nodes(rendered).find(node => node.nodes.includes(`${count} uncommitted`));
      assert.equal(mark.attributes.text_color[0], "working");
      assert.ok(!nodes(rendered).some(node => node.attributes.size?.[0] === 6));
    }
  }
});

test("spaces named by title or old id suppress Start work and focus the matching space", () => {
  for (const name of [" demo-4 ", " проверка PARSER "]) {
    const task = {kind:"task", id:"demo", task:"demo-4", title:"Проверка Parser", children:[]};
    const {view, cx, key} = setup({data:{rows:[task]}, liveSpaces:[{id:"existing-space", name, tabs:[]}]});
    assert.ok(!view.detailItems(task).some(item => item.label === "Start work"));
    key("enter");
    assert.deepEqual(state.calls, [["space.select", {id:"existing-space"}]]);
    const control = byId(view.render(cx), "task-space-demo");
    assert.ok(control);
    state.calls.length = 0;
    click(control, cx);
    assert.deepEqual(state.calls, [["space.select", {id:"existing-space"}]]);
  }
});

test("right click selects task, detail and loose rows without expanding or running actions", () => {
  const tree = {id:"tree", kind:"tree", tree:"demo-tree", task:"demo", cwd:"/home/dev/demo"};
  const agent = {id:"agent", kind:"agent", terminal:"pane"};
  const mr = {id:"mr", kind:"mr", state:"opened", url:"https://gitlab.example/demo/-/merge_requests/1"};
  const ticket = {id:"ticket", kind:"ticket", target:"DEMO-1", url:"https://jira.example/browse/DEMO-1"};
  const task = {id:"task", kind:"task", task:"demo", title:"Demo", children:[tree, agent, mr, ticket]};
  const {view, cx, jobs} = setup({data:{rows:[task]}});
  const right = node => {
    assert.equal(node.attributes.on_mouse_down[0], "right");
    node.attributes.on_mouse_down[1]({}, cx);
  };
  right(view.taskRow(theme(), task));
  assert.equal(view.selected, "task");
  assert.equal(view.expanded, null);
  assert.equal(state.overlays.at(-1).kind, "popup");
  assert.equal(state.overlays.at(-1).at, "pointer");
  assert.equal(state.overlays.at(-1).width, 220);
  assert.equal(state.overlays.at(-1).height, undefined);
  assert.equal(state.overlays.at(-1).props.form, "menu");
  view.showDetails(task, cx);
  for (const row of [tree, agent, mr]) {
    const item = view.detailItems(task).find(item => item.row === row);
    right(byId(view.detailRow(theme(), item), item.id));
    assert.equal(view.selected, item.id);
    assert.equal(state.overlays.at(-1).props.row, row);
  }
  for (const row of [tree, agent, mr, ticket]) {
    right(view.looseRow(theme(), row, "cleanup"));
    assert.equal(state.overlays.at(-1).props.row, row);
  }
  // Ticket attributes are inline links, rather than navigable detail wrappers.
  right(view.externalLink(theme(), "inline-ticket", ticket));
  view.render(cx);
  assert.equal(view.selected, ticket.id);
  assert.equal(view.chosen(), ticket);
  assert.deepEqual(state.calls, []);
  assert.deepEqual(state.execs, []);
  assert.deepEqual(state.hcCalls, []);
  assert.equal(jobs.length, 0);
});

test("headers and plain detail rows never open a menu", () => {
  const {view, cx} = setup();
  for (const item of [{kind:"header", id:"header"}, {kind:"section", id:"section"},
    {kind:"detail", type:"main", id:"main"}, {kind:"detail", type:"action", id:"action"}]) {
    view.openRowMenu(item, cx);
    if (item.kind === "detail") assert.equal(view.innerRow(theme(), item).attributes.on_mouse_down, undefined);
  }
  assert.deepEqual(state.overlays, []);
});

test("Shift F10 and context-menu keys open the selected row menu outside text inputs", () => {
  const task = {id:"task", kind:"task", task:"demo", title:"Demo"};
  const {view, cx} = setup({data:{rows:[task]}});
  for (const event of [{key:"f10", keystroke:"shift-f10"}, {key:"contextmenu"}, {key:"menu"}, {key:"apps"}]) {
    view.key(event, cx);
    assert.equal(state.overlays.at(-1).props.row, task);
  }
  assert.equal(state.overlays.length, 4);
  view.searchFocused = true;
  view.key({key:"f10", keystroke:"shift-f10"}, cx);
  assert.equal(state.overlays.length, 4);
});

test("menu arrows wrap, Enter dispatches the highlighted item, and Escape only closes", () => {
  const row = {kind:"agent", terminal:"pane"};
  const {view, cx, key, jobs} = setup({props:{form:"menu", row, overlay:"menu"}});
  key("up");
  assert.equal(view.menuIndex, 2);
  assert.ok(byId(view.render(cx), "menu-stop-agent").attributes.bg);
  key("down"); assert.equal(view.menuIndex, 0);
  key("down"); key("down"); key("enter");
  assert.equal(state.overlays.at(-1).props.form, "stop-agent");
  assert.deepEqual(state.hcCalls, []);
  assert.equal(jobs.length, 0);
  key("escape");
  assert.deepEqual(state.calls.at(-1), ["closeOverlay", "menu"]);
});

test("new agent menu dispatch adds an agent in the existing worktree and closes the overlay", async () => {
  const row = {kind:"tree", tree:"demo-tree", task:"demo"};
  const {view, cx, jobs} = setup({props:{form:"menu", row, overlay:"menu"}});
  const calls = [];
  view.cli = async args => {calls.push(args); return "Started";};
  view.chooseMenu(cx, "new-agent");
  assert.equal(jobs.length, 1);
  await jobs.shift()(cx);
  assert.deepEqual(calls, [["add", "demo", "--in", "demo-tree"]]);
  assert.ok(state.calls.some(call => call[0] === "closeOverlay" && call[1] === "menu"));
});

test("active worktree menu dispatch opens the existing remove dialog without running done", () => {
  const mr = {kind:"mr", label:"!1 Demo", state:"opened"};
  const row = {id:"tree", kind:"tree", tree:"demo-tree", task:"demo", children:[mr]};
  const rows = [{kind:"task", task:"demo"}];
  const {view, cx, jobs} = setup({props:{form:"menu", row, mr, rows, overlay:"menu"}});
  click(byId(view.render(cx), "menu-remove-tree"), cx);
  assert.equal(state.overlays.at(-1).props.form, "remove-tree");
  assert.equal(state.overlays.at(-1).props.tree, row);
  assert.equal(state.overlays.at(-1).props.rows, rows);
  assert.deepEqual(state.calls, [["closeOverlay", "menu"]]);
  assert.equal(jobs.length, 0);
});

test("stop agent opens a confirmation and only its explicit confirm button calls hc kill", async () => {
  const row = {kind:"agent", terminal:"pane"};
  const menu = setup({props:{form:"menu", row, live:{address:"address"}, overlay:"menu"}});
  menu.view.chooseMenu(menu.cx, "stop-agent");
  const spec = state.overlays.at(-1);
  assert.equal(spec.modal, true);
  assert.equal(spec.props.terminal, "address");
  assert.deepEqual(state.hcCalls, []);
  const cancel = setup({props:{...spec.props, overlay:"confirm"}});
  cancel.key("enter"); cancel.key("escape");
  assert.deepEqual(state.hcCalls, []);
  assert.equal(cancel.jobs.length, 0);
  const confirm = setup({props:{...spec.props, overlay:"confirm"}});
  click(byId(confirm.view.render(confirm.cx), "stop-agent"), confirm.cx);
  assert.deepEqual(state.hcCalls, []);
  await confirm.jobs.shift()(confirm.cx);
  assert.deepEqual(state.hcCalls, [["kill", "address"]]);
  assert.ok(state.calls.some(call => call[0] === "closeOverlay" && call[1] === "confirm"));
});

test("stop failures retain the dialog and show the hc error without retrying", async () => {
  const {view, cx, jobs} = setup({props:{form:"stop-agent", terminal:"demo", overlay:"confirm"}});
  state.hcResult = {code:1, stdout:"", stderr:"Terminal demo is unavailable"};
  view.submitStopAgent(cx); view.submitStopAgent(cx);
  await jobs.shift()(cx);
  assert.deepEqual(state.hcCalls, [["kill", "demo"]]);
  assert.ok(text(view.render(cx)).includes("Terminal demo is unavailable"));
  assert.ok(!state.calls.some(call => call[0] === "closeOverlay"));
});

test("copy actions pass literal text through argv to pbcopy and show Copied on success", async () => {
  const value = '-demo "quote" $(literal) `literal`\nnext';
  for (const [row, id] of [
    [{kind:"task", title:value}, "copy-title"],
    [{kind:"tree", tree:"demo", cwd:value}, "copy-path"],
    [{kind:"tree", tree:"demo", body:"/home/dev/demo\n +1"}, "copy-path"],
    [{kind:"tree", tree:"demo", branch:value}, "copy-branch"],
    [{kind:"agent", terminal:value}, "copy-terminal"],
    [{kind:"mr", url:value}, "copy-link"],
  ]) {
    const {view, cx, jobs} = setup({props:{form:"menu", row, overlay:"menu"}});
    view.chooseMenu(cx, id);
    await jobs.shift()(cx);
    assert.deepEqual(state.execs, [["/bin/sh", ["-c", 'printf %s "$1" | /usr/bin/pbcopy', "berbr-copy",
      row.body ? "/home/dev/demo" : value]]]);
    assert.equal(state.notices.at(-1).body, "Copied");
    assert.deepEqual(state.calls.at(-1), ["closeOverlay", "menu"]);
  }
});

test("copy and URL failures remain visible in the menu", async () => {
  for (const id of ["copy-link", "url"]) {
    const {view, cx, jobs} = setup({props:{form:"menu", row:{kind:"mr", url:"https://example.test/demo"}, overlay:"menu"}});
    state.execResult = {code:1, stdout:"", stderr:"Example failure"};
    view.chooseMenu(cx, id);
    await jobs.shift()(cx);
    assert.ok(text(view.render(cx)).includes("Example failure"));
    assert.ok(!state.calls.some(call => call[0] === "closeOverlay"));
    assert.equal(state.notices.length, 0);
  }
});

test("rename menu opens a prefilled form and submits only berbr rename with literal argv", async () => {
  const row = {kind:"task", task:"demo", title:"Demo title"};
  const menu = setup({props:{form:"menu", row, overlay:"menu"}});
  menu.view.chooseMenu(menu.cx, "rename");
  const spec = state.overlays.at(-1);
  assert.equal(spec.props.form, "rename");
  assert.equal(spec.props.prefill.title, "Demo title");
  const {view, cx, jobs} = setup({props:{...spec.props, overlay:"rename"}});
  const calls = [];
  view.cli = async args => {calls.push(args); return "Renamed";};
  view.values.title = "  ";
  click(byId(view.render(cx), "rename-task"), cx);
  assert.equal(jobs.length, 0);
  view.inputs.title.set_value('Demo "new" $(literal)');
  view.inputs.title.emit("change", cx);
  view.inputs.title.emit("submit", cx);
  await jobs.shift()(cx);
  assert.deepEqual(calls, [["rename", "demo", 'Demo "new" $(literal)']]);
});

test("task and tree menu actions reuse space, note, done, select and review flows", async () => {
  const task = {kind:"task", task:"demo", title:"Demo", note:"/home/dev/demo.md"};
  for (const id of ["space", "note", "done"]) {
    const {view, cx} = setup({props:{form:"menu", row:task, overlay:"menu"}, liveSpaces:[{id:"space", name:"Demo"}]});
    view.chooseMenu(cx, id);
    if (id === "space") assert.deepEqual(state.calls.at(-1), ["space.select", {id:"space"}]);
    else assert.equal(state.overlays.at(-1).props.form, id);
  }
  for (const [row, id, expected] of [
    [task, "start", ["select", "demo"]],
    [{kind:"tree", task:"demo", tree:"demo-tree", cwd:"/home/dev/demo-tree", merged:true}, "open-shell", ["open", "/home/dev/demo-tree", "--shell"]],
    [{kind:"tree", task:"demo", tree:"demo-tree"}, "review", ["review", "demo-tree"]],
  ]) {
    const {view, cx, jobs} = setup({props:{form:"menu", row, overlay:"menu"}});
    const calls = [];
    view.cli = async args => {calls.push(args); return "Done";};
    view.chooseMenu(cx, id);
    await jobs.shift()(cx);
    assert.deepEqual(calls, [expected]);
  }
});

test("tree confirmation states known blockers and that pushed unmerged commits may be removed", () => {
  const {view, cx} = setup({props:{form:"remove-tree", tree:{kind:"tree", tree:"demo", body:"/home/dev/demo\n +2"},
    mr:{kind:"mr", state:"opened"}}});
  const rendered = text(view.render(cx));
  assert.ok(rendered.includes("Removal will be refused: 2 uncommitted change(s)"));
  assert.ok(rendered.includes("Removal will be refused: the MR is open"));
  assert.ok(rendered.includes("Remove never discards uncommitted files"));
  assert.ok(rendered.includes("2 uncommitted change(s) are lost for good"));
  assert.ok(rendered.includes("Unmerged commits already pushed to origin can be removed locally"));
});

// Regression scenarios adapted from the synthetic visual/logic audits.
test("V06: expanding a parent preserves descendant questions in both render and keyboard rows", () => {
  const agent = {id:"child-agent", kind:"agent", terminal:"a"};
  const child = {id:"child", kind:"task", task:"Child", children:[agent]};
  const parent = {id:"parent", kind:"task", task:"Parent", children:[child]};
  const {view, cx} = setup({data:{rows:[parent]}});
  state.agents = [{address:"a", status:"blocked", seq:1, title:"Child worker"}];
  view.blockedReasons.set("a", {reason:{kind:"question", detail:"Continue?"}, question:"Continue?", choices:[{key:"1", label:"Yes"}]});
  for (const expanded of [null, parent.id]) {
    view.setExpanded(expanded, cx);
    assert.ok(text(view.render(cx)).includes("Continue?"));
    assert.equal(view.rows().filter(row => row.kind === "waiting").length, 1);
  }
  view.subtasks.add(parent.id);
  assert.ok(text(view.render(cx)).includes("Continue?"));
  assert.equal(view.rows().filter(row => row.kind === "waiting").length, 1);
});

test("V07: unblocking during reply verification clears focus immediately and in finally", async () => {
  const task = {id:"task", kind:"task", task:"Demo", children:[{id:"agent", kind:"agent", terminal:"a"}]};
  const {view, cx, jobs, key} = setup({data:{rows:[task]}});
  state.agents = [{address:"a", status:"blocked", seq:1}];
  const entry = {seq:1, question:"Continue?", msg:"answer: Continue?", choices:[], reason:{kind:"question"}};
  view.blockedReasons.set("a", entry);
  const item = view.waitingItems(task)[0];
  view.replyTo(item, cx); entry.input.set_value("Continue"); entry.input.emit("focus", cx);
  let resume, started;
  const sleeping = new Promise(resolve => {started = resolve;});
  cx.sleep = () => new Promise(resolve => {resume = resolve; started();});
  state.hcHandler = async args => ({code:0, stdout:args[0] === "get" ? JSON.stringify({status:{state:"working"}}) : ""});
  view.answerAgent(item, "Continue", cx, true);
  const job = jobs.shift()(cx); await sleeping;
  state.agents = [{address:"a", status:"working", seq:2}];
  view.syncBlocked(view.rows(), cx);
  assert.equal(view.blockedReasons.has("a"), false);
  assert.equal(view.replyFocused, null);
  resume(); await job;
  assert.equal(entry.busy, false);
  assert.ok(!nodes(view.render(cx)).some(node => node.input === entry.input));
  key("n");
  assert.equal(state.overlays.at(-1).props.form, "new");
});

test("logic 22: the Jira tab requires a picked ticket or a valid key before creating anything", () => {
  for (const ticket of ["", "  ", "DEMO", "demo-1", "DEMO-1 extra"]) {
    const {view, cx, jobs} = setup({props:{form:"new", project:"demo"}});
    view.source = "jira"; view.values.title = ticket;
    view.submitNew(cx);
    assert.match(view.error, /valid Jira ticket key/);
    assert.equal(jobs.length, 0);
    assert.deepEqual(state.execs, []);
  }
});

test("V10: linked Jira offers a name or existing worktree and passes the explicit backend flag", async () => {
  for (const existing of [false, true]) {
    const tree = {kind:"tree", id:"tree", tree:"demo-checkout", cwd:"/home/dev/demo"};
    const {view, cx, jobs} = setup({props:{form:"ticket", task:"Demo", tickets:["DEMO-1"], trees:[tree], prefill:{ticket:"DEMO-1"}}});
    assert.ok(nodes(view.render(cx)).some(node => node.input === view.inputs.name));
    view.submitTicket(cx, true);
    assert.match(view.error, /worktree name/); assert.equal(jobs.length, 0);
    if (existing) click(byId(view.render(cx), "ticket-tree-tree"), cx);
    else view.values.name = "second-checkout";
    const calls = []; view.cli = async args => {calls.push(args); return "Added";};
    view.submitTicket(cx, true); await jobs.shift()(cx);
    assert.deepEqual(calls, [["add", "Demo", "DEMO-1", existing ? "--in" : "--name", existing ? tree.tree : "second-checkout"]]);
  }
});

test("V01/V02/V03: long branches and questions have budgets and tooltips, and action strips wrap", () => {
  const {view} = setup();
  const branch = "feature/" + "Ж".repeat(150);
  const row = {kind:"tree", id:"tree", tree:"checkout", branch, body:"/home/dev/demo\n +12 ↑345 quiet 999d"};
  const line = byId(view.detailRow(theme(), {id:"loose-tree", type:"tree", row, loose:true}), "loose-tree");
  const rail = byId(line, "loose-tree/metadata"), label = nodes(rail).find(node => node.nodes.includes(branch));
  assert.equal(byId(line, "loose-tree/name").attributes.min_w[0], 0);
  assert.equal(rail.attributes.max_w, undefined);
  assert.ok(rail.attributes.flex_wrap);
  assert.equal(rail.attributes.overflow_hidden, undefined);
  assert.ok(label.attributes.truncate); assert.equal(label.attributes.tooltip[0], branch);
  assert.ok(byId(line, "loose-tree/heading").nodes.at(-1).attributes.flex_none);
  const detail = "Проверьте разрешение на изменение длинного файла ".repeat(6);
  view.blockedReasons.set("a", {reason:{kind:"question", detail}});
  const agent = byId(view.detailRow(theme(), {id:"agent", type:"agent", row:{label:"Исполнитель"},
    live:{address:"a", status:"blocked", title:"Работа"}, status:"blocked"}), "agent");
  assert.equal(agent.nodes[2].attributes.max_w[0], "50%");
  assert.equal(agent.nodes[2].nodes.at(-1).attributes.tooltip[0], `Asks: ${detail}`);
  assert.ok(agent.nodes[2].nodes.at(-1).attributes.truncate);
  const actions = view.actionRows(theme(), view.looseItems({id:"ticket", kind:"ticket", target:"DEMO-1", state:"New"}));
  assert.ok(actions.attributes.flex_wrap);
  assert.equal(actions.attributes.h, undefined);
});

test("V04: confirm and segmented controls are tab stops with Enter/Space activation; Escape cancels", async () => {
  for (const key of ["enter", "space", " "]) {
    const {view, cx, jobs} = setup({props:{form:"stop-agent", terminal:"demo", overlay:"stop"}});
    const confirm = byId(view.render(cx), "stop-agent");
    assert.equal(confirm.attributes.tab_index[0], 0);
    assert.equal(confirm.attributes.tab_stop[0], true);
    confirm.attributes.on_key_down[0]({key}, cx);
    assert.equal(jobs.length, 1);
    const disabled = byId(view.render(cx), "stop-agent");
    assert.equal(disabled.attributes.tab_stop[0], false);
    disabled.attributes.on_key_down[0]({key}, cx);
    assert.equal(jobs.length, 1);
    await jobs.shift()(cx);
  }
  for (const [form, id] of [["done", "done"], ["remove-tree", "remove-tree"], ["remove-merged", "confirm-remove-merged"]]) {
    const {view, cx, jobs} = setup({props:{form, task:"Demo", row:{kind:"task", task:"Demo", children:[]},
      tree:{kind:"tree", tree:"demo"}, trees:[]}});
    view.busy = true;
    const confirm = byId(view.render(cx), id);
    assert.equal(confirm.attributes.tab_index[0], 0);
    assert.equal(confirm.attributes.tab_stop[0], false);
    confirm.attributes.on_key_down[0]({key:"enter"}, cx);
    assert.equal(jobs.length, 0);
  }
  const {view, cx, key} = setup({props:{form:"new", overlay:"new"}});
  let root = view.render(cx);
  for (const [id, read, expected] of [["source-jira", () => view.source, "jira"],
    ["agent-choice", () => view.choosing, "agent"], ["agent-claude", () => view.agent, "claude"]]) {
    const control = byId(root, id);
    assert.equal(control.attributes.tab_index[0], 0);
    control.attributes.on_key_down[0]({key:"space"}, cx);
    assert.equal(read(), expected);
    root = view.render(cx);
  }
  key("escape"); assert.deepEqual(state.calls.at(-1), ["closeOverlay", "new"]);
});

test("V08/V09: Jump, Projects and Attach have bounded scroll bodies and keyboard selection", async () => {
  const rows = Array.from({length:50}, (_, index) => ({kind:"task", id:`task-${index}`, name:`Demo ${index}`, task:`Task ${index}`, title:`Задача ${index}`}));
  for (const [form, listId] of [["jump", "jump-results"], ["projects", "project-results"], ["attach-task", "attach-results"]]) {
    const {view, cx, jobs, key} = setup({props:{form, projects:rows, tasks:rows, snapshot:{rows}, ticket:"DEMO-1", overlay:"picker"}});
    let root = view.render(cx), list = byId(root, listId);
    // Jump is a dialog with a height; the pickers are content-sized popups
    if (form === "jump") { assert.ok(list.attributes.flex_1); assert.equal(list.attributes.min_h[0], 0); }
    else assert.ok(list.attributes.h[0] > 0 && !list.attributes.flex_1);
    assert.ok(list.attributes.overflow_y_scrollbar);
    for (let index = 0; index < 40; index++) key("down");
    root = view.render(cx); list = byId(root, listId);
    assert.ok(list.nodes[0].attributes.bg, "keyboard selection is the first rendered result");
    if (form === "projects") {
      key("enter"); assert.equal(state.shared.get("berbr.project"), rows[40].name);
    } else if (form === "attach-task") {
      const calls = []; view.cli = async args => {calls.push(args); return "Attached";};
      key("enter"); await jobs.shift()(cx);
      assert.deepEqual(calls, [["attach", "DEMO-1", rows[40].task]]);
    } else {
      const chosen = view.jumpMatches()[view.jumpIndex];
      key("enter"); assert.equal(state.shared.get("berbr.jumpTarget").row, chosen.row.id);
    }
  }
});

test("V11: text buttons center their label and overlay a spinner without changing their size", () => {
  const idleButton = button(theme(), "create", "Create task", () => {}, "primary");
  const busyButton = button(theme(), "create", "Create task", () => {}, "primary", true, true);
  assert.equal(idleButton.nodes.length, 1);
  assert.equal(busyButton.nodes.length, 2);
  assert.equal(text(idleButton.nodes[0]), "Create task");
  assert.equal(text(busyButton.nodes[0]), "Create task");
  assert.ok(busyButton.nodes[0].attributes.invisible);
  assert.ok(busyButton.nodes[1].attributes.absolute);
  assert.ok(busyButton.nodes[1].attributes.inset_0);
  assert.equal(idleButton.attributes.px[0], busyButton.attributes.px[0]);
  assert.ok(idleButton.attributes.justify_center);
  assert.equal(busyButton.attributes.accessibility_label[0], "Create task");
  const {view} = setup();
  const item = {id:"note-action", type:"action", label:"Note", action:() => {}};
  const idleAction = byId(view.actionRows(theme(), [item]), item.id);
  view.busy = true; view.busyAction = item.id;
  const busyAction = byId(view.actionRows(theme(), [item]), item.id);
  assert.equal(idleAction.nodes.length, 1);
  assert.equal(text(idleAction.nodes[0]), "Note");
  assert.ok(idleAction.attributes.justify_center);
  assert.equal(text(busyAction.nodes[0]), "Note");
  assert.ok(busyAction.nodes[0].attributes.invisible);
  assert.ok(busyAction.nodes[1].attributes.absolute);
  assert.ok(busyAction.nodes[1].attributes.inset_0);
});

test("MR links show a trailing spinner only while they open", () => {
  const {view} = setup();
  const mr = {kind:"mr", id:"mr", label:"!1", state:"opened"};
  const idle = view.externalLink(theme(), "link", mr).child("!1");
  view.busy = true; view.busyAction = "link";
  const busy = view.externalLink(theme(), "link", mr).child("!1");
  assert.deepEqual(idle.nodes, ["!1"]);
  assert.equal(busy.nodes.length, 2);
  assert.equal(busy.nodes[0].attributes.size[0], 11);
  assert.ok(busy.nodes[0].attributes.spin);
});

test("M2: blocked prompt workers and queue are bounded, prioritize expanded work and reuse unchanged seq", async () => {
  const rows = Array.from({length:300}, (_, index) => ({kind:"task", id:`task-${index}`, title:`Demo ${index}`,
    children:[{kind:"agent", terminal:`agent-${index}`}]}));
  const {view, cx, jobs} = setup({data:{rows}});
  state.agents = rows.map((_, index) => ({address:`agent-${index}`, status:"blocked", seq:1}));
  view.expanded = "task-299"; view.selected = null;
  let active = 0, peak = 0;
  state.hcHandler = async args => {
    active++; peak = Math.max(peak, active);
    assert.ok(view.promptQueue.length <= 64);
    await Promise.resolve(); active--;
    return {code:0, stdout:args[0] === "get" ? JSON.stringify({status:{state:"blocked", msg:"Continue?"}}) : "1. Yes\n2. No", stderr:""};
  };
  view.syncBlocked(view.liveState().rows, cx);
  assert.equal(jobs.length, 4); assert.ok(view.promptQueue.length <= 64);
  await Promise.all(jobs.splice(0).map(job => job(cx)));
  assert.equal(peak, 8); // Four prompt workers, two parallel hc requests each.
  assert.equal(state.hcCalls.length, 600);
  assert.equal(state.hcCalls[0][1], "agent-299");
  view.didOnline = true; view.cli = async () => JSON.stringify(view.data);
  view.refresh(cx, true);
  await Promise.all(jobs.splice(0).map(job => job(cx)));
  assert.equal(state.hcCalls.length, 600);
  const entry = view.blockedReasons.get("agent-299"); entry.readAt -= 300001;
  view.syncBlocked(view.liveState().rows, cx);
  await Promise.all(jobs.splice(0).map(job => job(cx)));
  assert.equal(state.hcCalls.length, 602);
  view.refresh(cx, true, true);
  await Promise.all(jobs.splice(0).map(job => job(cx)));
  assert.equal(state.hcCalls.length, 1202);
});

test("M4: note wikilinks use existence checks, unchanged folder refresh skips them and manual reload retries", async () => {
  const path = "/home/dev/notes/main.md";
  const {view, cx, jobs} = setup({props:{form:"note", path}});
  state.files = new Map([[path, "[[page]] [[missing]] [[../outside]]"], ["/home/dev/notes/page.md", "x".repeat(256 * 1024)]]);
  await jobs.shift()(cx);
  assert.deepEqual(state.reads, [path]);
  assert.deepEqual(state.existsCalls, ["/home/dev/notes/page.md", "/home/dev/notes/missing.md"]);
  assert.ok(view.note.existing.has("/home/dev/notes/page.md"));
  const watch = jobs.shift()(cx); await Promise.resolve();
  state.watchers.shift().resolve(["/home/dev/notes"]); await Promise.resolve(); await Promise.resolve();
  await jobs.shift()(cx);
  assert.equal(state.existsCalls.length, 2);
  state.files.set("/home/dev/notes/missing.md", "Found");
  click(byId(view.render(cx), "note-reload"), cx); await jobs.shift()(cx);
  assert.ok(view.note.existing.has("/home/dev/notes/missing.md"));
  state.watchers.shift().reject(new Error("Stopped")); await watch;
});

test("an MR link without a ticket starts with its number and reserves no idle spinner slot", () => {
  const task = {kind:"task", id:"task", task:"Demo", children:[
    {kind:"mr", id:"mr", state:"opened", label:"!123 Demo", ci:"running", url:"https://example.invalid/mr/123"}]};
  const {view} = setup({data:{rows:[task]}});
  const link = byId(view.taskRow(theme(), task), "task-mr-task");
  assert.equal(text(link.nodes[0]).trim(), "!123");
  assert.ok(!nodes(link).some(node => node.attributes.invisible));
  assert.ok(text(link.nodes.at(-1)).includes("CI running"));
});

test("a command from a removed worktree's terminal runs from the project instead", async () => {
  const {view} = setup({props:{opening:{cwd:"/home/dev/demo/.herdr/worktrees/gone"}}});
  view.project = "demo";
  view.data = {projects:[{name:"demo", cwd:"/home/dev/demo"}], rows:[]};
  state.execHandler = async (_program, _args, options) => {
    if (options.cwd?.endsWith("/gone")) throw new Error("herdr.exec: cannot run zsh: No such file or directory (os error 2)");
    return {code:0, stdout:"ok", stderr:""};
  };
  assert.equal(await view.cli(["app-snapshot"]), "ok");
  assert.deepEqual(state.execs.map(call => call[2].cwd), ["/home/dev/demo/.herdr/worktrees/gone", "/home/dev/demo"]);
  state.execHandler = async () => { throw new Error("herdr.exec: permission denied (os error 13)"); };
  await assert.rejects(view.cli(["app-snapshot"]), /os error 13/);
});

test("the mod log keeps changes and failures, and snapshots only in debug", async () => {
  const {logRun, setDebug, logPath, log} = await import("../log.js");
  state.fsFiles = new Map();
  setDebug(false);
  await logRun(["app-snapshot", "--cached"], {cwd:"/home/dev/demo", ms:5, code:0});
  assert.equal(state.fsFiles.get(logPath()), undefined);
  await logRun(["done", "--tree", "demo", "--yes"], {cwd:"/home/dev/demo/gone", ms:7, code:1});
  await logRun(["app-snapshot"], {cwd:"/home/dev/demo/gone", ms:3, code:0, retried:{to:"/home/dev/demo"}});
  await logRun(["select", "Demo"], {ms:2, error:"cannot run zsh: No such file or directory (os error 2)"});
  let text = state.fsFiles.get(logPath());
  assert.match(text, /berbr \["done","--tree","demo","--yes"\] in \/home\/dev\/demo\/gone exited 1 7ms/);
  assert.match(text, /its folder is gone; ran from \/home\/dev\/demo\) ok 3ms/);
  assert.match(text, /could not run: cannot run zsh/);
  setDebug(true);
  await logRun(["app-snapshot", "--cached"], {ms:5, code:0});
  assert.match(state.fsFiles.get(logPath()), /app-snapshot","--cached"\] ok 5ms/);
  setDebug(false);
  await log("x".repeat(600 * 1024));
  await log("newest");
  text = state.fsFiles.get(logPath());
  assert.ok(text.length <= 512 * 1024 && text.endsWith("newest\n"));
});

test("a failed berbr run from the panel lands in the mod log with its stderr", async () => {
  const {logPath} = await import("../log.js");
  state.fsFiles = new Map();
  const {view} = setup({props:{opening:{cwd:"/home/dev/demo"}}});
  state.execHandler = async () => ({code:1, stdout:"", stderr:"Error: \"demo\" is not finished"});
  await assert.rejects(view.cli(["done", "--tree", "demo", "--yes"]), /not finished/);
  await new Promise(resolve => setTimeout(resolve, 0));
  const text = state.fsFiles.get(logPath());
  assert.match(text, /exited 1/);
  assert.match(text, /berbr done: Error: "demo" is not finished/);
});

test("a snapshot terminated without output has a useful error in the completed log", async () => {
  const {logPath, log} = await import("../log.js");
  state.fsFiles = new Map();
  const {view} = setup({props:{opening:{cwd:"/home/dev/demo"}}});
  state.execHandler = async () => ({code:-1, stdout:"", stderr:""});
  await assert.rejects(view.cli(["app-snapshot"]), /without an exit status.*-1.*no diagnostic output/);
  await log("Flush diagnostics");
  const text = state.fsFiles.get(logPath());
  assert.match(text, /app-snapshot.*exited -1/);
  assert.match(text, /berbr app-snapshot: .*no diagnostic output/);
  state.execHandler = async () => { throw new Error("could not start process"); };
  await assert.rejects(view.cli(["app-snapshot"]), /could not start process/);
  await log("Flush diagnostics");
  assert.match(state.fsFiles.get(logPath()), /could not run: could not start process/);
});

test("a note from berbr's own folder opens in the default editor, not Obsidian", async () => {
  state.readResult = "Body";
  const {view, cx, jobs} = setup({props:{form:"note", path:"/home/dev/.berbr/projects/demo/tasks/demo-1.md", title:"Demo", vault:false}});
  await jobs.shift()(cx);
  const rendered = view.render(cx);
  assert.equal(byId(rendered, "note-obsidian"), undefined);
  click(byId(rendered, "note-open"), cx);
  await jobs.pop()(cx);
  assert.deepEqual(state.execs, [["open", ["/home/dev/.berbr/projects/demo/tasks/demo-1.md"]]]);
});

test("the panel tells the note window which kind of store it reads", () => {
  const {view} = setup();
  view.data = {store:"berbr", rows:[]};
  view.openNote({note:"/home/dev/.berbr/projects/demo/tasks/demo-1.md", title:"Demo"});
  assert.equal(state.overlays.at(-1).props.vault, false);
  view.data = {store:"vault", rows:[]};
  view.openNote({note:"/notes/demo-1.md", title:"Demo"});
  assert.equal(state.overlays.at(-1).props.vault, true);
  view.data = {rows:[]};
  view.openNote({note:"/notes/demo-1.md", title:"Demo"});
  assert.equal(state.overlays.at(-1).props.vault, false, "an older snapshot without store is no vault");
});

test("picker popups give their result lists a height, since popups size to content", async () => {
  const {pickerHeight} = await import("../forms.js");
  const projects = [{name:"ucp"}, {name:"vpn"}, {name:"kalorie"}];
  const {view, cx} = setup({props:{form:"projects", project:"ucp", projects, overlay:"projects"}});
  const list = byId(view.render(cx), "project-results");
  assert.equal(list.attributes.h[0], pickerHeight(3));
  assert.ok(!list.attributes.flex_1, "a growing list collapses inside a content-sized popup");
  assert.equal(pickerHeight(0), 38);
  assert.equal(pickerHeight(50), 344);
  for (const name of ["ucp", "vpn", "kalorie"]) assert.ok(byId(list, `project-${name}`));
  assert.equal(view.inputs.search.placeholder, "Filter projects");
  const attach = setup({props:{form:"attach-task", ticket:"DEMO-1", tasks:[{id:"a", task:"a", title:"A"}], overlay:"attach"}});
  assert.equal(byId(attach.view.render(attach.cx), "attach-results").attributes.h[0], pickerHeight(1));
});

test("New task: the project picker sets --project, Create more keeps the form and clears it, cmd-enter creates", async () => {
  const tickets = {demo:[{key:"DEMO-1", title:"Login"}], other:[]};
  const {view, cx, jobs} = setup({props:{form:"new", project:"demo", overlay:"new", projects:["demo", "other"], tickets}});
  let root = view.render(cx);
  click(byId(root, "source-jira"), cx);
  root = view.render(cx);
  click(byId(root, "new-ticket-DEMO-1"), cx);
  assert.equal(view.ticket, "DEMO-1");
  click(byId(view.render(cx), "project-choice"), cx);
  click(byId(view.render(cx), "project-other"), cx);
  assert.equal(view.project, "other");
  assert.equal(view.ticket, null, "a ticket of the old project is dropped");
  assert.ok(!byId(view.render(cx), "new-ticket-DEMO-1"));

  const calls = []; view.cli = async args => { calls.push([view.project, ...args]); return "Started"; };
  view.source = "smart"; view.values.description = "First"; view.inputs.description.set_value("First");
  view.createMore = true;
  view.keyEvent({key:"enter", modifiers:{platform:true}}, cx);
  await jobs.shift()(cx);
  assert.deepEqual(calls, [["other", "start", "--description", "First", "--bg", "--agent", view.agent]]);
  assert.equal(view.values.title, "");
  assert.ok(!state.calls.some(call => call[0] === "closeOverlay"), "Create more keeps the form open");

  view.createMore = false; view.values.description = "Second";
  view.submitNew(cx); await jobs.shift()(cx);
  assert.deepEqual(state.calls.at(-1), ["closeOverlay", "new"]);
});

test("New task dropdowns use popup content, toggle, dismiss outside, and open one at a time", () => {
  const {view, cx, key} = setup({props:{form:"new", overlay:"new", project:"demo", projects:["demo", "other"]}});
  const focused = [];
  view.choiceFocus = Object.fromEntries(["project", "agent", "list"].map(id => [id, {focus:() => focused.push(id)}]));
  assert.equal(byId(view.render(cx), "project-options"), undefined);
  click(byId(view.render(cx), "project-choice"), cx);
  let root = view.render(cx);
  assert.equal(byId(root, "project-popup").attributes.anchor[0], "bottom_left");
  assert.equal(byId(root, "project-popup").attributes.content[0], byId(root, "project-options"));
  assert.equal(focused.at(-1), "list");
  click(byId(root, "project-choice"), cx);
  assert.equal(view.choosing, null);
  assert.equal(focused.at(-1), "project");
  click(byId(view.render(cx), "project-choice"), cx);
  const oldList = byId(view.render(cx), "project-options");
  click(byId(view.render(cx), "agent-choice"), cx);
  oldList.attributes.on_mouse_down_out[0]({}, cx);
  root = view.render(cx);
  assert.equal(byId(root, "project-options"), undefined);
  assert.ok(byId(root, "agent-options"));
  key("escape");
  assert.equal(view.choosing, null);
  assert.equal(focused.at(-1), "agent");
  assert.deepEqual(state.calls, [], "Escape dismisses the picker first");
  click(byId(view.render(cx), "agent-choice"), cx);
  byId(view.render(cx), "agent-options").attributes.on_mouse_down_out[0]({}, cx);
  assert.equal(view.choosing, null);
  click(byId(view.render(cx), "agent-choice"), cx);
  key("tab"); assert.equal(view.choosing, null);
  click(byId(view.render(cx), "agent-choice"), cx);
  click(byId(view.render(cx), "agent-none"), cx);
  assert.equal(view.agent, "none"); assert.equal(view.choosing, null);
  assert.equal(focused.at(-1), "agent");
  key("escape"); assert.deepEqual(state.calls.at(-1), ["closeOverlay", "new"]);
});

test("New task project dropdown shows all options in a bounded scroll list and keeps keyboard selection", () => {
  for (const projects of [[], ["only"], Array.from({length:23}, (_, index) => `project-${index}`)]) {
    const {view, cx} = setup({props:{form:"new", projects}});
    view.project = null;
    click(byId(view.render(cx), "project-choice"), cx);
    const root = view.render(cx), list = byId(root, "project-options");
    assert.ok(list.attributes.overflow_y_scrollbar);
    assert.equal(list.attributes.h[0], Math.min(Math.max(projects.length, 1), 6) * 30 + 8);
    assert.equal(byId(root, "project-next"), undefined);
    assert.equal(byId(root, "project-previous"), undefined);
    for (const name of projects) assert.ok(byId(list, `project-${name}`));
    if (!projects.length) {
      assert.match(text(root), /No projects available/);
      list.attributes.on_key_down[0]({key:"down"}, cx);
      list.attributes.on_key_down[0]({key:"enter"}, cx);
      assert.equal(view.project, null);
      continue;
    }
    byId(view.render(cx), "project-options").attributes.on_key_down[0]({key:"up"}, cx);
    assert.equal(view.choiceIndex, projects.length - 1);
    byId(view.render(cx), "project-options").attributes.on_key_down[0]({key:"enter"}, cx);
    assert.equal(view.project, projects.at(-1));
    assert.equal(view.choosing, null);
    click(byId(view.render(cx), "project-choice"), cx);
    click(byId(view.render(cx), `project-${projects[0]}`), cx);
    assert.equal(view.project, projects[0]);
  }
});

test("New task close button cancels by mouse or keyboard and is disabled while busy", () => {
  for (const keyboard of [false, true]) {
    const {view, cx} = setup({props:{form:"new", overlay:"new"}});
    const activate = node => keyboard ? node.attributes.on_key_down[0]({key:"enter"}, cx) : click(node, cx);
    activate(byId(view.render(cx), "new-close"));
    assert.deepEqual(state.calls, [["closeOverlay", "new"]]);
    state.calls.length = 0; view.busy = true;
    activate(byId(view.render(cx), "new-close"));
    view.keyEvent({key:"escape"}, cx);
    assert.deepEqual(state.calls, []);
  }
});

test("New task has equal Project and Agent columns, matching popup widths, and picker-specific placeholders", () => {
  const {view, cx} = setup({props:{form:"new", projects:[]}});
  view.project = null; view.agent = null;
  const row = byId(view.render(cx), "new-pickers");
  assert.equal(row.attributes.flex_none.length, 0);
  assert.equal(row.nodes.length, 2);
  assert.ok(byId(row.nodes[0], "project-choice"));
  assert.ok(byId(row.nodes[1], "agent-choice"));
  for (const [index, id, width, placeholder] of [[0, "project", 210, "Choose a project"], [1, "agent", 214, "Choose an agent"]]) {
    assert.ok(row.nodes[index].attributes.flex_1);
    const picker = row.nodes[index].nodes[0];
    assert.ok(picker.attributes.flex_none);
    assert.ok(!picker.attributes.flex_1, "a picker never grows vertically");
    const trigger = byId(view.render(cx), `${id}-choice`);
    assert.match(text(trigger), new RegExp(placeholder));
    trigger.attributes.on_size_change[0]({width, height:34}, cx);
    click(byId(view.render(cx), `${id}-choice`), cx);
    assert.equal(byId(view.render(cx), `${id}-options`).attributes.w[0], width);
    byId(view.render(cx), `${id}-choice`).attributes.on_size_change[0]({width:width - 10, height:34}, cx);
    assert.equal(byId(view.render(cx), `${id}-options`).attributes.w[0], width - 10);
  }
});

test("New task has a compact Generate body with only Description, scrolling Jira tickets, and a shortcut chip", () => {
  const tickets = Array.from({length:21}, (_, index) => ({key:`DEMO-${index}`, title:"Long title ".repeat(20)}));
  const {view, cx} = setup({props:{form:"new", project:"demo", tickets:{demo:tickets}}});
  view.formOverlay("new");
  assert.equal(state.overlays.at(-1).width, 480);
  assert.equal(state.overlays.at(-1).height, 480);
  let root = view.render(cx);
  assert.match(text(byId(root, "source-smart")), /Generate/);
  assert.doesNotMatch(text(root), /Smart|Type a name, a branch/);
  assert.deepEqual(nodes(root).filter(node => Object.hasOwn(node, "input")).map(node => node.input), [view.inputs.description]);
  assert.equal(byId(root, "new-hint"), undefined);
  assert.ok(!nodes(root).some(node => node.attributes.overflow_y_scrollbar));
  assert.ok(byId(root, "new-body").attributes.flex_none);
  assert.ok(!byId(root, "new-body").attributes.flex_1);
  assert.equal(byId(root, "new-status"), undefined, "no empty status band above the footer");
  assert.equal(text(byId(root, "create").nodes[0]), "Create task");
  assert.ok(nodes(byId(root, "create")).some(node => node.nodes.includes("⌘↵") && node.attributes.border_1));
  click(byId(root, "source-jira"), cx);
  root = view.render(cx);
  const list = byId(root, "new-tickets");
  assert.ok(byId(root, "new-body").attributes.overflow_y_scrollbar);
  assert.ok(list.attributes.overflow_y_scrollbar);
  assert.equal(list.attributes.h[0], 150);
  for (const ticket of tickets) assert.ok(byId(list, `new-ticket-${ticket.key}`));
  assert.equal(byId(root, "new-tickets-previous"), undefined);
  assert.equal(byId(root, "new-tickets-next"), undefined);
  click(byId(root, "new-ticket-DEMO-20"), cx);
  assert.equal(view.ticket, "DEMO-20");
  view.inputs.title.set_value("not found"); view.inputs.title.emit("change", cx);
  root = view.render(cx);
  assert.equal(view.ticket, null);
  assert.match(text(root), /No matching tickets/);
  assert.equal(byId(root, "new-tickets").attributes.h[0], 30);
  click(byId(root, "source-smart"), cx);
  assert.ok(!byId(view.render(cx), "new-body").attributes.overflow_y_scrollbar);
});

test("Generate ignores other tabs' target drafts, focuses Description, and submits only the description", async () => {
  for (const [source, draft] of [["jira", "DEMO-123"], ["branch", "fix/login"], ["name", "Login"]]) {
    const {view, cx, jobs} = setup({props:{form:"new", project:"demo"}});
    click(byId(view.render(cx), `source-${source}`), cx);
    view.inputs.title.set_value(draft); view.inputs.title.emit("change", cx);
    view.inputs.description.set_value("Fix login failures"); view.inputs.description.emit("change", cx);
    let focuses = 0; view.inputs.description.focus = () => focuses++;
    click(byId(view.render(cx), "source-smart"), cx);
    assert.equal(focuses, 1);
    assert.equal(view.values.title, draft, "other tabs retain their target draft");
    assert.deepEqual(nodes(view.render(cx)).filter(node => Object.hasOwn(node, "input")).map(node => node.input), [view.inputs.description]);
    click(byId(view.render(cx), "create"), cx);
    assert.equal(text(byId(view.render(cx), "create").nodes[0]), "Naming…");
    await jobs.shift()(cx);
    const argv = state.execs[0][1];
    assert.deepEqual(argv.slice(argv.indexOf("start")), ["start", "--description", "Fix login failures", "--bg", "--agent", "codex"]);
  }
});

test("New task hints stay neutral before submit and validation errors appear only in the error line", () => {
  for (const [source, hint, error] of [["branch", /checked out if it exists/, /Enter a branch/],
    ["jira", /Pick a ticket below or paste a key or link/, /valid Jira ticket key/]]) {
    const {view, cx, jobs} = setup({props:{form:"new", project:"demo"}});
    click(byId(view.render(cx), `source-${source}`), cx);
    let root = view.render(cx);
    assert.match(text(byId(root, "new-hint")), hint);
    assert.doesNotMatch(text(byId(root, "new-hint")), error);
    assert.equal(byId(root, "new-status"), undefined);
    click(byId(root, "create"), cx);
    root = view.render(cx);
    assert.match(text(byId(root, "new-status")), error);
    assert.match(text(byId(root, "new-hint")), hint);
    assert.equal(jobs.length, 0);
  }
});

test("New task tabs preserve text and description, focus the input, and show the compact switches", () => {
  const {view, cx} = setup({props:{form:"new", project:"demo", tickets:{demo:[{key:"DEMO-1", title:"Login"}]}}});
  let focuses = 0; view.inputs.title.focus = () => focuses++;
  view.inputs.title.set_value("Login"); view.inputs.title.emit("change", cx);
  view.inputs.description.set_value("Context\nGoal"); view.inputs.description.emit("change", cx);
  assert.equal(view.worktree, true);
  assert.ok(byId(view.render(cx), "new-worktree"));
  assert.ok(byId(view.render(cx), "new-jira-ticket"));
  click(byId(view.render(cx), "source-jira"), cx);
  assert.equal(byId(view.render(cx), "new-jira-ticket"), undefined);
  click(byId(view.render(cx), "new-ticket-DEMO-1"), cx);
  assert.equal(byId(view.render(cx), "new-ticket-DEMO-1").attributes.bg[0], "selected");
  click(byId(view.render(cx), "source-branch"), cx);
  assert.equal(view.values.title, "Login"); assert.equal(view.inputs.title.value(), "Login");
  assert.equal(view.values.description, "Context\nGoal");
  assert.equal(view.ticket, null); assert.equal(focuses, 2);
  assert.equal(byId(view.render(cx), "advanced"), undefined);
  assert.ok(!("name" in view.inputs)); assert.ok(!("branch" in view.inputs));
  const options = byId(view.render(cx), "new-options");
  assert.ok(byId(options, "new-worktree")); assert.ok(byId(options, "new-jira-ticket"));
  assert.match(text(options), /Worktree.*New Jira ticket/);
  byId(options, "new-worktree").attributes.on_change[0](false, cx);
  assert.equal(view.worktree, false);
});

test("New task Enter submits once, blocks controls while busy, and displays CLI failure without closing", async () => {
  const {view, cx, jobs} = setup({props:{form:"new", project:"demo", overlay:"new", projects:["demo", "other"]}});
  view.values.title = "Task";
  state.execResult = {code:1, stderr:"Cannot create: branch already exists", stdout:""};
  view.inputs.title.emit("submit", cx);
  view.inputs.title.emit("submit", cx);
  view.keyEvent({key:"enter", modifiers:{platform:true}}, cx);
  assert.equal(jobs.length, 1);
  let root = view.render(cx);
  assert.ok(nodes(byId(root, "create")).some(node => node.attributes.spin));
  for (const id of ["project-choice", "source-jira", "agent-choice", "create", "cancel", "new-close"]) {
    const control = byId(root, id);
    assert.equal(control.attributes.tab_stop[0], false, id);
    click(control, cx);
    control.attributes.on_key_down[0]({key:"enter"}, cx);
  }
  for (const node of nodes(root).filter(node => Object.hasOwn(node, "input"))) {
    assert.equal(node.attributes.disabled[0], true);
    assert.equal(node.attributes.tab_stop[0], false);
  }
  for (const id of ["create-more", "new-worktree", "new-jira-ticket"])
    byId(root, id).attributes.on_change[0](id !== "new-worktree", cx);
  assert.equal(view.source, "smart"); assert.equal(view.choosing, null);
  assert.equal(view.worktree, true); assert.equal(view.newTicket, false); assert.equal(view.createMore, false);
  assert.deepEqual(state.calls, []);
  await jobs.shift()(cx);
  assert.equal(view.busy, false);
  assert.match(text(byId(view.render(cx), "new-status")), /Cannot create: branch already exists/);
  assert.ok(!state.calls.some(call => call[0] === "closeOverlay"));
});

test("New Jira task reports CLI failures even while the shared log writer is stalled", async () => {
  const {log} = await import("../log.js");
  for (const outcome of ["exit", "spawn", "success"]) {
    const {view, cx, jobs} = setup({props:{form:"new", project:"demo", overlay:"new", projects:["demo"]}});
    view.source = "jira"; view.values.title = "DEMO-12";
    view.values.description = "Keep this context for retry";
    const message = outcome === "exit" ? "DEMO-12: Jira request timed out" : "Could not start process";
    state.execHandler = async () => {
      if (outcome === "spawn") throw new Error(message);
      return {code:outcome === "exit" ? 1 : 0, stdout:"", stderr:message};
    };
    let release, entered;
    const blocked = new Promise(resolve => { release = resolve; });
    const writing = new Promise(resolve => { entered = resolve; });
    state.mkdirHandler = () => { entered(); return blocked; };
    const previousLog = log("Earlier operation still writing");
    await writing;
    let operation, timer;
    try {
      view.submitNew(cx);
      assert.equal(view.busy, true);
      operation = jobs.shift()(cx);
      await Promise.race([operation, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Task UI is waiting for diagnostic logging")), 100);
      })]);
      assert.equal(view.busy, false);
      assert.equal(view.busyAction, null);
      assert.equal(state.execs.length, 1);
      if (outcome === "success") {
        assert.ok(state.calls.some(call => call[0] === "closeOverlay"));
      } else {
        assert.equal(view.error, message);
        assert.ok(text(byId(view.render(cx), "new-status")).includes(message));
        assert.equal(byId(view.render(cx), "create").attributes.tab_stop[0], true);
        assert.equal(view.values.title, "DEMO-12");
        assert.equal(view.values.description, "Keep this context for retry");
        assert.ok(!state.calls.some(call => call[0] === "closeOverlay"));
      }
    } finally {
      clearTimeout(timer);
      state.mkdirHandler = null; release();
      await previousLog; await operation;
      await log("Log writer recovered");
    }
  }
});

test("New task cmd-enter bubbles from keyboard controls to submit instead of activating them", () => {
  const {view, cx, jobs} = setup({props:{form:"new", project:"demo", projects:["demo"]}});
  view.values.title = "Task";
  let stopped = false;
  const context = {...cx, stop_propagation:() => { stopped = true; }};
  const event = {key:"enter", modifiers:{platform:true}};
  for (const id of ["project-choice", "source-jira", "agent-choice", "cancel", "create"]) {
    stopped = false;
    byId(view.render(cx), id).attributes.on_key_down[0](event, context);
    assert.equal(stopped, false, id);
  }
  assert.equal(view.source, "smart");
  assert.deepEqual(state.calls, []);
  view.keyEvent(event, context);
  assert.equal(jobs.length, 1); assert.equal(stopped, true);
});

test("New task Create more clears the title and description, refocuses input, confirms success and sends the chosen project", async () => {
  const {view, cx, jobs} = setup({props:{form:"new", project:"demo", overlay:"new", projects:["demo", "other"]}});
  click(byId(view.render(cx), "project-choice"), cx);
  click(byId(view.render(cx), "project-other"), cx);
  view.createMore = true;
  for (const [key, value] of [["title", "First"], ["description", "Context\nGoal"]]) {
    view.inputs[key].set_value(value); view.inputs[key].emit("change", cx);
  }
  let focuses = 0; view.inputs.description.focus = () => focuses++;
  click(byId(view.render(cx), "create"), cx);
  await jobs.shift()(cx);
  const argv = state.execs[0][1];
  assert.deepEqual(argv.slice(argv.indexOf("--project")), ["--project", "other", "start", "--description", "Context\nGoal", "--bg", "--agent", "codex"]);
  for (const key of ["title", "description"]) {
    assert.equal(view.values[key], ""); assert.equal(view.inputs[key].value(), "");
  }
  assert.equal(focuses, 1); assert.equal(view.ticket, null);
  assert.equal(state.notices.length, 1);
  assert.match(text(byId(view.render(cx), "new-status")), /Task created/);
  assert.ok(!state.calls.some(call => call[0] === "closeOverlay"));
  view.inputs.description.set_value("Second"); view.inputs.description.emit("change", cx);
  assert.doesNotMatch(text(byId(view.render(cx), "new-status")), /Task created/);
});

test("New task description uses four multiline rows; Enter does not submit and cmd-enter names without an agent", async () => {
  const {view, cx, jobs} = setup({props:{form:"new", project:"demo", overlay:"new", agent:"none"}});
  const description = view.inputs.description;
  const textarea = byId(view.render(cx), "description");
  assert.equal(textarea.input, description);
  assert.equal(description.multiline, true);
  assert.equal(description.rows, 4);
  assert.equal(textarea.attributes.h[0], 96);
  assert.equal(description.placeholder, "Describe the task: context, goal, links. Berbr names the task and its branch from it.");
  description.set_value("Context: login fails\nGoal: fix it. https://example.com/issue");
  description.emit("change", cx);
  description.emit("submit", cx);
  view.keyEvent({key:"enter"}, cx);
  assert.equal(jobs.length, 0, "plain Enter in the textarea never submits");
  assert.equal(view.values.description, description.value());
  assert.equal(byId(view.render(cx), "new-hint"), undefined);
  description.emit("submit", cx, {secondary:true});
  view.keyEvent({key:"enter", modifiers:{platform:true}}, cx);
  assert.equal(jobs.length, 1, "a secondary textarea submit and its bubbling key create only once");
  const pending = view.render(cx);
  assert.equal(text(byId(pending, "create").nodes[0]), "Naming…");
  assert.ok(nodes(byId(pending, "create")).some(node => node.attributes.spin));
  assert.ok(nodes(byId(pending, "create")).find(node => node.nodes.includes("⌘↵")).attributes.invisible);
  assert.ok(!byId(pending, "new-body").attributes.overflow_y_scrollbar);
  assert.equal(byId(pending, "description").attributes.disabled[0], true);
  await jobs.shift()(cx);
  const argv = state.execs[0][1];
  assert.deepEqual(argv.slice(argv.indexOf("start")), ["start", "--description", description.value(), "--bg", "--no-agent"]);
  assert.ok(!argv.includes("--unnamed"));
  assert.deepEqual(state.calls.at(-1), ["closeOverlay", "new"]);
});

test("New task can create a ticket from only a description, clears it for Create more and keeps the body fixed", async () => {
  const {view, cx, jobs} = setup({props:{form:"new", project:"demo", overlay:"new"}});
  view.inputs.description.set_value("Context and goal"); view.inputs.description.emit("change", cx);
  byId(view.render(cx), "new-worktree").attributes.on_change[0](false, cx);
  byId(view.render(cx), "new-jira-ticket").attributes.on_change[0](true, cx);
  byId(view.render(cx), "create-more").attributes.on_change[0](true, cx);
  click(byId(view.render(cx), "create"), cx);
  await jobs.shift()(cx);
  const argv = state.execs[0][1];
  assert.deepEqual(argv.slice(argv.indexOf("start")),
    ["start", "--description", "Context and goal", "--bg", "--agent", "codex", "--no-worktree", "--new-ticket"]);
  assert.equal(view.inputs.description.value(), ""); assert.equal(view.values.description, "");
  assert.ok(!state.calls.some(call => call[0] === "closeOverlay"));
  assert.match(text(byId(view.render(cx), "new-status")), /Task created/);
  assert.ok(!byId(view.render(cx), "new-body").attributes.overflow_y_scrollbar);
  click(byId(view.render(cx), "create"), cx);
  assert.match(text(byId(view.render(cx), "new-status")), /Name the task or describe it/);
  assert.ok(!byId(view.render(cx), "new-body").attributes.overflow_y_scrollbar);
  assert.equal(jobs.length, 0);
});

const namingSettings = (fields = {}) => ({scope:"global", agent:"claude", generation_agent:"claude", generation_model:"haiku",
  model_choices:{claude:[{id:"", label:"CLI default"}, {id:"haiku", label:"Haiku"}, {id:"sonnet", label:"Sonnet"}],
    codex:[{id:"", label:"CLI default"}, {id:"codex-fixture", label:"Codex fixture"}]}, ...fields});

test("New task stays available during snapshot loading but blocks while an operation is busy", () => {
  for (const loading of [false, true]) for (const busy of [false, true]) {
    const {view, cx, key} = setup({data:scopedSnapshot("demo"), props:{project:"demo"}});
    view.loading = loading;
    view.busy = busy;
    const control = byId(view.render(cx), "new");
    assert.equal(control.attributes.tab_stop[0], !busy);
    assert.equal(control.attributes.opacity[0], busy ? 0.4 : 1);
    for (const activate of [() => click(control, cx),
      () => control.attributes.on_key_down[0]({key:"enter"}, cx),
      () => control.attributes.on_key_down[0]({key:"space"}, cx), () => key("n")]) {
      state.overlays.length = 0;
      activate();
      assert.equal(state.overlays.length, busy ? 0 : 1);
      if (!busy) {
        assert.equal(state.overlays[0].props.form, "new");
        assert.equal(state.overlays[0].props.project, "demo");
      }
    }
  }
});

test("Settings is a small footer button, replacing cache labels and accessible with the keyboard", () => {
  for (const focused of [true, false]) {
    const {view, cx} = setup();
    view.handle.focused = focused;
    const root = view.render(cx), footer = byId(root, "berbr-footer"), settings = byId(footer, "settings");
    assert.ok(settings);
    assert.equal(nodes(root).filter(node => node.attributes.id?.[0] === "settings").length, 1);
    assert.equal(settings.attributes.size[0], 26);
    assert.equal(settings.attributes.accessibility_label[0], "Settings");
    assert.doesNotMatch(text(footer), /Jira|GitLab|cache/i);
    settings.attributes.on_key_down[0]({key:"enter"}, cx);
    assert.equal(state.overlays.at(-1).props.form, "settings");
  }
});

test("General Settings only saves the default work agent, preserving the naming configuration", async () => {
  const {view, cx, jobs} = setup({props:{form:"settings", overlay:"settings"}, keepJobs:true});
  const calls = [];
  view.cli = async args => {calls.push(args); return JSON.stringify(namingSettings({generation_model:"removed-model"}));};
  await jobs.shift()(cx);
  assert.equal(byId(view.render(cx), "naming-agent-claude"), undefined);
  assert.equal(byId(view.render(cx), "naming-model-options"), undefined);
  click(byId(view.render(cx), "default-agent-codex"), cx);
  click(byId(view.render(cx), "save-settings"), cx);
  await jobs.shift()(cx);
  assert.deepEqual(calls, [["settings"], ["settings", "--default-agent", "codex"]]);
  assert.deepEqual(state.calls.at(-1), ["closeOverlay", "settings"]);
});

test("Task naming is collapsed, loads models only when opened and preserves the chosen work agent", async () => {
  const {view, cx, jobs} = setup({props:{form:"new", agent:"none", overlay:"new"}});
  view.cli = async () => JSON.stringify(namingSettings());
  assert.equal(jobs.length, 0);
  assert.equal(byId(view.render(cx), "naming-details"), undefined);
  const toggle = byId(view.render(cx), "naming-toggle");
  toggle.attributes.on_key_down[0]({key:"space"}, cx);
  assert.ok(byId(view.render(cx), "new-body").attributes.overflow_y_scrollbar);
  assert.match(text(byId(view.render(cx), "naming-details")), /names the task and branch from Description/);
  assert.match(text(view.render(cx)), /Loading models/);
  click(byId(view.render(cx), "naming-toggle"), cx);
  click(byId(view.render(cx), "naming-toggle"), cx);
  assert.equal(jobs.length, 1, "opening again while loading does not request twice");
  await jobs.shift()(cx);
  assert.equal(view.agent, "none");
  assert.ok(byId(view.render(cx), "naming-model-haiku"));
  click(byId(view.render(cx), "naming-agent-codex"), cx);
  assert.equal(view.namingModel, "");
  assert.equal(byId(view.render(cx), "naming-model-haiku"), undefined);
  view.selectNamingModel("haiku", cx); assert.equal(view.namingModel, "");
  click(byId(view.render(cx), "naming-model-codex-fixture"), cx);
  assert.equal(view.namingModel, "codex-fixture");
  click(byId(view.render(cx), "cancel"), cx);
  assert.equal(jobs.length, 0, "cancel never saves choices");
  assert.deepEqual(state.calls.at(-1), ["closeOverlay", "new"]);
});

test("Creating from Description saves the chosen naming model before starting, with duplicate submits blocked", async () => {
  const {view, cx, jobs} = setup({props:{form:"new", agent:"none", overlay:"new"}});
  const calls = [];
  view.cli = async args => {calls.push(args); return args[0] === "settings" ? JSON.stringify(namingSettings()) : "Created";};
  click(byId(view.render(cx), "naming-toggle"), cx); await jobs.shift()(cx);
  click(byId(view.render(cx), "naming-model-sonnet"), cx);
  view.inputs.description.set_value("Fix login"); view.inputs.description.emit("change", cx);
  click(byId(view.render(cx), "create"), cx);
  view.submitNew(cx);
  click(byId(view.render(cx), "naming-agent-codex"), cx);
  assert.equal(view.generationAgent, "claude");
  assert.equal(jobs.length, 1);
  await jobs.shift()(cx);
  assert.deepEqual(calls, [["settings"], ["settings", "--task-naming-agent", "claude", "--task-naming-model", "sonnet"],
    ["start", "--description", "Fix login", "--bg", "--no-agent"]]);
  assert.equal(view.namingDirty, false);
});

test("Naming load failures support retry; a save failure prevents task creation and keeps the draft", async () => {
  const {view, cx, jobs} = setup({props:{form:"new", overlay:"new"}});
  const calls = [];
  view.cli = async args => {calls.push(args); throw new Error("Config unavailable");};
  click(byId(view.render(cx), "naming-toggle"), cx); await jobs.shift()(cx);
  assert.match(text(byId(view.render(cx), "naming-details")), /Config unavailable/);
  view.cli = async args => {calls.push(args); return JSON.stringify(namingSettings());};
  click(byId(view.render(cx), "naming-retry"), cx); await jobs.shift()(cx);
  click(byId(view.render(cx), "naming-model-sonnet"), cx);
  view.inputs.description.set_value("Keep my draft"); view.inputs.description.emit("change", cx);
  view.cli = async args => {calls.push(args); throw new Error("Config changed on disk");};
  view.submitNew(cx); await jobs.shift()(cx);
  assert.equal(view.busy, false); assert.equal(view.namingDirty, true);
  assert.equal(view.values.description, "Keep my draft");
  assert.match(view.error, /Config changed/);
  assert.ok(!calls.some(args => args[0] === "start"));
  assert.ok(!state.calls.some(call => call[0] === "closeOverlay"));
});

test("Explicit targets do not save naming settings, and Create more saves them only once", async () => {
  for (const source of ["name", "smart"]) {
    const {view, cx, jobs} = setup({props:{form:"new", overlay:"new"}});
    const calls = [];
    view.cli = async args => {calls.push(args); return args[0] === "settings" ? JSON.stringify(namingSettings()) : "Created";};
    click(byId(view.render(cx), "naming-toggle"), cx); await jobs.shift()(cx);
    click(byId(view.render(cx), "naming-model-sonnet"), cx);
    view.createMore = true;
    for (let index = 0; index < 2; index++) {
      click(byId(view.render(cx), `source-${source}`), cx);
      view.inputs.description.set_value("Task description"); view.inputs.description.emit("change", cx);
      if (source === "name") {view.inputs.title.set_value("Explicit title"); view.inputs.title.emit("change", cx);}
      view.submitNew(cx); await jobs.shift()(cx);
    }
    assert.equal(calls.filter(args => args[0] === "settings" && args.length > 1).length, source === "name" ? 0 : 1);
    assert.equal(calls.filter(args => args[0] === "start").length, 2);
    assert.ok(!state.calls.some(call => call[0] === "closeOverlay"));
  }
});

test("every saved conversation stays under its worktree; clicking stopped resumes that exact ID", async () => {
  const cwd="/home/dev/work tree";
  const saved=id=>({id,kind:"agent",role:"primary",label:`Codex ${id}`,session:`codex:${id}`,cwd,state:"stopped",terminal:null});
  const tree={id:"tree",kind:"tree",tree:"work",cwd,task:"Demo",children:[saved("older"),saved("newest"),
    {id:"live",kind:"agent",label:"Live agent",session:"codex:live",cwd,terminal:"active"}]};
  const task={id:"task",kind:"task",task:"Demo",children:[tree]};
  const {view,cx,jobs}=setup({data:{rows:[task]}});
  state.agents=[{address:"active",status:"idle",program:{name:"Codex"}}];
  view.showDetails(task,cx);
  const agents=view.detailItems(task).filter(item=>item.type==="agent");
  assert.deepEqual(agents.map(item=>item.row.session),["codex:older","codex:newest","codex:live"]);
  const rendered=view.render(cx), old=byId(rendered,agents[0].id);
  assert.equal(old.attributes.opacity[0],1);
  assert.equal(old.attributes.text_color[0],"muted");
  const resume=nodes(old).find(node=>node.attributes.tooltip?.[0]==="Resume agent");
  const calls=[];view.cli=async args=>{calls.push(args);return "Resumed";};
  click(resume,cx);await jobs.shift()(cx);
  assert.deepEqual(calls,[["open",cwd,"--resume","codex:older"]]);
  assert.ok(!state.calls.some(call=>call[0]==="agent.focus"));
});

test("an open pane remains focusable while its agent report is missing", () => {
  for (const inventory of [true, false]) for (const ambiguous of [true, false]) {
    const {view,cx,jobs}=setup({props:{overlay:"details"}});
    state.panes=[{pane:"existing-pane",terminal:"existing",tab:"existing-tab"}];
    if (inventory) state.terminals=[{address:"existing",parent:null,state:"live",status:null}];
    const row={id:"live",kind:"agent",terminal:"existing",session:"codex:live",cwd:"/work",scope_space_ambiguous:ambiguous};
    view.open(row,cx);
    view.open(row,cx);
    assert.equal(jobs.length,0,"must not schedule open --resume");
    assert.equal(view.error,null);
    assert.deepEqual(state.calls,Array.from({length:2},()=>[
      ["tab.select",{id:"existing-tab"}], ["pane.focus",{terminal:"existing"}], ["closeOverlay","details"]
    ]).flat());
  }
});

test("a live terminal without a pane is peeked, including parked root agents", () => {
  for (const parent of [null,"parent-agent"]) {
    const {view,cx,jobs}=setup();
    state.terminals=[{address:"existing",parent,state:"live",status:"idle"}];
    view.open({id:"live",kind:"agent",terminal:"existing",session:"codex:live",cwd:"/work"},cx);
    assert.equal(jobs.length,0);
    assert.deepEqual(state.calls,[["terminal.peek",{terminal:"existing"}]]);
  }
});

test("an exited terminal does not prevent resuming its saved conversation", async () => {
  const {view,cx,jobs}=setup();
  state.terminals=[{address:"old",parent:null,state:"exited",status:"idle"}];
  state.panes=[{pane:"old-pane",terminal:"old",tab:"old-tab"}];
  const calls=[];view.cli=async args=>{calls.push(args);return "Resumed";};
  view.open({id:"old",kind:"agent",terminal:"old",session:"codex:old",cwd:"/work"},cx);
  await jobs.shift()(cx);
  assert.deepEqual(calls,[["open","/work","--resume","codex:old"]]);
});

test("repeated clicks while a saved session is resuming launch only once", async () => {
  const {view,cx,jobs}=setup();
  const row={id:"old",kind:"agent",session:"codex:old",cwd:"/work",state:"stopped"};
  let finish;
  const calls=[];view.cli=args=>{calls.push(args);return new Promise(resolve=>{finish=resolve;});};
  view.open(row,cx);
  view.open(row,cx);
  assert.equal(jobs.length,1);
  const pending=jobs.shift()(cx);
  view.open(row,cx);
  assert.equal(jobs.length,0);
  assert.deepEqual(calls,[["open","/work","--resume","codex:old"]]);
  finish("Resumed");await pending;
});

test("removing a stopped conversation persists per worktree and does not stop or delete its transcript", () => {
  const row={kind:"agent",id:"saved",session:"codex:old",cwd:"/a/work",state:"stopped"};
  const tree={kind:"tree",id:"tree",cwd:row.cwd,tree:"work",task:"Demo",children:[row]};
  const {view,cx}=setup({props:{form:"menu",row,tree,overlay:"menu"}});
  assert.deepEqual(view.menuItems.map(item=>item.id),["resume-agent","new-agent","remove-agent"]);
  view.chooseMenu(cx,"remove-agent");
  assert.equal(view.agentVisible(row,tree),false);
  assert.equal(view.agentVisible({...row,cwd:"/b/work"},{...tree,cwd:"/b/work"}),true);
  assert.deepEqual(state.hcCalls,[]);assert.deepEqual(state.execs,[]);assert.deepEqual(state.writes,[]);
  const removed=state.shared.get("berbr.removedAgents");
  const next=setup({data:{rows:[]}});state.shared.set("berbr.removedAgents",removed);
  const task={kind:"task",id:"task",children:[tree]};
  assert.equal(next.view.detailItems(task).filter(item=>item.type==="agent").length,0);
  assert.ok(state.calls.length===0);
});

test("agent removal confirms interruption and hides the saved session only after a successful stop", async () => {
  const row={kind:"agent",id:"live",session:"codex:live",cwd:"/work",terminal:"active"};
  for(const code of [1,0]) {
    const {view,cx,jobs}=setup({props:{form:"stop-agent",remove:true,row,terminal:"active",overlay:"confirm"}});
    state.hcResult={code,stdout:"",stderr:code ? "cannot stop" : ""};
    assert.ok(text(view.render(cx)).includes("Remove agent from branch?"));
    click(byId(view.render(cx),"stop-agent"),cx);await jobs.shift()(cx);
    assert.deepEqual(state.hcCalls,[["kill","active"]]);
    assert.equal(view.agentVisible(row),code!==0);
    assert.deepEqual(state.writes,[]);
  }
});

test("loose worktrees include all their saved agents and keep a remembered title and icon after stopping", () => {
  const row={kind:"agent",id:"a",role:"primary",session:"codex:a",cwd:"/work",terminal:"active",label:"Old"};
  const tree={kind:"tree",id:"tree",cwd:"/work",tree:"work",children:[row]};
  const {view}=setup({data:{rows:[tree]}});
  state.agents=[{address:"active",status:"idle",title:"Implement feature",program:{name:"Codex",icon:"/codex.png"}}];
  view.rememberAgents(view.data);
  const stopped={...row,state:"stopped",terminal:null,label:"Codex · date · a"};
  view.data={rows:[{...tree,children:[stopped,{...stopped,id:"b",session:"codex:b"}]}]};state.agents=[];
  const items=view.looseItems(view.data.rows[0]).filter(item=>item.type==="agent");
  assert.equal(items.length,2);assert.ok(items.every(item=>item.nested));
  const rendered=view.detailRow(theme(),items[0]);
  assert.ok(text(rendered).includes("Implement feature"));
  assert.ok(nodes(rendered).some(node=>Object.hasOwn(node,"asset") && node.asset.path==="/codex.png"));
});

test("a removed conversation reappears when resumed and stays visible after closing again", () => {
  const row={kind:"agent",id:"a",cwd:"/work",session:"codex:a",terminal:null,state:"stopped"};
  const tree={kind:"tree",id:"tree",cwd:"/work",children:[row]};
  const {view}=setup({data:{rows:[tree]}});view.forgetAgent(row,tree);
  assert.equal(view.agentVisible(row,tree),false);
  const resumed={...row,state:"idle",terminal:"new-terminal"};
  state.agents=[{address:"new-terminal",status:"idle",title:"Resumed"}];
  assert.equal(view.agentVisible(resumed,tree),true);
  view.rememberAgents({rows:[{...tree,children:[resumed]}]});
  state.agents=[];assert.equal(view.agentVisible(row,tree),true);
});

test("ambiguous saved sessions cannot be resumed from stopped rows", () => {
  const row={id:"ambiguous",kind:"agent",session:"codex:id",cwd:"/work",resume_blocked:true,state:"stopped"};
  const {view,cx,jobs}=setup();view.open(row,cx);
  assert.equal(jobs.length,0);assert.match(view.error,/running agent may be using/);
});

test("only primary agents are inline; branch menus open session history and service sessions", async () => {
  const saved=(id,role)=>({kind:"agent",id,label:id,role,session:`codex:${id}`,cwd:"/work",state:"stopped",terminal:null});
  const root={...saved("Review product code","primary"),terminal:"root",state:"idle"};
  const helper={...saved("Implement a helper task","helper"),terminal:"child",state:"working"};
  const old=saved("Old session",null), closed=saved("Primary stopped","primary"), deadHelper=saved("Stopped helper","helper");
  const tree={kind:"tree",id:"tree",tree:"work",task:"Demo",cwd:"/work",children:[root,helper,old,closed,deadHelper]};
  const task={kind:"task",id:"task",task:"Demo",children:[tree]};
  const {view,cx}=setup({data:{rows:[task]}});
  state.agents=[{address:"root",status:"idle"},{address:"child",status:"blocked"}];
  let items=view.detailItems(task);
  assert.deepEqual(items.filter(i=>i.type==="agent").map(i=>i.row.id),[root.id,closed.id]);
  assert.ok(!items.some(i=>i.type==="disclosure" && i.label==="Session history"));
  assert.deepEqual(view.looseItems({...tree,task:null}).filter(i=>i.type==="agent").map(i=>i.row.id),[root.id,closed.id]);
  view.openRowMenu(tree,cx);
  const menuSpec=state.overlays.at(-1);assert.equal(menuSpec.props.hasHistory,true);
  const historyMenu=setup({props:menuSpec.props});
  historyMenu.view.chooseMenu(historyMenu.cx,"session-history");
  const historySpec=state.overlays.at(-1);assert.equal(historySpec.props.form,"session-history");
  const history=setup({props:historySpec.props});
  const historyRendered=history.view.render(history.cx);
  assert.ok(text(historyRendered).includes("Session history"));
  assert.ok(text(historyRendered).includes(old.label));
  assert.ok(!text(historyRendered).includes(closed.label));
  const calls=[];history.view.cli=async args=>{calls.push(args);return "Resumed";};
  click(byId(historyRendered,`history-session/${old.id}`),history.cx);
  await history.jobs.shift()(history.cx);
  assert.deepEqual(calls,[["open","/work","--resume",old.session]]);
  assert.deepEqual(view.serviceEntries(tree).map(i=>i.row.id),[helper.id,deadHelper.id]);
  const popup=setup({props:{form:"menu",row:tree}});
  popup.view.chooseMenu(popup.cx,"service-sessions");
  const spec=state.overlays.at(-1);assert.equal(spec.props.form,"service-sessions");
  const services=setup({props:spec.props});
  state.terminals=[{address:"child",parent:"root",state:"live",status:"working",title:"Working helper"}];
  const rendered=services.view.render(services.cx);
  assert.ok(text(rendered).includes("Working helper"));assert.ok(text(rendered).includes("Stopped helper"));
  assert.ok(!text(rendered).includes("Primary stopped"));
  click(byId(rendered,`service/${helper.id}`),services.cx);
  assert.deepEqual(state.calls.at(-1),["terminal.peek",{terminal:"child"}]);
});

test("session roles survive panel reload and closing, including sessions with a runtime alias", () => {
  const primary={kind:"agent",id:"a",cwd:"/work",session:"codex:a",terminal:"a",role:"primary"};
  const helper={kind:"agent",id:"b",cwd:"/work",session:"codex:b",terminal:"b",role:"helper",session_aliases:["codex:fork"]};
  const tree={kind:"tree",id:"tree",cwd:"/work",tree:"work",children:[primary,helper]};
  const first=setup({data:{rows:[tree]}});first.view.rememberAgents(first.view.data);
  const roles=state.shared.get("berbr.agentRoles");
  const next=setup();state.shared.set("berbr.agentRoles",roles);
  const closed={...tree,children:[{...primary,terminal:null,role:null,state:"stopped"},
    {...helper,terminal:null,role:null,state:"stopped"},{...helper,id:"fork",session:"codex:fork",terminal:null,role:null,state:"stopped"}]};
  next.view.rememberAgents({rows:[closed]});
  assert.deepEqual(next.view.agentGroups(closed.children.map(row=>({row})),closed).primary.map(i=>i.row.id),["a"]);
  assert.deepEqual(next.view.serviceEntries(closed).map(i=>i.row.id),["b","fork"]);
  assert.ok(next.view.looseItems(closed).every(i=>i.type!=="disclosure"));
});


test("resuming a helper in a top-level terminal preserves its service role and aliases", () => {
  const resumed={kind:"agent",id:"helper",cwd:"/work",session:"codex:new",session_aliases:["codex:old"],terminal:"top",role:"primary"};
  const tree={kind:"tree",id:"tree",cwd:"/work",tree:"work",children:[resumed]};
  const {view}=setup({data:{rows:[tree]}});
  state.shared.set("berbr.agentRoles",{"/work\ncodex:old":"helper"});
  view.rememberAgents(view.data);
  assert.equal(resumed.role,"helper");
  assert.equal(state.shared.get("berbr.agentRoles")["/work\ncodex:new"],"helper");
  assert.equal(view.agentGroups([{row:resumed}],tree).primary.length,0);
  assert.equal(view.serviceEntries(tree).length,1);
});

test("service resume forwards its role and explicit launch roles can replace remembered roles", async () => {
  const row={kind:"agent",id:"saved",session:"codex:old",cwd:"/work",role:"helper",state:"stopped"};
  const {view,cx,jobs}=setup();const calls=[];
  view.cli=async args=>{calls.push(args);return "Resumed";};
  view.open(row,cx);await jobs.shift()(cx);
  assert.deepEqual(calls,[["open","/work","--resume","codex:old","--role","helper"]]);
  state.shared.set("berbr.agentRoles",{"/work\ncodex:old":"helper"});
  const promoted={...row,role:"primary",role_explicit:true,terminal:"root"};
  view.rememberAgents({rows:[{kind:"tree",cwd:"/work",children:[promoted]}]});
  assert.equal(promoted.role,"primary");
  assert.equal(state.shared.get("berbr.agentRoles")["/work\ncodex:old"],"primary");
});

test("removing every service session hides the service menu", () => {
  const helper={kind:"agent",id:"helper",session:"codex:old",cwd:"/work",role:"helper",state:"stopped"};
  const tree={kind:"tree",id:"tree",tree:"work",cwd:"/work",children:[helper]};
  const {view,cx}=setup({data:{rows:[tree]}});
  view.forgetAgent(helper,tree);view.openRowMenu(tree,cx);
  assert.equal(state.overlays.at(-1).props.hasService,false);
  const menu=setup({props:{...state.overlays.at(-1).props,form:"menu"}});
  assert.ok(!menu.view.menuItems.some(item=>item.id==="service-sessions"));
});


test("branch history menu excludes removed sessions and is hidden when empty", () => {
  const old={kind:"agent",id:"old",session:"codex:old",cwd:"/work",state:"stopped"};
  const tree={kind:"tree",id:"tree",tree:"work",cwd:"/work",children:[old]};
  const {view,cx}=setup({data:{rows:[tree]}});
  view.forgetAgent(old,tree);view.openRowMenu(tree,cx);
  const spec=state.overlays.at(-1);
  assert.equal(spec.props.hasHistory,false);
  const menu=setup({props:spec.props});
  assert.ok(!menu.view.menuItems.some(item=>item.id==="session-history"));
});

test("GitHub-only new task shows issues, hides Jira creation, and submits a qualified issue", () => {
  const key = "github.com/demo/repo#42";
  const {view,cx} = setup({props:{form:"new",project:"demo",projects:["demo"],
    integrations:{demo:{github:true,jira:false}},tickets:{demo:[{key,title:"Fix login"}]}}});
  let root = view.render(cx);
  assert.ok(byId(root,"source-github"));
  assert.equal(byId(root,"source-jira"),undefined);
  assert.equal(byId(root,"new-jira-ticket"),undefined);
  click(byId(root,"source-github"),cx);
  root = view.render(cx);
  assert.ok(text(root).includes("Fix login"));
  click(byId(root,`new-ticket-${key}`),cx);
  let args;
  view.perform = (_cx,values) => {args=values;};
  view.submitNew(cx);
  assert.deepEqual(args,["start",key,"--bg","--agent","codex"]);
});

test("GitHub PR and issue links use GitHub labels and preserve the PR number", () => {
  const {view} = setup();
  const pr = {kind:"mr",provider:"github",label:"#7 Demo",url:"https://github.com/demo/repo/pull/7",state:"open"};
  const issue = {kind:"ticket",provider:"github",target:"github.com/demo/repo#1",url:"https://github.com/demo/repo/issues/1"};
  assert.equal(view.externalLink(theme,"pr-link",pr).attributes.tooltip[0],"#7 Demo\nOpen #7 in GitHub");
  assert.equal(view.externalLink(theme,"issue-link",issue).attributes.tooltip[0],"Open github.com/demo/repo#1 in GitHub");
});

test("switching Jira and GitHub clears the previous provider selection before typed input", () => {
  const gh = "github.com/demo/repo#42";
  const {view,cx} = setup({props:{form:"new",project:"demo",projects:["demo"],
    integrations:{demo:{jira:true,github:true}},tickets:{demo:[{key:"DEMO-1",title:"Jira issue"},{key:gh,title:"GitHub issue"}]}}});
  click(byId(view.render(cx),"source-jira"),cx);
  click(byId(view.render(cx),"new-ticket-DEMO-1"),cx);
  assert.equal(view.ticket,"DEMO-1");
  click(byId(view.render(cx),"source-github"),cx);
  assert.equal(view.ticket,null);
  view.values.title=gh;
  let args;
  view.perform = (_cx,values) => {args=values;};
  view.submitNew(cx);
  assert.deepEqual(args,["start",gh,"--bg","--agent","codex"]);
  click(byId(view.render(cx),`new-ticket-${gh}`),cx);
  click(byId(view.render(cx),"source-jira"),cx);
  assert.equal(view.ticket,null);
  view.values.title="DEMO-2";
  view.submitNew(cx);
  assert.deepEqual(args,["start","DEMO-2","--bg","--agent","codex"]);
});

test("first-run setup connects the chosen repository and preserves the form on errors", async () => {
  const {view, cx, jobs} = setup({data:{setup_required:true, rows:[]}});
  const root = view.render(cx);
  assert.match(text(root), /Welcome to Berbr/);
  view.values.repo = '/home/demo/repo with spaces';
  view.values.projectName = 'demo';
  view.setupAgent = 'claude';
  state.execHandler = async (_program, argv) => {
    assert.deepEqual(argv.slice(argv.indexOf('init')), ['init','--repo','/home/demo/repo with spaces','--agent','claude','--name','demo']);
    return {code:1, stdout:'', stderr:'Repository unavailable'};
  };
  click(byId(root,'setup-connect'), cx);
  assert.equal(view.busy,true);
  await jobs.shift()(cx);
  assert.equal(view.busy,false);
  assert.match(view.error,/Repository unavailable/);
  assert.equal(view.values.repo,'/home/demo/repo with spaces');
  assert.equal(view.data.setup_required,true);
});

test("connecting while a cached refresh is pending starts a fresh snapshot", async () => {
  const {view, cx, jobs} = setup({data:{setup_required:true, rows:[]}});
  view.values.repo = '/home/demo/repo';
  view.loading = true; view.load = 5;
  state.execHandler = async (_program, args) => ({code:0,stderr:'',stdout:JSON.stringify(args.includes('init')
    ? {project:'demo',cwd:'/home/demo/repo'} : {project:'demo',projects:[{name:'demo',agent:'codex'}],rows:[],warnings:[]})});
  view.submitSetup(cx);
  await jobs.shift()(cx);
  assert.ok(view.load > 5);
  assert.equal(jobs.length,1);
  await jobs.shift()(cx);
  assert.equal(view.loading,false);
  assert.equal(view.project,'demo');
  assert.equal(view.data.setup_required,undefined);
  assert.equal(state.execs.length,2);
});

test("a fresh panel without a saved project loads its setup snapshot", async () => {
  const {view,cx,jobs} = setup({data:null,keepJobs:true});
  state.execHandler = async () => ({code:0,stderr:'',stdout:JSON.stringify({setup_required:true,project:null,projects:[],rows:[],warnings:[]})});
  await jobs.shift()(cx);
  assert.equal(view.error,null);
  assert.equal(view.data.setup_required,true);
  assert.match(text(view.render(cx)),/Welcome to Berbr/);
});

test("setup replaces a previously selected project when its config was removed", async () => {
  const {view,cx,jobs} = setup({data:null,props:{project:'old-project'},keepJobs:true});
  state.shared.set('berbr.project','old-project');
  state.execHandler = async () => ({code:0,stderr:'',stdout:JSON.stringify({setup_required:true,project:null,projects:[],rows:[],warnings:[]})});
  await jobs.shift()(cx);
  assert.equal(view.error,null);
  assert.equal(view.project,null);
  assert.equal(view.data.setup_required,true);
});


test("resource controls precede content, History groups closed tickets, and toggles exclude hidden artifact polling", async () => {
  const task = {...artifactTask(), note:"/note.md", children:[
    {id:"tree", kind:"tree", tree:"feature", children:[]},
    {id:"old-mr", kind:"mr", label:"!1 Previous change", state:"merged", url:"https://gitlab.example/mr/1"},
    {id:"old-ticket", kind:"ticket", target:"DEMO-1", state:"closed", url:"https://jira.example/DEMO-1"},
  ]};
  const {view, cx, jobs, timers, key} = setup({data:{rows:[task]}});
  view.cli = async () => JSON.stringify({project:view.project, task:task.task, path:task.artifacts, entries:[artifactEntry("report.md")]});
  view.showDetails(task, cx); await jobs.shift()(cx);
  const footerId = `${task.id}/resources`, historyId = `${task.id}/disclosure/history`, artifactsId = `${task.id}/artifacts/header`;
  let root = view.render(cx);
  assert.match(text(byId(root, footerId)), /Note.*Artifacts.*1.*History.*2.*⋯/);
  assert.doesNotMatch(text(byId(root, footerId)), /Artifacts 0/);
  assert.ok(nodes(root).indexOf(byId(root, footerId)) < nodes(root).indexOf(byId(root, `${task.id}/artifact/report.md`)));
  view.selected = historyId; key("enter");
  root = view.render(cx);
  assert.ok(view.history.has(task.id));
  assert.ok(view.artifactHidden.has(task.artifacts));
  assert.equal(view.artifactCollapsed.has(task.artifacts), false);
  assert.equal(byId(root, `${task.id}/artifact/report.md`), undefined);
  assert.match(text(root), /MRs · 1.*!1.*Tickets · 1.*DEMO-1/);
  assert.equal(byId(root, `${task.id}/closed-tickets`), undefined);
  const navigable = view.rows().filter(item => item.parent?.id === task.id);
  for (const item of navigable) assert.ok(byId(root, item.id), item.id);
  assert.ok(navigable.findIndex(item => item.id === historyId) < navigable.findIndex(item => item.row?.id === "old-ticket"));
  const poll = timers.find(timer => timer.ms === 5000).fn;
  poll(cx); assert.equal(jobs.length, 0);
  click(byId(root, artifactsId), cx); await jobs.shift()(cx);
  assert.equal(view.history.has(task.id), false);
  assert.equal(view.rows().some(item => item.historical), false);
  assert.ok(byId(view.render(cx), `${task.id}/artifact/report.md`));
  click(byId(view.render(cx), artifactsId), cx);
  assert.equal(view.rows().some(item => item.resource), false);
  assert.ok(JSON.parse(storage.get("berbr.artifacts.collapsed")).includes(task.artifacts));
});

test("a historical MR jump closes Artifacts, reveals History and selects the MR", async () => {
  const task = {...artifactTask(), children:[{id:"old-mr", kind:"mr", state:"merged", label:"!1 Old MR"}]};
  const {view, cx, jobs, timers} = setup({data:{rows:[task]}});
  view.cli = async () => JSON.stringify({project:view.project, task:task.task, path:task.artifacts, entries:[]});
  state.shared.set("berbr.jumpTarget", {project:view.project, task:task.id, row:"old-mr", kind:"mr"});
  view.receiveJump(cx);
  assert.equal(view.chosen().row.id, "old-mr");
  assert.ok(view.history.has(task.id));
  assert.ok(view.artifactHidden.has(task.artifacts));
  assert.equal(view.artifactCollapsed.has(task.artifacts), false);
  while (jobs.length) await jobs.shift()(cx);
  timers.find(timer => timer.ms === 5000).fn(cx);
  assert.equal(jobs.length, 0);
  assert.equal(view.detailItems(task).some(item => item.type === "artifact-tools"), false);
});

test("Add ticket remains available through the task menu without open ticket chips", () => {
  const task = {id:"task", kind:"task", task:"demo", project:"demo", children:[
    {id:"ticket", kind:"ticket", target:"DEMO-1", state:"closed"},
    {id:"tree", kind:"tree", tree:"feature", cwd:"/work/feature", children:[]},
  ]};
  const panel = setup({data:{rows:[task]}});
  panel.view.showDetails(task, panel.cx);
  assert.equal(byId(panel.view.render(panel.cx), "task/add-ticket"), undefined);
  click(byId(panel.view.render(panel.cx), "task/action/menu"), panel.cx);
  const menu = setup({props:state.overlays.at(-1).props});
  menu.view.chooseMenu(menu.cx, "add-ticket");
  const form = state.overlays.at(-1).props;
  assert.equal(form.form, "ticket");
  assert.equal(form.project, "demo");
  assert.deepEqual(form.tickets, ["DEMO-1"]);
  assert.equal(form.trees[0].cwd, "/work/feature");
});


test("expanded blocked-agent cards render the question before task resources using native builder contracts", async () => {
  const {view, cx, task, card} = await waitingPanel();
  view.showDetails(task, cx);
  const root = view.render(cx), prompt = byId(root, card.id), footer = byId(root, `${task.id}/resources`);
  assert.match(text(prompt), /Which colour/);
  assert.ok(nodes(root).indexOf(prompt) < nodes(root).indexOf(footer));
  assert.equal(nodes(root).filter(node => node.attributes.id?.[0] === card.id).length, 1);
});


test("History and historical ticket jumps hide artifacts without saving a different collapse preference", async () => {
  const first = {...artifactTask(), children:[{id:"old-ticket", kind:"ticket", target:"DEMO-1", state:"closed"}]};
  const second = {...artifactTask("/artifacts/second"), id:"task:second", task:"second"};
  const {view, cx, jobs, key} = setup({data:{rows:[first, second]}});
  view.cli = async args => JSON.stringify({project:view.project, task:args[1], path:args[1] === first.task ? first.artifacts : second.artifacts, entries:[]});
  view.showDetails(first, cx); await jobs.shift()(cx);
  view.selected = `${first.id}/disclosure/history`; key("enter");
  assert.equal(view.artifactCollapsed.has(first.artifacts), false);
  view.showDetails(second, cx); await jobs.shift()(cx);
  click(byId(view.render(cx), `${second.id}/artifacts/header`), cx);
  assert.deepEqual(JSON.parse(storage.get("berbr.artifacts.collapsed")), [second.artifacts]);
  state.shared.set("berbr.jumpTarget", {project:view.project, task:first.id, row:"old-ticket", kind:"ticket"});
  view.receiveJump(cx);
  assert.equal(view.chosen().row.id, "old-ticket");
  assert.ok(view.history.has(first.id));
  assert.equal(jobs.length, 0);
  assert.deepEqual(JSON.parse(storage.get("berbr.artifacts.collapsed")), [second.artifacts]);
  const restored = setup({data:{rows:[first]}, artifactCollapsed:[second.artifacts], saved:first.id});
  assert.ok(restored.view.detailItems(first).some(item => item.type === "artifacts" && item.expanded));
});

test("unmatched waiting prompts precede resource controls in both navigation and render", async () => {
  const {view, cx, task, card} = await waitingPanel();
  task.children[0].children[0].role = "helper";
  view.showDetails(task, cx);
  assert.equal(view.detailItems(task).some(item => item.type === "agent"), false);
  const root = view.render(cx), rows = view.rows();
  const footer = rows.find(row => row.footer);
  assert.ok(rows.findIndex(row => row.id === card.id) < rows.findIndex(row => row.id === footer.id));
  assert.ok(nodes(root).indexOf(byId(root, card.id)) < nodes(root).indexOf(byId(root, footer.id)));
});

test("expanded resource selection stays visible and the task menu preserves its keyboard origin", async () => {
  const task = {...artifactTask(), children:[{id:"tree", kind:"tree", tree:"feature", children:[]}]};
  const {view, cx, jobs, key} = setup({data:{rows:[task]}});
  view.cli = async () => JSON.stringify({project:view.project, task:task.task, path:task.artifacts, entries:[]});
  view.showDetails(task, cx); await jobs.shift()(cx);
  const header = `${task.id}/artifacts/header`, menu = `${task.id}/action/menu`;
  view.selected = header;
  assert.equal(byId(view.render(cx), header).attributes.bg[0], "selected");
  view.selected = menu; key("enter");
  assert.equal(state.overlays.at(-1).props.form, "menu");
  assert.equal(view.selected, menu);
  key("up"); assert.equal(view.selected, header);
});

test("linked tickets follow the single MR link, open their own URL, and unlinked tickets remain above branches", async () => {
  const mr = {id:"mr", kind:"mr", label:"!42 Implement cache", state:"opened", ci:"running", url:"https://git/demo/-/merge_requests/42"};
  const ticket = {id:"ticket", kind:"ticket", target:"DEMO-42", label:"DEMO-42 Keep the cache", state:"In review", url:"https://jira/browse/DEMO-42"};
  const free = {...ticket, id:"free", target:"DEMO-43", label:"DEMO-43 Follow up"};
  const task = {id:"task", kind:"task", task:"demo", children:[{id:"tree", kind:"tree", label:"branch", children:[mr]}, ticket, free]};
  const {view, cx, jobs} = setup({data:{rows:[task], merge_requests:[{...mr, tickets:[ticket.target]}]}});
  view.setExpanded(task.id, cx);
  const root = view.render(cx), metadata = byId(root, "task/tree/tree/metadata");
  assert.match(text(metadata), /!42.*CI running.*DEMO-42/);
  assert.equal(byId(metadata, "task/tree/tree/ci"), undefined);
  assert.equal(byId(root, "task/ticket"), undefined);
  assert.equal(byId(root, "task/free"), undefined);
  click(byId(root, "task/disclosure/tickets"), cx);
  assert.ok(byId(view.render(cx), "task/free"));
  const link = byId(metadata, "task/tree/tree/ticket/DEMO-42");
  assert.match(link.attributes.tooltip[0], /Keep the cache\nOpen DEMO-42 in Jira/);
  let stopped = false;
  click(link, {...cx, stop_propagation() {stopped = true;}});
  assert.ok(stopped);
  await jobs.shift()(cx);
  assert.deepEqual(state.execs.at(-1)[1], [ticket.url]);
  assert.equal(view.expanded, task.id);
  view.addTicket(task);
  assert.deepEqual(state.overlays.at(-1).props.tickets, ["DEMO-42", "DEMO-43"]);
});

test("tickets linked only to history remain discoverable and jumps select their MR", () => {
  const old = {id:"old", kind:"mr", label:"!1 Previous", state:"merged", url:"https://git/mr/1"};
  const open = {id:"open", kind:"ticket", target:"DEMO-1", state:"Open", url:"https://jira/DEMO-1", children:[old]};
  const closed = {id:"closed", kind:"ticket", target:"DEMO-2", state:"Closed", url:"https://jira/DEMO-2", children:[old]};
  const task = {id:"task", kind:"task", children:[open, closed]};
  const {view, cx} = setup({data:{rows:[task]}});
  view.setExpanded(task.id, cx);
  assert.match(text(byId(view.render(cx), "task/disclosure/tickets")), /Tickets without MR · 1/);
  view.ticketLists.add(task.id);
  assert.ok(byId(view.render(cx), "task/open"));
  for (const ticket of [open, closed]) {
    view.history.clear();
    state.shared.set("berbr.jumpTarget", {project:view.project, task:task.id, row:ticket.id, kind:"ticket"});
    view.receiveJump(cx);
    assert.ok(view.history.has(task.id));
    assert.equal(view.chosen().row.id, old.id);
    const root = view.render(cx);
    assert.ok(byId(root, `task/mr/old/ticket/${ticket.target}`));
    assert.equal(byId(root, "task/open"), undefined);
    assert.equal(view.rows().some(item => item.type === "ticket"), false);
  }
});

test("mouse resource clicks release selection highlight immediately while keyboard selection stays visible", async () => {
  const task = {...artifactTask(), children:[{kind:"mr", id:"old", state:"merged", label:"!1 Old"}]};
  const {view, cx, jobs, key} = setup({data:{rows:[task]}});
  view.cli = async () => JSON.stringify({project:view.project, task:task.task, path:task.artifacts, entries:[]});
  view.showDetails(task, cx); await jobs.shift()(cx);
  for (const id of [`${task.id}/artifacts/header`, `${task.id}/disclosure/history`]) {
    // Start closed, then open and close using the same pointer handlers as the native UI.
    view.history.clear(); view.artifactCollapsed.add(task.artifacts);
    let control = byId(view.render(cx), id);
    control.attributes.on_hover[0](true, cx); click(control, cx);
    click(byId(view.render(cx), id), cx);
    control = byId(view.render(cx), id);
    control.attributes.on_hover[0](false, cx);
    assert.equal(byId(view.render(cx), id).attributes.bg, undefined);
    assert.equal(view.hovered, null);
    assert.equal(view.selected, id, "preserve navigation origin without painting mouse selection");
    key("enter");
    assert.equal(byId(view.render(cx), id).attributes.bg[0], "selected");
  }
});

test("unlinked ticket disclosure starts collapsed, supports keyboard toggle and jump reveals the ticket", () => {
  const ticket = {kind:"ticket", id:"ticket", target:"DEMO-1", state:"Open", url:"https://jira/DEMO-1"};
  const task = {kind:"task", id:"task", task:"demo", children:[ticket]};
  const {view, cx, key} = setup({data:{rows:[task]}});
  view.setExpanded(task.id, cx);
  assert.equal(byId(view.render(cx), "task/ticket"), undefined);
  view.selected = "task/disclosure/tickets"; key("enter");
  assert.ok(byId(view.render(cx), "task/ticket"));
  key("enter");
  assert.equal(byId(view.render(cx), "task/ticket"), undefined);
  state.shared.set("berbr.jumpTarget", {project:view.project, task:task.id, row:ticket.id, kind:"ticket"});
  view.receiveJump(cx);
  assert.ok(byId(view.render(cx), "task/ticket"));
  assert.equal(view.selected, "task/disclosure/tickets");
});

test("ticket context menu detaches from the clicked task and project without deleting or closing tickets", async () => {
  const ticket = {kind:"ticket", id:"ticket", target:"DEMO-1", state:"Open", url:"https://jira/DEMO-1"};
  const task = {kind:"task", id:"task", task:"demo-task", project:"other-project", children:[ticket]};
  const panel = setup({data:{rows:[task]}});
  panel.view.setExpanded(task.id, panel.cx); panel.view.ticketLists.add(task.id);
  const link = byId(panel.view.render(panel.cx), "task/ticket");
  link.attributes.on_mouse_down[1]({}, panel.cx);
  const menu = state.overlays.at(-1).props;
  assert.equal(menu.project, task.project);
  assert.equal(menu.taskRow.task, task.task);
  const {view, cx, jobs} = setup({props:{...menu, form:"menu", overlay:"menu"}});
  assert.ok(view.menuItems.some(item => item.id === "detach-ticket"));
  const calls = [];
  view.cli = async (args, project) => {calls.push({args, project}); return "removed";};
  view.chooseMenu(cx, "detach-ticket");
  await jobs.shift()(cx);
  assert.deepEqual(calls, [{args:["detach", "DEMO-1", "demo-task"], project:"other-project"}]);
  const loose = setup({props:{form:"menu", row:ticket}});
  assert.equal(loose.view.menuItems.some(item => item.id === "detach-ticket"), false);
});

test("top view tabs switch Tasks and MRs in one click with counts and attention dot, and footer scope opens project picker", async () => {
  const {view, cx, jobs, key} = setup({data:mrSnapshot(), props:{project:"demo"}});
  let root = view.render(cx);
  assert.ok(byId(root, "berbr-view-tabs"));
  assert.match(text(byId(root, "tab-tasks")), /Tasks.*1/);
  assert.match(text(byId(root, "tab-mrs")), /MRs.*2/);
  assert.ok(nodes(byId(root, "tab-mrs")).some(node => node.attributes.accessibility_label?.[0] === "Merge requests need attention"));
  click(byId(root, "tab-mrs"), cx);
  assert.equal(view.view, "mrs");
  root = view.render(cx);
  assert.ok(byId(root, "mr-section-needs"));
  assert.ok(byId(root, "mr-section-review"));
  const jumpBtn = byId(root, `${view.rows()[0].id}/task`);
  assert.ok(jumpBtn);
  click(jumpBtn, cx);
  assert.equal(view.view, "tasks");
  assert.equal(view.expanded, "task");

  // Footer project scope popup
  view.cli = async (_args, project) => JSON.stringify(scopedSnapshot(project));
  assert.equal(byId(view.render(cx), "footer-project-scope"), undefined);
  click(byId(view.render(cx), "project-scope"), cx);
  root = view.render(cx);
  assert.ok(byId(root, "footer-project-scope"));
  click(byId(root, "scope-project-other"), cx);
  view.didOnline = true;
  while (jobs.length) await jobs.shift()(cx);
  assert.deepEqual(view.scopeProjects, ["demo", "other"]);
  key("escape");
  assert.equal(view.scopeOpen, false);
});

test("active Herdr space shows Here badge and accent bar without colliding with keyboard selection, and list auto-scrolls", () => {
  const first = {kind:"task", id:"first", task:"First", title:"First task"};
  const second = {kind:"task", id:"second", task:"Second", title:"Second task"};
  const {view, cx, key} = setup({
    data:{rows:[first, second]},
    liveSpaces:[{id:"space-a", name:"First", active:true}, {id:"space-b", name:"Second", active:false}],
  });
  view.selected = second.id;
  const root = view.render(cx);
  const firstRow = byId(root, "task-first");
  const secondRow = byId(root, "task-second");
  assert.ok(text(firstRow).includes("Here"));
  assert.ok(nodes(firstRow).some(node => node.attributes.accessibility_label?.[0] === "Active space"));
  assert.notEqual(firstRow.attributes.bg?.[0], "selected");
  assert.equal(secondRow.attributes.bg?.[0], "selected");
  assert.ok(view.scroll.calls.length > 0);
  const beforeCalls = view.scroll.calls.length;
  key("up");
  view.render(cx);
  assert.ok(view.scroll.calls.length > beforeCalls);
});

test("clean merged worktrees fold alongside active work, expand on demand or jump, and generic waiting titles deduplicate", () => {
  const {view, cx} = setup();
  const task = snapshot.rows[0];
  view.setExpanded(task.id, cx);
  let root = view.render(cx);
  assert.match(text(byId(root, `${task.id}/disclosure/merged-trees`)), /Merged worktrees · 3/);
  state.shared.set("berbr.jumpTarget", {project:"demo", task:task.id, row:"tree-9", kind:"tree"});
  view.receiveJump(cx);
  assert.ok(view.mergedTreesOpen.has(task.id));
  assert.equal(view.selected, `${task.id}/tree/tree-9`);

  // Blocked agent generic waiting title deduplication
  const waitingTask = {id:"w", kind:"task", title:"Upload", children:[
    {id:"wt", kind:"tree", tree:"upload-retry", children:[{id:"ag", kind:"agent", terminal:"t1"}]}]};
  const waitingSetup = setup({data:{rows:[waitingTask]}});
  state.agents = [{address:"t1", pane:"t1", status:"blocked", app:"claude", program:{name:"Claude Code"}, title:"Claude Code · Waiting for your answer", seq:1}];
  const waitingRendered = waitingSetup.view.render(waitingSetup.cx);
  assert.ok(!text(waitingRendered).includes("Waiting for your answer"));
  assert.ok(text(waitingRendered).includes("upload-retry"));
  assert.ok(text(waitingRendered).includes("Waiting for you"));
});

test("expanded task renders a compact 3-item Summary card instead of a raw wall of text, expands on click, and opens Note", () => {
  const task = {
    id:"task:ucp-3", kind:"task", task:"ucp-3", title:"Миграция тоглов на кешируемые конфиги", note:"/notes/ucp-3.md",
    body:"Прочитай полный контекст задачи. Убедись, что новая ветка чистая.\n\n# Миграция тоглов на кешируемые конфиги\n\nЦель — перенести селекторы на кешируемые пути.",
    current_state:[
      "### Решение\nПереведём рекомы на platform_snapshot_index.",
      "### Яндекс Маркет, 2 декабря · t1nw\n4/4 yamarket-base:11.0 проверены.",
      "### VK Ozon, 1 декабря · координатор t1nw\n60/60 одинаковых ответов.",
      "### Avito HNSW, 30 ноября\nMR ai/ucp!20177 открыт.",
      "### Offline Feed !959\n28 селекторов перенесено.",
    ].join("\n\n"),
    current_state_truncated:true,
    children:[{id:"wt-1", kind:"tree", tree:"toggles-cached-configs", cwd:"/work/toggles"}],
  };
  const {view, cx} = setup({data:{version:3, rows:[task]}});
  assert.equal(byId(view.render(cx), `current-state-${task.id}`), undefined);
  view.showDetails(task, cx);
  let rendered = view.render(cx);
  assert.ok(!text(rendered).includes("Прочитай полный контекст"));
  assert.ok(text(rendered).includes("Перенести селекторы на кешируемые пути."));
  let summary = byId(rendered, `current-state-${task.id}`);
  assert.ok(summary);
  assert.ok(text(summary).includes("Summary"));
  assert.ok(text(summary).includes("All 5"));
  assert.ok(text(summary).includes("Решение"));
  assert.ok(text(summary).includes("Яндекс Маркет, 2 декабря"));
  assert.ok(!text(summary).includes("Offline Feed !959"), "collapsed summary shows only top 3 items");
  assert.ok(byId(rendered, `${task.id}/tree/wt-1`), "worktree stays immediately reachable below summary");
  assert.deepEqual(state.reads, [], "expanding never reads note files");

  click(byId(rendered, `current-state-toggle-${task.id}`), cx);
  rendered = view.render(cx);
  summary = byId(rendered, `current-state-${task.id}`);
  assert.ok(text(summary).includes("Less"));
  assert.ok(text(summary).includes("Offline Feed !959"));

  click(byId(rendered, `current-state-note-${task.id}`), cx);
  assert.equal(state.overlays.at(-1).key, "berbr-note");
  assert.equal(state.overlays.at(-1).props.path, "/notes/ucp-3.md");
});
