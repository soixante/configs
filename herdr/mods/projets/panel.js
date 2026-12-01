// Right column: the active project's card. Tags, agents and conversations,
// merge requests, Notion ticket, links, free notes.
import { div, svg, image } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, Textarea, TextareaState } from "gpui-base";
import { agents, spaces, theme, run, openOverlay, checking, shared, readTextFile, notify, home } from "herdr";
import { normalizeTag, parseMrUrl, isUrl, linkTitle, tagColor, mrRef, isGithubMr } from "./store.js";
import { store, mutateProject, notesPath, saveText, openUrl, resumeArgv, CATALOG, GITLAB } from "./actions.js";
import { taskTitle } from "./model.js";
import { PROVIDERS } from "./conversations.js";
import { iconButton, statusMark, tagChip, subHeader, MR_COLORS, MR_LABELS, NOTION_COLORS, ICON } from "./ui.js";
import { requestRefresh, archiveProject } from "./board.js";

export function panelInit(v, cx) {
  const field = (placeholder, submit) => {
    const s = InputState.new({ placeholder });
    s.on("submit", (_e, cx) => { submit(s.value().trim(), cx); s.set_value(""); cx.notify(); });
    return s;
  };
  v.tagInput = field("+ tag", value => v.addTag(value));
  v.mrInput = field("URL d’une MR GitLab ou d’une PR GitHub…", value => v.addMr(value));
  v.notionInput = field("Coller l’URL du ticket Notion…", value => v.setNotion(value));
  v.linkInput = field("Coller un lien (Firefox, doc, Figma…)", value => v.addLink(value));
  v.notes = TextareaState.new({ placeholder: "Notes libres, en Markdown…", rows: 8 });
  v.notes.set_auto_grow(8, 40);
  v.notes.on("change", () => { v.notesDirty = true; });
  v.notes.on("blur", () => v.saveNotes());
  v.notesFor = null;
  v.collapsed = {};
  try { v.collapsed = JSON.parse(localStorage.getItem("collapsed-v1") ?? "{}") ?? {}; } catch {}
  v.project = () => {
    const space = spaces().find(s => s.active);
    return space ? store().projects.find(p => p.space === space.id && !p.closed) ?? null : null;
  };
  v.addTag = value => {
    const p = v.project(), tag = normalizeTag(value);
    if (p && tag) mutateProject(p.id, x => { if (x.tags.includes(tag)) return false; x.tags.push(tag); });
  };
  v.addMr = value => {
    const p = v.project(), mr = parseMrUrl(value);
    if (!p) return;
    if (!mr) { notify({ title: "URL de merge request invalide", body: "Attendu : https://gitlab…/groupe/repo/-/merge_requests/123 ou https://github.com/owner/repo/pull/12", level: "warning" }); return; }
    mutateProject(p.id, x => {
      if (x.mrs.some(m => m.url === mr.url)) return false;
      x.ignoredMrs = (x.ignoredMrs ?? []).filter(u => u !== mr.url);
      x.mrs.unshift({ ...mr, title: null, state: "opened" });
    });
    requestRefresh();
  };
  v.setNotion = value => {
    const p = v.project();
    if (!p || !isUrl(value)) return;
    mutateProject(p.id, x => { x.notion = { url: value, title: null }; });
    requestRefresh();
  };
  v.addLink = value => {
    const p = v.project();
    const m = /^(.*?)\s*(https?:\/\/\S+)\s*$/.exec(value);
    if (!p || !m) return;
    mutateProject(p.id, x => {
      if (x.links.some(l => l.url === m[2])) return false;
      x.links.unshift({ url: m[2], title: m[1] || linkTitle(m[2]) });
    });
  };
  v.saveNotes = () => {
    if (!v.notesFor || !v.notesDirty || checking()) return;
    v.notesDirty = false;
    saveText(notesPath(v.notesFor), v.notes.value());
  };
  v.loadNotes = (id, cx) => {
    if (id !== v.notesFor) v.saveNotes();
    v.notesFor = id;
    v.notes.set_value("");
    if (!id || checking()) return;
    cx.spawn(async cx => {
      const text = await readTextFile(notesPath(id));
      if (v.notesFor === id && !v.notesDirty) { v.notes.set_value(text ?? ""); cx.notify(); }
    });
  };
  if (checking()) return;
  cx.timer.every(2000, () => v.saveNotes());
}

