// ⌘⇧N: new project form. Name, branch (the project's key: every MR / PR from
// it is attached), optional Notion ticket. A branch that already exists
// locally in one of the repos asks for a confirmation first.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Input, InputState } from "gpui-base";
import { theme, props, shared, setShared, run, closeOverlay, checking, exec, readTextFile, appHome, home } from "herdr";
import { branchSlug, isUrl } from "./store.js";
import { store } from "./actions.js";
import { ICON } from "./ui.js";

export function createInit(v, cx) {
  v.branchEdited = false;
  v.branchCheck = { branch: "", state: "idle", repos: [] };   // idle | checking | free | exists
  v.confirmed = null;                                          // branch confirmed by the person
  v.error = "";
  v.prefix = "feat/";
  v.nameInput = InputState.new({ placeholder: "Project name…", value: props()?.name ?? "" });
  v.branchInput = InputState.new({ placeholder: "feat/branch-name (optional)" });
  v.notionInput = InputState.new({ placeholder: "https://www.notion.so/… (optional)" });
  const syncBranch = () => {
    if (!v.branchEdited) v.branchInput.set_value(branchSlug(v.nameInput.value(), v.prefix));
  };
  v.nameInput.on("change", (_e, cx) => { syncBranch(); v.error = ""; scheduleCheck(v, cx); cx.notify(); });
  v.branchInput.on("change", (_e, cx) => {
    v.branchEdited = v.branchInput.value() !== branchSlug(v.nameInput.value(), v.prefix);
    v.error = ""; scheduleCheck(v, cx); cx.notify();
  });
  for (const input of [v.nameInput, v.branchInput, v.notionInput]) input.on("submit", (_e, cx) => submit(v, cx));
  if (checking()) return;
  setShared("projets.jump-open", props()?.overlay ?? null);
  cx.spawn(async cx => {
    try {
      const conf = JSON.parse((await readTextFile(appHome() + "/projects/config.json")) ?? "{}");
      if (typeof conf.prefixe_branche === "string") v.prefix = conf.prefixe_branche;
      const raw = String(conf.dossier_terminaux || conf.dossier_par_defaut || "~").trim();
      v.reposRoot = raw === "~" ? home() : raw.replace(/^~\//, home() + "/");
    } catch { v.reposRoot = home(); }
    syncBranch();
    scheduleCheck(v, cx);
    cx.notify();
  });
  v.nameInput.focus();
  cx.timer.after(50, () => v.nameInput.focus());
}

// Look for the branch in the git repos directly under the terminals folder
// (~/Clubic/*), a moment after the last keystroke.
function scheduleCheck(v, cx) {
  const branch = v.branchInput.value().trim();
  v.checkSeq = (v.checkSeq ?? 0) + 1;
  const seq = v.checkSeq;
  if (!branch || !v.reposRoot) { v.branchCheck = { branch, state: "idle", repos: [] }; return; }
  v.branchCheck = { branch, state: "checking", repos: [] };
  cx.timer.after(350, cx => {
    if (seq !== v.checkSeq) return;
    cx.spawn(async cx => {
      let repos = [];
      try {
        const script = 'for d in "$1"/*/; do git -C "$d" rev-parse --verify --quiet "refs/heads/$2" >/dev/null 2>&1 && basename "$d"; done; true';
        const r = await exec("/bin/sh", ["-c", script, "sh", v.reposRoot, branch], { timeout: 10000 });
        repos = r.stdout.split("\n").map(x => x.trim()).filter(Boolean);
      } catch {}
      if (seq !== v.checkSeq) return;
      v.branchCheck = { branch, state: repos.length ? "exists" : "free", repos };
      cx.notify();
    });
  });
}

function close() {
  if (shared("projets.jump-open") === props()?.overlay) setShared("projets.jump-open", null);
  closeOverlay(props().overlay);
}

function submit(v, cx) {
  const name = v.nameInput.value().trim();
  const branch = v.branchInput.value().trim();
  const notion = v.notionInput.value().trim();
  if (!name) { v.error = "Give the project a name."; cx.notify(); return; }
  if (store().projects.some(p => !p.closed && p.name.toLowerCase() === name.toLowerCase())) { v.error = "A project with this name is already open."; cx.notify(); return; }
  if (branch && /[\s~^:?*\[\\]|\.\.|\/\/|^\/|\/$|\.lock$/.test(branch)) { v.error = "This is not a valid git branch name."; cx.notify(); return; }
  if (notion && !isUrl(notion)) { v.error = "The Notion ticket must be a URL."; cx.notify(); return; }
  if (branch && v.branchCheck.state === "checking") { v.error = "Still checking the branch…"; cx.notify(); return; }
  if (branch && v.branchCheck.state === "exists" && v.confirmed !== branch) {
    v.confirmed = null;
    v.error = "";
    v.askConfirm = true;
    cx.notify();
    return;
  }
  setShared("projets.request", { kind: "create", name, branch: branch || null, notion: notion || null, at: Date.now() });
  close();
  run("projets.request");
}

function field(label, input, hint, t) {
  return v_flex().gap(4).w_full()
    .child(div().text_size(9.5).font_family("Geist Mono").text_color(t.dim).child(label))
    .child(Input.new(input).h(32).px(9).rounded(3).border(1).border_color(t.border).bg(t.background).text_size(12.5).text_color(t.foreground))
    .when(Boolean(hint), el => el.child(hint));
}

export function createRender(v, cx) {
  const t = theme(), check = v.branchCheck;
  const branchHint = check.state === "checking" ? div().text_size(9.5).text_color(t.dim).child("Checking local branches…")
    : check.state === "free" ? div().text_size(9.5).text_color(t.done).child(`New branch: no local “${check.branch}” in ${v.reposRoot?.replace(home(), "~")}`)
    : check.state === "exists" ? div().text_size(9.5).text_color(t.blocked).child(`Already exists locally in: ${check.repos.join(", ")}`)
    : div().text_size(9.5).text_color(t.dim).child("Every MR / PR opened from this branch, in any repo, joins the project.");
  const confirm = v.askConfirm && check.state === "exists";
  return v_flex().id("projets-create").size_full().min_h(0).p(16).gap(12).bg(t.popover).text_size(12)
    .on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); if (confirm) { v.askConfirm = false; cx.notify(); } else close(); } })
    .child(h_flex().h(22).flex_none().items_center().gap(8)
      .child(div().w(2).h(12).bg(t.accent))
      .child(div().flex_1().text_size(13).font_semibold().text_color(t.foreground).child("NEW PROJECT"))
      .child(div().id("create-close").px(5).py(3).text_size(10).text_color(t.dim).cursor_pointer().hover(s => s.bg(t.hover))
        .on_click(() => close()).child("Esc")))
    .child(field("NAME", v.nameInput, null, t))
    .child(field("BRANCH", v.branchInput, branchHint, t))
    .child(field("NOTION TICKET", v.notionInput, null, t))
    .when(Boolean(v.error), el => el.child(div().text_size(10.5).text_color(t.blocked).child(v.error)))
    .when(confirm, el => el.child(v_flex().gap(8).p(10).rounded(3).border(1).border_color(t.blocked + "80").bg(t.blocked + "12")
      .child(div().text_size(11.5).text_color(t.foreground)
        .child(`“${check.branch}” already exists locally in ${check.repos.join(", ")}. Is it the branch you want for this project?`))
      .child(h_flex().gap(8)
        .child(div().id("confirm-branch").px(10).h(26).flex().items_center().rounded(3).bg(t.blocked).text_size(11).text_color(t.background)
          .cursor_pointer().on_click((_e, cx) => { v.confirmed = check.branch; v.askConfirm = false; submit(v, cx); })
          .child("Yes, use this branch"))
        .child(div().id("change-branch").px(10).h(26).flex().items_center().rounded(3).border(1).border_color(t.border).text_size(11).text_color(t.foreground)
          .cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => { v.askConfirm = false; v.branchInput.focus(); cx.notify(); })
          .child("No, change it")))))
    .child(div().flex_1())
    .child(h_flex().h(22).flex_none().pt(4).gap(12).items_center().border_t(1).border_color(t.border).text_size(10).text_color(t.dim)
      .child(div().flex_1().child("The first terminal opens in the terminals folder (projects/config.json)."))
      .child(div().child(confirm ? "Confirm above" : "Enter · create")));
}
