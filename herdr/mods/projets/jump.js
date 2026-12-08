// Cmd G: one search dialog, four modes.
//   projects      → go to a project (reopens a closed one)
//   create        → name a new project, then pick its folder
//   move          → send the active tab, terminals still running, to a project
//   conversation  → attach a saved agent conversation to the active project
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Input, InputState, ScrollHandle } from "gpui-base";
import { theme, props, shared, setShared, run, closeOverlay, openOverlay, checking, spaces, focused } from "herdr";
import { search, tagColor, normalizeTag, TAG_PALETTE, ownBranches } from "./store.js";
import { store, mutate, mutateProject, CATALOG } from "./actions.js";
import { openProject } from "./board.js";
import { PROVIDERS } from "./conversations.js";
import { ICON } from "./ui.js";

const TITLES = {
  projects: ["GO TO A PROJECT", "Name, tag, MR, ticket, folder…"],
  create: ["NEW PROJECT", "Project name…"],
  move: ["MOVE THE ACTIVE TAB TO…", "Target project, or a new name…"],
  conversation: ["ATTACH A CONVERSATION", "Title, folder, Claude, Codex…"],
  tag: ["PROJECT TAGS", "Type a tag: ↵ adds it, or removes it if already set…"],
};

export function jumpInit(v, cx) {
  v.mode = props()?.mode ?? "projects";
  v.moveTabId = props()?.tab ?? null;            // move a given tab (an agent's) instead of the active one
  v.moveConv = props()?.conversation ?? null;    // move a saved conversation's attachment
  v.moveLabel = props()?.label ?? null;
  v.query = "";
  v.selectedKey = null;
  v.scroll = ScrollHandle.new();
  v.handle = cx.focus_handle();
  v.input = InputState.new({ placeholder: TITLES[v.mode][1] });
  v.input.on("change", (_e, cx) => { v.query = v.input.value(); v.selectedKey = null; v.scroll.scroll_to_item(0); cx.notify(); });
  v.input.on("submit", (_e, cx) => { const r = results(v); choose(v, r[selectedIndex(v, r)], cx); });
  if (checking()) return;
  setShared("projets.jump-open", props()?.overlay ?? null);
  v.input.focus();
  cx.timer.after(50, () => v.input.focus());
}

export function jumpCommand(v, command, cx) {
  if (command === "next" || command === "previous") jumpMove(v, command === "next" ? 1 : -1, cx);
}

export function jumpClose() {
  if (shared("projets.jump-open") === props()?.overlay) setShared("projets.jump-open", null);
}

function close(v) {
  jumpClose();
  closeOverlay(props().overlay);
}

function createRow(v) {
  const name = v.query.trim();
  return name ? { key: "create", create: true, title: `Create project “${name}”`, context: "", name } : null;
}