export function panelClose(v) { v.saveNotes?.(); }

function block(v, id, title, color, count, content, right = []) {
  const t = theme(), closed = v.collapsed[id];
  return v_flex().id("block-" + id).w_full().flex_none().gap(4)
    .child(h_flex().id("block-head-" + id).h(26).px(4).gap(6).items_center().rounded(2).cursor_pointer().hover(s => s.bg(t.hover))
      .on_click((_e, cx) => { v.collapsed[id] = !closed; localStorage.setItem("collapsed-v1", JSON.stringify(v.collapsed)); cx.notify(); })
      .child(div().w(2).h(9).bg(color))
      .child(div().flex_1().text_size(9).font_family("Geist Mono").text_color(t.dim).child(title + (count != null ? ` (${count})` : "")))
      .children(right)
      .child(svg(ICON(closed ? "chevron-right" : "chevron-down")).size(11).text_color(t.dim)))
    .when(!closed, el => el.child(v_flex().w_full().gap(4).pl(6).children(content)));
}

function field(state, color) {
  const t = theme();
  return Input.new(state).h(26).px(7).rounded(2).border(1).border_color(t.border).bg(t.background).text_size(11).text_color(t.foreground);
}

function itemRow(id, { color, mark, title, detail, extra, onClick, onRemove, removeLabel, tooltip, onMove, moveLabel }) {
  const t = theme();
  return h_flex().id(id).w_full().min_w(0).px(7).py(6).gap(8).flex_none().items_center().rounded(2)
    .border_l(2).border_color(color + "70").bg(t.background).cursor_pointer().hover(s => s.bg(t.hover))
    .on_click((_e, cx) => onClick?.(cx))
    .child(mark ?? div().size(6).flex_none().bg(color))
    .child(v_flex().flex_1().min_w(0).gap(3)
      .child(div().truncate().text_size(11.5).text_color(t.foreground).child(title || "…"))
      .when(Boolean(detail), el => el.child(div().truncate().text_size(9.5).text_color(color).child(detail)))
      .when(Boolean(extra), el => el.child(extra)))
    .when(Boolean(onMove), el => el.child(iconButton(id + "-mv", "git-compare", moveLabel ?? "Déplacer vers un autre projet", () => onMove(), 20)))
    .when(Boolean(onRemove), el => el.child(iconButton(id + "-rm", "x", removeLabel ?? "Retirer", (_e, cx) => { onRemove(cx); cx.notify(); }, 20)))
    .when(Boolean(tooltip), el => el.tooltip(tooltip));
}

