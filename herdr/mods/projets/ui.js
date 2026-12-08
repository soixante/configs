// Small shared pieces of the Solarized look (same metrics as solarized-tasks).
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { theme } from "herdr";
import { tagColor } from "./store.js";

export const ICON = name => "mods/workspace-chrome/" + name + ".svg";

export function iconButton(id, icon, label, action, size = 25) {
  const t = theme();
  return div().id(id).size(size).flex_none().rounded(2).flex().items_center().justify_center()
    .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
    .tooltip(label).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((e, cx) => { cx.stop_propagation(); action(e, cx); })
    .child(svg(icon.includes("/") ? icon : ICON(icon)).size(Math.round(size * 0.55)));
}

export function statusMark(status, size = 6) {
  const t = theme();
  if (status === "working") return svg(ICON("spinner")).size(size + 6).flex_none().text_color(t.working).spin(1000);
  return div().size(size).flex_none().rounded_full().bg(status ? t[status] ?? t.dim : t.border);
}

export function tagChip(id, tag, { onClick, onRemove, active, small } = {}) {
  const t = theme(), color = tagColor(tag);
  return h_flex().id(id).h(small ? 16 : 20).px(small ? 4 : 6).gap(3).flex_none().items_center().rounded(2)
    .border(1).border_color(active ? color : color + "55").bg(active ? color + "22" : color + "0d")
    .text_size(small ? 9 : 10).text_color(color)
    .when(Boolean(onClick), el => el.cursor_pointer().hover(s => s.bg(color + "26"))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((e, cx) => { cx.stop_propagation(); onClick(e, cx); }))
    .child("#" + tag)
    .when(Boolean(onRemove), el => el.child(div().id(id + "-x").px(1).text_color(color + "aa").hover(s => s.text_color(t.blocked))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((e, cx) => { cx.stop_propagation(); onRemove(e, cx); }).child("×")));
}

export function sectionHeader(number, title, color, right = []) {
  const t = theme();
  return h_flex().h(33).px(10).gap(7).flex_none().items_center().border_b(1).border_color(t.border)
    .child(div().text_size(9).font_family("Geist Mono").text_color(color).child(number))
    .child(div().flex_1().truncate().text_size(10.5).font_semibold().text_color(t.foreground).child(title))
    .children(right);
}

export function countBadge(n, color) {
  return div().min_w(20).px(4).h(17).flex().items_center().justify_center().border(1)
    .border_color(color + "60").bg(color + "0b").rounded(2).text_size(10).font_family("Geist Mono").text_color(color).child(String(n));
}

export function subHeader(title, color, right = []) {
  const t = theme();
  return h_flex().h(26).px(4).gap(6).flex_none().items_center()
    .child(div().w(2).h(9).bg(color))
    .child(div().flex_1().text_size(9).font_family("Geist Mono").text_color(t.dim).child(title))
    .children(right);
}

export const MR_COLORS = { opened: "#268bd2", draft: "#93a1a1", merged: "#6c71c4", closed: "#dc322f", locked: "#93a1a1" };
export const MR_LABELS = { opened: "OPEN", draft: "DRAFT", merged: "MERGED", closed: "CLOSED", locked: "LOCKED" };
export const NOTION_COLORS = { default: "#93a1a1", gray: "#93a1a1", brown: "#b58900", orange: "#cb4b16", yellow: "#b58900",
  green: "#859900", blue: "#268bd2", purple: "#6c71c4", pink: "#d33682", red: "#dc322f" };

// A Notion status colour: the column's own colour when it has one, else one
// read from its name (done → green, review / to push → yellow, in progress /
// sprint → blue, bug / blocked → red, backlog / to do → grey).
export function notionStatusColor(status, notionColor) {
  if (notionColor && notionColor !== "default" && NOTION_COLORS[notionColor]) return NOTION_COLORS[notionColor];
  const s = String(status ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (!s) return "#93a1a1";
  if (/bug|block|bloqu|urgent|incident/.test(s)) return "#dc322f";
  if (/done|termin|fini|trash|clos|closed|livr|shipped|archiv|annul|cancel/.test(s)) return "#859900";
  if (/valid|recette|review|relecture|qa|test|to push|deploy|prod|merge|attente|wait/.test(s)) return "#b58900";
  if (/progress|cours|doing|sprint|dev|wip|started|actif/.test(s)) return "#268bd2";
  return "#93a1a1";
}