function results(v) {
  const data = store();
  const active = spaces().find(s => s.active)?.id;
  if (v.mode === "create") return [createRow(v)].filter(Boolean);
  if (v.mode === "tag") {
    const p = data.projects.find(x => x.space === active && !x.closed);
    if (!p) return [];
    const counts = new Map();
    for (const x of data.projects) for (const t of x.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    for (const t of p.tags) counts.set(t, counts.get(t) ?? 1);
    const rows = [...counts.entries()].map(([t, n]) => ({ key: "tag:" + t, tag: t, on: p.tags.includes(t), uses: n,
      title: "#" + t, context: "", boost: p.tags.includes(t) ? 20 : n }));
    const found = search(rows, v.query.replace(/^#/, ""));
    const typed = normalizeTag(v.query);
    if (typed && !counts.has(typed)) found.unshift({ key: "newtag", tag: typed, on: false, newTag: true, title: "Ajouter #" + typed, context: "" });
    return found;
  }
  if (v.mode === "conversation") {
    const p = data.projects.find(x => x.space === active && !x.closed);
    const owner = new Map(data.projects.flatMap(x => x.conversations.map(k => [k, x.name])));
    const rows = (shared(CATALOG) ?? []).filter(r => !p?.conversations.includes(r.key)).map(r => ({
      key: r.key, conv: r, title: r.title, context: `${r.cwd ?? ""} ${r.provider} ${owner.get(r.key) ?? ""}`, owner: owner.get(r.key), boost: r.live ? 8 : 0 }));
    return search(rows, v.query).slice(0, 200);
  }
  let projects = data.projects;
  if (v.mode === "move") projects = projects.filter(p => !p.closed && p.space !== active);
  const rows = projects.map(p => ({
    key: p.id, project: p, title: p.name,
    context: [p.tags.map(t => "#" + t).join(" "), ownBranches(p).join(" "), p.folder, p.notion?.title, p.notion?.status, ...p.mrs.map(m => `${m.title ?? ""} !${m.iid} ${m.branch ?? ""}`)].join(" "),
    boost: p.closed ? -5 : p.space === active ? 0 : 6,
  }));
  const found = search(rows, v.query);
  const c = createRow(v);
  if (c && !found.some(r => r.title.toLowerCase() === v.query.trim().toLowerCase())) found.push(c);
  return found;
}

function selectedIndex(v, r) {
  return Math.max(0, r.findIndex(x => x.key === v.selectedKey));
}

function jumpMove(v, delta, cx) {
  const r = results(v);
  if (!r.length) return;
  const i = Math.max(0, Math.min(r.length - 1, selectedIndex(v, r) + delta));
  v.selectedKey = r[i].key;
  v.scroll.scroll_to_item(i);
  v.input.focus();
  cx.notify();
}

function choose(v, row, cx) {
  if (!row) return;
  const tab = v.moveTabId ?? focused()?.tab ?? spaces().find(s => s.active)?.tabs.find(t => t.active)?.id;
  if (row.create && v.mode !== "move") {
    close(v);
    openOverlay({ mod: "projets", kind: "dialog", width: 560, height: 470, props: { role: "jump", mode: "create", name: row.name } });
    return;
  }
  if (row.create) {
    // The dialog's own tasks stop when it closes: the sidebar does the work.
    setShared("projets.request", { kind: "create", name: row.name, moveTab: v.mode === "move" && !v.moveConv ? tab : null,
      attachConversation: v.mode === "move" ? v.moveConv : null, at: Date.now() });
    close(v);
    run("projets.request");
    return;
  }
  if (v.mode === "tag") {
    const active = spaces().find(s => s.active)?.id;
    const p = store().projects.find(x => x.space === active && !x.closed);
    if (!p) return;
    mutateProject(p.id, x => { x.tags = row.on ? x.tags.filter(t => t !== row.tag) : [...x.tags, row.tag]; });
    // Stay open to set several tags in a row.
    v.query = ""; v.input.set_value(""); v.selectedKey = row.key;
    cx.notify();
    return;
  }
  if (v.mode === "conversation") {
    const active = spaces().find(s => s.active)?.id;
    const p = store().projects.find(x => x.space === active && !x.closed);
    if (p) {
      for (const other of store().projects.filter(x => x.conversations.includes(row.key))) mutateProject(other.id, x => { x.conversations = x.conversations.filter(k => k !== row.key); });
      mutateProject(p.id, x => { x.conversations.unshift(row.key); });
    }
    close(v);
    return;
  }
  if (v.mode === "move" && v.moveConv) {
    const key = v.moveConv;
    mutate(d => {
      for (const p of d.projects) p.conversations = p.conversations.filter(k => k !== key);
      d.projects.find(p => p.id === row.project.id)?.conversations.unshift(key);
    });
    close(v);
    return;
  }
  if (v.mode === "move") {
    setShared("projets.request", { kind: "move", tab, space: row.project.space, at: Date.now() });
    close(v);
    run("projets.request");
    return;
  }
  close(v);
  openProject(row.project);
}

function resultRow(v, row, on, cx) {
  const t = theme();
  let color = t.accent, title = row.title, detail = "";
  if (row.tag) {
    color = tagColor(row.tag);
    detail = row.newTag ? "New tag" : (row.on ? "On this project · ↵ removes it" : "↵ adds it") + ` · ${row.uses} project${row.uses > 1 ? "s" : ""}`;
    title = (row.on ? "✓ " : "") + row.title;
  } else if (row.create) { color = t.done; detail = v.mode === "move" ? (v.moveConv ? "New project, the conversation is attached to it" : "New project, then the tab moves there (agents keep running)") : "New workspace, in the default folder (projects/config.json)"; }
  else if (row.conv) {
    const provider = PROVIDERS[row.conv.provider] ?? PROVIDERS.other;
    color = provider.color;
    const folder = (row.conv.cwd ?? "").replace(/\/$/, "").split("/").pop() || "~";
    detail = [provider.label, folder, row.conv.live ? "Open" : "Saved", row.owner ? "in " + row.owner : null].filter(Boolean).join(" · ");
  } else {
    const p = row.project;
    color = p.tags[0] ? tagColor(p.tags[0]) : t.accent;
    const open = p.mrs.filter(m => m.state === "opened" || m.state === "draft").length;
    detail = [p.tags.map(x => "#" + x).join(" "), open ? open + " MR ouverte" + (open > 1 ? "s" : "") : null,
      p.notion?.status ? "Notion · " + p.notion.status : null, p.closed ? (p.archived ? "Archived" : "No terminal") + " · ↵ reopens" : null].filter(Boolean).join(" · ") || (p.folder ?? "");
  }
  return h_flex().id("jump-" + row.key).h(50).flex_none().px(10).gap(10).items_center().rounded(3)
    .border_l(2).border_color(on ? color : color + "35").bg(on ? t.selected : t.background).hover(s => s.bg(t.hover)).cursor_pointer()
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => choose(v, row, cx))
    .child(row.create ? svg(ICON("plus")).size(12).flex_none().text_color(color) : div().size(6).flex_none().bg(color))
    .child(v_flex().flex_1().min_w(0).gap(4)
      .child(div().truncate().text_size(12.5).text_color(t.foreground).child(title))
      .child(div().truncate().text_size(10).text_color(color).child(detail)))
    .when(Boolean(row.tag) && !row.newTag, el => el.child(swatches(row.tag)))
    .when(on, el => el.child(div().text_size(10).text_color(t.muted).child("↵")));
}

// Colour picker for a tag: the palette, then "auto" (back to the name-derived one).
function swatches(tag) {
  const t = theme(), chosen = store().tagColors?.[tag] ?? null;
  const set = color => mutate(d => {
    d.tagColors ??= {};
    if (color) d.tagColors[tag] = color; else delete d.tagColors[tag];
  });
  const dot = (id, color, label, selected, onClick) => div().id(id).size(15).flex_none().rounded_full()
    .border(selected ? 2 : 1).border_color(selected ? t.foreground : color + "80").bg(color).cursor_pointer()
    .hover(s => s.border_color(t.foreground)).tooltip(label)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); onClick(); });
  return h_flex().gap(4).items_center().flex_none()
    .children(TAG_PALETTE.map((c, i) => dot(`sw-${tag}-${i}`, c, "Color of #" + tag, chosen === c, () => set(c))))
    .child(div().id(`sw-${tag}-auto`).h(15).px(4).flex().flex_none().items_center().rounded(2).border(1)
      .border_color(chosen ? t.border : t.foreground).text_size(8.5).text_color(t.dim).cursor_pointer()
      .tooltip("Automatic color (from the name)").hover(s => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); set(null); }).child("auto"));
}