function agentsBlock(v, p, space) {
  const t = theme();
  const catalog = shared(CATALOG) ?? [];
  const live = agents().filter(a => a.space === space.id);
  const liveTerminals = new Set(live.map(a => a.address));
  const saved = p.conversations.map(k => catalog.find(r => r.key === k)).filter(r => r && !(r.terminal && liveTerminals.has(r.terminal)));
  const rows = [
    ...live.map(a => {
      const provider = PROVIDERS[/claude/i.test(a.app ?? "") ? "claude" : /codex/i.test(a.app ?? "") ? "codex" : "other"];
      return itemRow("agent-" + a.address, { color: provider.color, mark: statusMark(a.status),
        title: taskTitle(a), detail: [provider.label, { working: "En cours", blocked: "À ton attention", done: "Terminée", idle: "Prête" }[a.status], "onglet " + a.tab_index].join(" · "),
        onClick: () => run("agent.focus", { terminal: a.address }),
        moveLabel: "Déplacer son onglet (avec ses terminaux, sans les couper) vers un autre projet",
        onMove: () => openOverlay({ mod: "projets", kind: "dialog", width: 680, height: 470,
          props: { role: "jump", mode: "move", tab: a.tab, label: taskTitle(a) } }) });
    }),
    ...saved.map(r => {
      const provider = PROVIDERS[r.provider] ?? PROVIDERS.other;
      const folder = (r.cwd ?? "").replace(/\/$/, "").split("/").pop() || "~";
      return itemRow("conv-" + r.key, { color: provider.color, mark: div().size(6).flex_none().border(1).border_color(provider.color),
        title: r.title, detail: [provider.label, folder, r.runningElsewhere ? "Ouverte ailleurs" : "Enregistrée · cliquer pour reprendre"].join(" · "),
        tooltip: r.title + "\n" + (r.cwd ?? ""),
        onClick: () => {
          const argv = resumeArgv(r);
          if (r.runningElsewhere) notify({ title: "Conversation déjà ouverte", body: "Elle tourne dans un autre client.", level: "info" });
          else if (argv && r.resumable) run("tab.new", { space: space.id, name: r.title, folder: r.cwd, argv });
          else notify({ title: "Reprise impossible", body: r.cwd ?? "", level: "warning" });
        },
        onMove: () => openOverlay({ mod: "projets", kind: "dialog", width: 680, height: 470,
          props: { role: "jump", mode: "move", conversation: r.key, label: r.title } }),
        onRemove: () => mutateProject(p.id, x => { x.conversations = x.conversations.filter(k => k !== r.key); }),
        removeLabel: "Détacher du projet" });
    }),
  ];
  return block(v, "agents", "AGENTS & CONVERSATIONS", t.accent, rows.length,
    rows.length ? rows : [div().px(4).text_size(10).text_color(t.dim).child("Aucun agent. Lance-en un avec + dans la barre d’onglets : il sera rattaché automatiquement.")],
    [iconButton("attach-conv", "plus", "Rattacher une conversation existante", () =>
      openOverlay({ mod: "projets", kind: "dialog", width: 680, height: 470, props: { role: "jump", mode: "conversation" } }), 20)]);
}

const PIPELINE = {
  success: ["✓ Tests OK", "#859900"], failed: ["✗ Tests en échec", "#dc322f"], running: ["◌ Tests en cours", "#268bd2"],
  pending: ["◌ Tests en attente", "#b58900"], created: ["◌ Tests en attente", "#b58900"], waiting_for_resource: ["◌ Tests en attente", "#b58900"],
  preparing: ["◌ Tests en attente", "#b58900"], scheduled: ["◌ Tests planifiés", "#b58900"], manual: ["▸ Tests manuels", "#b58900"],
  canceled: ["⊘ Tests annulés", "#93a1a1"], skipped: ["⊘ Tests ignorés", "#93a1a1"],
};
const MERGE = {
  mergeable: ["Mergeable", "#859900"], need_rebase: ["À rebaser", "#b58900"], conflict: ["Conflits", "#dc322f"],
  broken_status: ["Branche cassée", "#dc322f"], ci_must_pass: ["CI doit passer", "#dc322f"], ci_still_running: ["CI en cours", "#268bd2"],
  discussions_not_resolved: ["Discussions ouvertes", "#b58900"], not_approved: ["Approbation requise", "#b58900"],
  requested_changes: ["Modifs demandées", "#dc322f"], draft_status: ["Brouillon", "#93a1a1"], blocked_status: ["Bloquée", "#dc322f"],
  jira_association_missing: ["Ticket manquant", "#b58900"], not_open: ["Fermée", "#93a1a1"], checking: ["Vérification…", "#93a1a1"],
  unchecked: ["Non vérifiée", "#93a1a1"], approvals_syncing: ["Approbations…", "#93a1a1"], commits_status: ["Commits manquants", "#dc322f"],
  merge_request_blocked: ["Dépendance ouverte", "#b58900"], security_policy_violations: ["Politique de sécurité", "#dc322f"],
};

function badge(id, label, color, tooltip, onClick) {
  const t = theme();
  return div().id(id).px(5).h(17).flex().flex_none().items_center().rounded(2).border(1).border_color(color + "55").bg(color + "12")
    .text_size(9).text_color(color).when(Boolean(tooltip), el => el.tooltip(tooltip))
    .when(Boolean(onClick), el => el.cursor_pointer().hover(s => s.bg(color + "26"))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(); }))
    .child(label);
}

