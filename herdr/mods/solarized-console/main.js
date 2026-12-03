import { View, div, svg, image } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, agents, focused, theme, run, props, openOverlay, shared, setShared, layout, home, nextCommand, checking, notify } from "herdr";
import { nextAttentionTarget } from "./attention.js";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) { const found = find(child, id); if (found) return found; }
  return null;
}

function programIcon(program, color) {
  if (!program?.icon) return null;
  return (program.tint ? svg(program.icon).text_color(color) : image(program.icon)).size(13).flex_none();
}

function tabLabel(tab, pane) {
  const conversation = (shared("projects.search-rows") ?? []).find(row => row.terminal === pane?.terminal && row.renamed);
  if (conversation) return conversation.title;
  if (tab.named) return tab.name;
  const title = (pane?.title ?? "").replace(/^\[ [!.] \] /, "").replace(/^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏✦✋⏳✓✔●·\s-]+/u, "").trim();
  return pane?.program?.agent && title && !/^[~/]|^[A-Za-z]:\\/.test(title)
    ? title : pane?.program?.name ?? tab.name ?? "Terminal";
}

export default class SolarizedConsole extends View {
  init(_props, cx) {
    this.scroll = ScrollHandle.new();
    this.openingUntil = {};
    // The tab strip is the single keyboard-command receiver; pane headers
    // are copies of this mod too and must not advance the cycle again.
    if (checking() || props()?.role === "pane") return;
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        if (command === "attention-next") this.focusAttention();
        else if (command === "conversation-search") this.openSearch();
        else if (command === "open-conversation") this.openRequestedConversation();
        cx.notify();
      }
    });
  }

  openSearch() {
    openOverlay({ mod: "conversation-jump", kind: "dialog", width: 680, height: 460,
      props: { rows: shared("projects.search-rows") ?? [] } });
  }

  openRequestedConversation() {
    const requested = shared("projects.open-request");
    if (!requested?.key) return;
    const row = (shared("projects.search-rows") ?? []).find(item => item.key === requested.key) ?? requested;
    if (row.terminal && panes().some(pane => pane.terminal === row.terminal)) {
      delete this.openingUntil[row.key];
      run("agent.focus", { terminal: row.terminal });
      return;
    }
    if (row.runningElsewhere) {
      notify({ title: "Conversation already open", body: "It is active in another client. No second copy was started.", level: "info" });
      return;
    }
    if (this.openingUntil[row.key] > Date.now()) return;
    if (!row.id || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(row.id)
      || !["codex", "claude"].includes(row.provider)) return;
    if (!row.resumable) {
      notify({ title: "Original folder unavailable", body: row.cwd ?? "Cannot find this conversation's folder.", level: "warning" });
      return;
    }
    this.openingUntil[row.key] = Date.now() + 60000;
    const argv = row.provider === "codex" ? ["codex", "--no-daemon", "resume", row.id] : ["claude", "--resume", row.id];
    run("tab.new", { name: row.title, folder: row.cwd, argv });
  }

  focusAttention() {
    const target = nextAttentionTarget(spaces(), agents(), focused()?.tab, shared("projects.completed-tabs") ?? [], shared("projects.completed-terminals") ?? []);
    if (!target) {
      notify({ title: "No tab waiting", body: "No agent needs your input.", level: "info" });
      return;
    }
    if (target.terminal) run("agent.focus", { terminal: target.terminal });
    else {
      run("space.select", { id: target.space });
      run("tab.select", { id: target.tab });
    }
  }

  button(id, icon, label, action) {
    const t = theme();
    return div().id(id).size(25).flex_none().flex().items_center().justify_center().rounded(2)
      .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(label)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); action(); })
      .child(svg(icon).size(13));
  }

  status(status) {
    const t = theme();
    if (status === "working") return svg("mods/workspace-chrome/spinner.svg").size(11).text_color(t.working).spin(1000);
    return div().size(5).rounded_full().bg(t[status] ?? t.dim);
  }

  paneHeader() {
    const t = theme();
    const pane = panes().find(p => p.pane === props()?.pane);
    if (!pane) return div();
    const folder = pane.cwd?.startsWith(home()) ? "~" + pane.cwd.slice(home().length) : pane.cwd;
    const name = pane.name || pane.program?.name || pane.title || "Terminal";
    const status = { working: "WORKING", blocked: "NEEDS YOU", done: "FINISHED", idle: "READY" }[pane.status] ?? "TERMINAL";
    const color = t[pane.status] ?? t.muted;
    return h_flex().id(`console-header-${pane.pane}`).size_full().px(10).gap(8).items_center()
      .bg(t.chrome).border_b(1).border_color(t.border).text_size(11)
      .on_click(() => run("pane.focus", { pane: pane.pane }))
      .child(div().w(2).h(13).bg(pane.focused ? t.accent : t.dim))
      .when(Boolean(pane.program?.icon), el => el.child(programIcon(pane.program, t.muted)))
      .child(div().font_medium().text_color(t.foreground).child(name))
      .child(div().flex_1().truncate().text_size(10).text_color(t.dim).child([folder, pane.branch].filter(Boolean).join(" · ")))
      .child(this.status(pane.status))
      .child(div().mr(5).text_size(8.5).font_family("Geist Mono").text_color(color).child(status))
      .child(this.button(`console-split-right-${pane.pane}`, "mods/pane/split-right.svg", "Split right", () => run("pane.split", { pane: pane.pane, direction: "right" })))
      .child(this.button(`console-split-down-${pane.pane}`, "mods/pane/split-down.svg", "Split down", () => run("pane.split", { pane: pane.pane, direction: "down" })))
      .child(this.button(`console-zoom-${pane.pane}`, `mods/pane/${pane.zoomed ? "unzoom" : "zoom"}.svg`, "Zoom the pane", () => run("pane.zoom", { pane: pane.pane })))
      .child(this.button(`console-close-${pane.pane}`, "mods/pane/close.svg", "Close the pane", () => run("pane.close", { pane: pane.pane })));
  }

  tabStrip() {
    const t = theme();
    const space = spaces().find(s => s.active);
    const tabs = space?.tabs ?? [];
    const all = panes();
    const selected = tabs.findIndex(tab => tab.active);
    if (this.selected !== tabs[selected]?.id) {
      this.selected = tabs[selected]?.id;
      if (selected >= 0) this.scroll.scroll_to_item(selected);
    }
    const panels = shared("workspace.panels") ?? [];
    const root = layout();
    const panel = find(root, "panel"), body = find(root, "panel-body");
    // The tab bar spans the work area: publish its width so the Projets
    // sidebar can tell portrait windows from landscape ones.
    return h_flex().id("console-tabs-root").on_size_change((size) => {
        if (Math.abs((shared("console.tabs-width") ?? 0) - size.width) > 4) setShared("console.tabs-width", Math.round(size.width));
      })
      .size_full().min_w(0).px(12).gap(6).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .on_mouse_up("left", () => { this.pressed = null; })
      .child(h_flex().id("console-tab-scroll").h_full().flex_1().min_w(0).items_center().gap(5)
        .overflow_x_scrollbar().track_scroll(this.scroll)
        .on_size_change((_size, cx) => { if (selected >= 0) { this.scroll.scroll_to_item(selected); cx.notify(); } })
        .children(tabs.map((tab, index) => {
          const lead = all.find(p => p.tab === tab.id && p.program?.agent) ?? all.find(p => p.tab === tab.id);
          return h_flex().id(`console-tab-${tab.id}`).h(29).px(9).gap(7).flex_none().items_center()
            .rounded(2).border(1).border_color(tab.active ? t.accent + "80" : t.border)
            .bg(tab.active ? t.background : t.chrome).text_color(tab.active ? t.foreground : t.muted)
            .hover(s => s.bg(t.hover)).cursor_pointer().text_size(11.5)
            .on_mouse_down("left", (e, cx) => {
              cx.stop_propagation();
              this.pressed = tab.id;
              if (e.click_count === 2) run("tab.rename", { id: tab.id });
            })
            .on_mouse_up("left", (_e, cx) => {
              cx.stop_propagation();
              const source = this.pressed; this.pressed = null;
              if (source && source !== tab.id) run("tab.move", { id: source, index: index + 1 });
              else run("tab.select", { id: tab.id });
            })
            .on_mouse_down("right", (_e, cx) => {
              cx.stop_propagation();
              openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: tab.id, space: space.id } } });
            })
            .child(div().text_size(8.5).font_family("Geist Mono").text_color(tab.active ? t.accent : t.dim).child(String(index + 1).padStart(2, "0")))
            .when(Boolean(lead?.program?.icon), el => el.child(programIcon(lead.program, t.muted)))
            .child(div().max_w(230).truncate().child(tabLabel(tab, lead)))
            .when(Boolean(tab.status), el => el.child(this.status(tab.status)))
            .when(tab.active, el => el.child(this.button(`console-tab-close-${tab.id}`, "mods/pane/close.svg", "Close the tab", () => run("tab.close", { id: tab.id }))));
        })))
      .child(this.button("console-new", "mods/workspace-chrome/plus.svg", "New agent or terminal", () => openOverlay({ mod: "new-menu-projets", kind: "popup", width: 250, height: 512 })))
      .children(["files", "changes"].filter(id => panels.includes(id)).map(id => this.button(`console-${id}`,
        id === "files" ? "mods/files/file.svg" : "mods/changes/changes.svg", id === "files" ? "Files" : "Changes", () => {
          if (!panel?.hidden && body?.active === id) run("layout.hide", { id: "panel" });
          else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
        })))
      .child(div().pl(8).border_l(1).border_color(t.border).text_size(9).font_family("Geist Mono").text_color(t.dim).child(space?.name ?? "WORKSPACE"));
  }

  render() {
    return props()?.role === "pane" ? this.paneHeader() : this.tabStrip();
  }
}
