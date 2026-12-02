import {div} from "gpui-kit";
import {h_flex, v_flex, Popup} from "gpui-base";
import {icon, keyboardControl, worktreeSwitch} from "./ui.js";
import {scopeSummary} from "./scope.js";

export function viewSwitcher(view, t, {openTasks = 0, openMrs = 0, mrAttention = false, hasData = false} = {}) {
  const tab = (key, label, count, alert = false) => {
    const active = view.view === key;
    return keyboardControl(h_flex().id(`tab-${key}`), cx => view.switchView(key, cx), view.busy)
      .flex_1().h(24).px(8).gap(5).min_w(0).items_center().justify_center().rounded(6)
      .when(active, el => el.bg(t.raised).font_medium())
      .text_size(12).text_color(active ? t.foreground : t.muted)
      .cursor_pointer().opacity(view.busy ? 0.4 : 1)
      .hover(el => el.text_color(t.foreground))
      .on_click((_event, cx) => {cx.stop_propagation(); if (!view.busy) view.switchView(key, cx);})
      .child(div().truncate().child(label))
      .when(hasData, el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(String(count))))
      .when(alert, el => el.child(div().flex_none().size(6).rounded_full().bg(t.blocked)
        .tooltip("Merge requests need attention").accessibility_label("Merge requests need attention")));
  };
  return h_flex().id("berbr-view-tabs").flex_1().min_w(0).h(28).p(2).gap(2).items_center()
    .bg(t.background).border_1().border_color(t.border).rounded(8)
    .child(tab("tasks", "Tasks", openTasks))
    .child(tab("mrs", "MRs", openMrs, mrAttention));
}

function projectOption(view, t, id, label, checked, action) {
  return keyboardControl(h_flex().id(id), action, view.busy)
    .h(30).flex_none().px(7).gap(8).items_center().rounded(6).cursor_pointer()
    .hover(el => el.bg(t.hover)).on_click((_event, cx) => {cx.stop_propagation(); if (!view.busy) action(cx);})
    .accessibility_label(`${label}${checked ? ", selected" : ""}`)
    .child(div().size(14).flex_none().rounded(3).border_1().border_color(checked ? t.accent : t.border)
      .when(checked, el => el.child(icon("check", 12).text_color(t.accent))))
    .child(div().flex_1().min_w(0).truncate().text_size(12).child(label));
}

export function scopePicker(view, t) {
  const open = Boolean(view.scopeOpen);
  const projects = view.data?.projects ?? [];
  const selected = view.scopeProjects ?? [view.project].filter(Boolean);
  const summary = scopeSummary(view.scopeProjects, projects, view.project);
  const toggle = cx => {
    if (view.busy || !projects.length) return;
    view.scopeOpen = !open;
    if (view.scopeOpen) view.filtersOpen = false;
    (view.scopeOpen ? view.scopeFocus : view.handle).focus();
    cx.notify();
  };
  const trigger = keyboardControl(h_flex().id("project-scope"), toggle, view.busy || !projects.length)
    .h(28).px(8).gap(5).min_w(0).items_center().rounded(7)
    .when(projects.length > 0, el => el.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)))
    .when(open, el => el.bg(t.raised))
    .text_size(11.5).text_color(open || view.scopeProjects !== null ? t.foreground : t.muted)
    .tooltip(selected.join(", ") || summary)
    .accessibility_label(`Projects: ${summary}`)
    .on_hover(hovered => {view.scopeTriggerHovered = hovered;})
    .on_click((_event, cx) => {cx.stop_propagation(); toggle(cx);})
    .child(icon("folder", 12).text_color(t.dim))
    .child(div().min_w(0).truncate().child(summary))
    .when(projects.length > 0, el => el.child(icon("chevron-down", 10).text_color(t.dim)));
  if (!projects.length) return div().flex_1().min_w(0).flex().items_center().child(trigger);
  const choose = action => cx => {action(cx); view.scopeFocus.focus(); cx.notify();};
  const allChecked = projects.every(project => selected.includes(project.name));
  const menu = v_flex().id("footer-project-scope").w(236).max_h(300).overflow_y_scrollbar().p(6).gap(2)
    .rounded(10).shadow_lg().bg(t.popover).border_1().border_color(t.border).text_color(t.foreground)
    .track_focus(view.scopeFocus)
    .on_mouse_down_out((_event, cx) => {if (view.scopeOpen && !view.scopeTriggerHovered) {view.scopeOpen = false; cx.notify();}})
    .on_key_down((event, cx) => {if (event.key === "escape") {view.scopeOpen = false; view.handle.focus(); cx.stop_propagation(); cx.notify();}})
    .child(div().px(7).pt(3).pb(4).text_size(11).font_medium().text_color(t.dim).child("Projects"))
    .child(projectOption(view, t, "scope-all-projects", "All projects", allChecked, choose(cx =>
      view.setProjectFilter(projects.every(project => (view.scopeProjects ?? [view.project]).includes(project.name)) ? [] : projects.map(project => project.name), cx))))
    .children(projects.map(project => projectOption(view, t, `scope-project-${project.name}`, project.name, selected.includes(project.name), choose(cx => {
      const current = view.scopeProjects ?? [view.project].filter(Boolean);
      view.setProjectFilter(current.includes(project.name) ? current.filter(name => name !== project.name) : [...current, project.name], cx);
    }))));
  return div().flex_1().min_w(0).flex().items_center()
    .child(Popup.new("project-scope-popup", trigger).anchor("bottom_left").when(open, el => el.content(menu)));
}