function mrBadges(m) {
  const pl = m.pipeline, merge = m.conflicts ? MERGE.conflict : MERGE[m.mergeStatus];
  const [plLabel, plColor] = pl ? PIPELINE[pl.status] ?? [pl.status, "#93a1a1"] : ["– Pas de pipeline", "#93a1a1"];
  const failed = pl?.failed?.length ? pl.failed.join(", ") : null;
  return h_flex().gap(4).pt(1).items_center().overflow_hidden()
    .child(badge("pl-" + m.url, failed ? plLabel + " : " + failed : plLabel, plColor,
      pl ? "Ouvrir le pipeline" + (failed ? "\nJobs en échec : " + failed : "") : null, pl?.url ? () => openUrl(pl.url) : null))
    .when(Boolean(merge || m.mergeStatus), el => el.child(badge("mg-" + m.url, (merge ?? [m.mergeStatus])[0], (merge ?? [0, "#93a1a1"])[1],
      "Statut de fusion GitLab : " + (m.conflicts ? "conflict" : m.mergeStatus))));
}

function mrBlock(v, p) {
  const t = theme(), gitlab = shared(GITLAB);
  const rows = p.mrs.map(m => {
    const color = MR_COLORS[m.state] ?? t.muted;
    return itemRow("mr-" + m.url, { color, mark: div().px(4).h(15).flex().flex_none().items_center().rounded(2).bg(color + "1a")
        .text_size(8).font_family("Geist Mono").text_color(color).child(MR_LABELS[m.state] ?? "MR"),
      title: m.title ?? m.url, detail: [isGithubMr(m) ? "GitHub" : null, mrRef(m), m.path?.split("/").pop(), m.branch, m.auto ? "auto" : null].filter(Boolean).join(" · "),
      extra: (m.state === "opened" || m.state === "draft") ? mrBadges(m) : null,
      tooltip: m.url, onClick: () => openUrl(m.url),
      onRemove: () => mutateProject(p.id, x => { x.mrs = x.mrs.filter(y => y.url !== m.url); x.ignoredMrs = [...new Set([...(x.ignoredMrs ?? []), m.url])];
        x.ignoredAt = { ...(x.ignoredAt ?? {}), [m.url]: Date.now() }; }) });
  });
  return block(v, "mrs", "MERGE / PULL REQUESTS", MR_COLORS.merged, p.mrs.length, [
    ...rows,
    field(v.mrInput),
    div().px(2).text_size(9).text_color(gitlab?.error ? t.blocked : t.dim).child(gitlab?.error
      ?? "GitLab et GitHub : les MR / PR de la branche d’un terminal du projet ou d’un push s’ajoutent seules. Tests et fusion actualisés toutes les 2 min (GitHub sans gh : 10 min, dépôts publics)."),
  ], [iconButton("mr-refresh", "clock", "Actualiser GitLab et Notion", () => requestRefresh(), 20)]);
}

function notionBlock(v, p) {
  const t = theme(), n = p.notion, hasToken = shared("projets.notion-token");
  const color = NOTION_COLORS[n?.statusColor] ?? t.muted;
  const content = n ? [
    itemRow("notion-ticket", { color, mark: svg(ICON("file-text")).size(13).flex_none().text_color(color),
      title: n.title ?? "Ticket Notion", detail: n.error ? "Lecture impossible : " + n.error
        : n.status ? `${n.status}${n.previous ? "  (avant : " + n.previous + ")" : ""}` : hasToken ? "Statut inconnu" : "Ajoute un jeton pour suivre son statut",
      tooltip: n.url, onClick: () => openUrl(n.url),
      onRemove: () => mutateProject(p.id, x => { x.notion = null; }), removeLabel: "Détacher le ticket" })
  ] : [field(v.notionInput)];
  if (!hasToken) content.push(div().px(2).text_size(9).text_color(t.dim)
    .child("Pour suivre la colonne du ticket : crée une intégration interne Notion, partage-lui la base, et colle son jeton dans ~/.config/herdr-app/projects/notion-token."));
  return block(v, "notion", "TICKET NOTION", "#2aa198", null, content);
}