export function jumpRender(v, cx) {
  const t = theme(), r = results(v), sel = selectedIndex(v, r);
  const key = r[sel]?.key;
  if (key && v.scrolledKey !== key) { v.scrolledKey = key; v.scroll.scroll_to_item(sel); }
  const projectName = store().projects.find(x => x.space === spaces().find(s => s.active)?.id && !x.closed)?.name ?? "";
  const title = v.mode === "tag" ? "TAGS OF “" + projectName.slice(0, 40) + "”" : v.mode === "move" && v.moveLabel ? "MOVE “" + v.moveLabel.slice(0, 40) + "” TO…" : TITLES[v.mode][0];
  return v_flex().id("projets-jump").track_focus(v.handle).size_full().min_h(0).p(16).gap(10).bg(t.popover).text_size(12)
    .on_key_down((e, cx) => {
      if (e.key === "escape") { cx.stop_propagation(); close(v); }
      else if (e.key === "down") { cx.stop_propagation(); jumpMove(v, 1, cx); }
      else if (e.key === "up") { cx.stop_propagation(); jumpMove(v, -1, cx); }
    })
    .child(h_flex().h(22).flex_none().items_center().gap(8)
      .child(div().w(2).h(12).bg(t.accent))
      .child(div().flex_1().text_size(13).font_semibold().text_color(t.foreground).child(title))
      .child(div().id("jump-close").px(5).py(3).text_size(10).text_color(t.dim).cursor_pointer().hover(s => s.bg(t.hover))
        .on_click(() => close(v)).child("Esc")))
    .child(h_flex().h(42).flex_none().px(11).gap(9).items_center().rounded(3).border(1).border_color(t.accent).bg(t.background)
      .child(svg(ICON(v.mode === "create" ? "folder-plus" : "search")).size(15).text_color(t.accent))
      .child(Input.new(v.input).flex_1().h_full().text_size(13).text_color(t.foreground)))
    .child(v_flex().id("jump-results").flex_1().min_h(0).gap(4).overflow_y_scrollbar().track_scroll(v.scroll)
      .when(!r.length, el => el.child(div().p(12).text_size(12).text_color(t.dim)
        .child(v.mode === "create" ? "Type the project name." : v.mode === "tag" ? "Type a tag name." : "No results.")))
      .children(r.map((row, i) => resultRow(v, row, i === sel, cx))))
    .child(h_flex().h(22).flex_none().pt(4).gap(12).items_center().border_t(1).border_color(t.border).text_size(10).text_color(t.dim)
      .child(div().flex_1().child(r.length + " result" + (r.length !== 1 ? "s" : "")))
      .child(div().child("⌘T ↓  ⌘N ↑"))
      .child(div().child(v.mode === "tag" ? "Enter · add / remove   Esc · close" : "Enter · confirm")));
}