export function boardFilters(view, t) {
  const open = view.filtersOpen;
  const projects = view.data?.projects ?? [];
  const selected = view.scopeProjects ?? [view.project].filter(Boolean);
  const summary = scopeSummary(view.scopeProjects, projects, view.project);
  const completed = view.view === "mrs" ? view.mrAll : view.all;
  const completedCount = view.view === "mrs" ? view.liveState().mrs.filter(mr => mr.completed).length
    : view.liveState().sections.find(section => section.id === "done").rows.length;
  const filterModified = completed || view.scopeProjects !== null;
  const active = view.view === "mrs" || filterModified;
  const toggle = cx => {
    if (view.busy) return;
    view.filtersOpen = !open;
    if (view.filtersOpen) view.scopeOpen = false;
    (view.filtersOpen ? view.filtersFocus : view.handle).focus(); cx.notify();
  };
  const trigger = keyboardControl(h_flex().id("filters"), toggle, view.busy)
    .relative().size(28).flex_none().items_center().justify_center().rounded(8).cursor_pointer()
    .bg(view.filtersOpen || active ? t.raised : t.surface).text_color(active ? t.foreground : t.dim)
    .hover(el => el.bg(t.hover).text_color(t.foreground))
    .tooltip(`Filters · ${view.view === "mrs" ? "MR" : "Tasks"} · ${summary}`)
    .accessibility_label("Filters").on_click((_event, cx) => {cx.stop_propagation(); toggle(cx);})
    .on_hover(hovered => {view.filtersTriggerHovered = hovered;})
    .child(icon("sliders", 15))
    .when(filterModified, el => el.child(div().absolute().top(5).right(5).size(5).rounded_full().bg(t.accent)));
  const choose = action => cx => {action(cx); view.filtersFocus.focus(); cx.notify();};
  const option = (id, label, checked, action) => projectOption(view, t, id, label, checked, choose(action));
  const heading = label => div().px(7).pt(8).pb(4).text_size(11).font_medium().text_color(t.dim).child(label);
  const separator = () => div().mx(7).my(6).h(1).flex_none().bg(t.border);
  const expand = section => choose(() => {view.filtersSection = view.filtersSection === section ? null : section;});
  const disclosure = (id, label, value, section) => keyboardControl(h_flex().id(id), expand(section), view.busy)
    .h(34).px(7).gap(8).items_center().rounded(6).cursor_pointer().hover(el => el.bg(t.hover))
    .on_click((_event, cx) => {cx.stop_propagation(); if (!view.busy) expand(section)(cx);})
    .child(div().flex_1().min_w(0).text_size(12).child(label))
    .child(div().max_w("55%").min_w(0).truncate().text_size(12).text_color(t.dim).tooltip(value).child(value))
    .child(icon(view.filtersSection === section ? "chevron-down" : "chevron-right", 11).text_color(t.dim));
  const menu = v_flex().id("board-filters").w(292).max_h(520).overflow_y_scrollbar().p(8).gap(2)
    .rounded(12).shadow_lg().bg(t.popover).border_1().border_color(t.border).text_color(t.foreground)
    .track_focus(view.filtersFocus)
    .on_mouse_down_out((_event, cx) => {if (view.filtersOpen && !view.filtersTriggerHovered) {view.filtersOpen = false; cx.notify();}})
    .on_key_down((event, cx) => {if (event.key === "escape") {view.filtersOpen = false; view.handle.focus(); cx.stop_propagation(); cx.notify();}})
    .child(div().px(7).pt(5).pb(4).text_size(14).font_semibold().child("View options"))
    .child(heading("Show"))
    .child(disclosure("filter-view", "View", view.view === "mrs" ? "Merge requests" : "Tasks", "view"))
    .when(view.filtersSection === "view", el => el.children([["tasks", "Tasks"], ["mrs", "Merge requests"]].map(([key, label]) =>
      option(`view-${key}`, label, view.view === key, cx => view.switchView(key, cx)))))
    .child(disclosure("filter-projects", "Projects", summary, "projects"))
    .when(view.filtersSection === "projects", el => el.child(v_flex().id("filter-project-list")
      .h(Math.min(projects.length + 1, 7) * 30).overflow_y_scrollbar()
      .child(option("filter-all-projects", "All projects", projects.length > 0 && projects.every(project => selected.includes(project.name)), cx =>
        view.setProjectFilter(projects.every(project => (view.scopeProjects ?? [view.project]).includes(project.name)) ? [] : projects.map(project => project.name), cx)))
      .children(projects.map(project => option(`filter-project-${project.name}`, project.name, selected.includes(project.name), cx => {
        const current = view.scopeProjects ?? [view.project].filter(Boolean);
        view.setProjectFilter(current.includes(project.name) ? current.filter(name => name !== project.name) : [...current, project.name], cx);
      })))))
    .child(separator()).child(heading("Filters"))
    .child(h_flex().id("toggle-done").min_h(36).px(7).gap(10).items_center()
      .child(div().flex_1().min_w(0).text_size(12).child("Show completed"))
      .child(div().text_size(11).text_color(t.dim).child(String(completedCount)))
      .child(worktreeSwitch(t, completed, (_checked, cx) => view.toggleCompleted(cx), view.busy, "filter-completed")));
  return Popup.new("board-filters-popup", trigger).anchor("top_right")
    .when(view.filtersOpen, el => el.content(menu));
}