function linksBlock(v, p) {
  const t = theme();
  const rows = p.links.map(l => itemRow("link-" + l.url, { color: "#cb4b16", mark: svg(ICON("monitor")).size(12).flex_none().text_color("#cb4b16"),
    title: l.title, detail: l.url.replace(/^https?:\/\//, ""), tooltip: l.url, onClick: () => openUrl(l.url, true),
    onRemove: () => mutateProject(p.id, x => { x.links = x.links.filter(y => y.url !== l.url); }) }));
  return block(v, "links", "LIENS · FIREFOX", "#cb4b16", p.links.length, [...rows, field(v.linkInput)],
    p.links.length ? [div().id("open-all-links").px(5).h(19).flex().items_center().rounded(2).text_size(9).text_color(t.dim)
      .cursor_pointer().hover(s => s.bg(t.raised).text_color(t.foreground)).tooltip("Ouvrir tous les liens dans Firefox")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); for (const l of p.links) openUrl(l.url, true); }).child("Tout ouvrir")] : []);
}

function notesBlock(v, p) {
  const t = theme();
  return block(v, "notes", "CARNET DE NOTES", "#b58900", null, [
    Textarea.new(v.notes).w_full().px(8).py(6).rounded(2).border(1).border_color(t.border).bg(t.background).text_size(11.5).text_color(t.foreground),
    div().px(2).text_size(9).text_color(t.dim).child("Enregistré automatiquement · projects/notes/" + p.id + ".md"),
  ]);
}

export function panelRender(v, cx) {
  const t = theme();
  const space = spaces().find(s => s.active);
  const p = v.project();
  const external = shared("projets.notes-changed");
  if ((p?.id ?? null) !== v.notesFor || (external?.id === v.notesFor && external.at !== v.notesSeen && !v.notesDirty)) {
    v.notesSeen = external?.at;
    v.notesDirty = false;
    v.loadNotes(p?.id ?? null, cx);
  }
  if (!space || !p) return v_flex().size_full().bg(t.chrome).p(14).child(div().text_size(11).text_color(t.dim).child("Aucun projet actif."));
  const folder = space.folder?.startsWith(home()) ? "~" + space.folder.slice(home().length) : space.folder;
  return v_flex().id("projets-panel").size_full().min_h(0).bg(t.chrome)
    .child(v_flex().px(12).pt(10).pb(8).gap(6).flex_none().border_b(1).border_color(t.border)
      .child(h_flex().gap(7).items_center()
        .child(statusMark(space.status, 7))
        .child(div().id("panel-title").flex_1().truncate().text_size(14).font_semibold().text_color(t.foreground).cursor_pointer()
          .tooltip("Double-clic · renommer le projet")
          .on_click((e) => { if (e.click_count === 2) run("space.rename", { id: space.id }); }).child(p.name))
        .child(iconButton("panel-rename", "square-pen", "Renommer le projet · ⌘⇧T", () => run("space.rename", { id: space.id }), 22))
        .child(iconButton("panel-archive", "archive", "Archiver le projet (ferme ses terminaux, garde sa fiche)", () => archiveProject(p), 22))
        .child(iconButton("panel-close", "x", "Masquer la fiche · ⌘I", () => run("layout.hide", { id: "project-panel" }), 22)))
      .child(div().truncate().text_size(9.5).text_color(t.dim).child([folder, space.branch].filter(Boolean).join(" · ")))
      .child(h_flex().gap(4).flex_wrap().items_center()
        .children(p.tags.map(tag => tagChip("panel-tag-" + tag, tag, { onRemove: () => mutateProject(p.id, x => { x.tags = x.tags.filter(y => y !== tag); }) })))
        .child(Input.new(v.tagInput).w(80).h(20).px(5).rounded(2).border(1).border_color(t.border).bg(t.background).text_size(10).text_color(t.foreground))))
    .child(v_flex().id("panel-scroll").flex_1().min_h(0).px(8).py(8).gap(10).overflow_y_scrollbar()
      .child(agentsBlock(v, p, space))
      .child(mrBlock(v, p))
      .child(notionBlock(v, p))
      .child(linksBlock(v, p))
      .child(notesBlock(v, p)));
}
