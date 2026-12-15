// Left column: projects (tag filter, open/closed) and the alert box
// (agents asking for you, tasks that finished). The board is also the only
// copy that syncs spaces, reads the conversation catalog, polls GitLab and
// Notion, and applies hook entries dropped in projects/inbox/.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { agents, panes, spaces, terminals, focused, layout, theme, run, openOverlay, closeOverlay, setAgentOrder, checking, exec,
  appHome, shared, setShared, readTextFile, watchFolder, window as appWindow, notify, home } from "herdr";
import * as fs from "fs/promises";
import { parseStore, syncWithSpaces, allTags, tagColor, parseMrUrl, mrRef, isGithubMr, ownBranches, claimBranch, releaseBranch, validBranch, parseRemote, isUrl, linkTitle, normalizeTag, GENERIC_BRANCHES } from "./store.js";
import { CATALOG, GITLAB, store, persist, mutate, storePath, notesPath, saveText, moveTab, goToAgent } from "./actions.js";
import { conversationGroups } from "./conversations.js";
import { taskTitle } from "./model.js";
import { repoOf, glabHosts, isGithub, githubToken, githubBranchPulls, githubMyOpenPRs, githubPull, gitlabBranchMRs, myLogin, myMergeRequests, branchMergeRequests, mergeRequest, failedJobs, notionToken, notionPage } from "./integrations.js";
import { iconButton, statusMark, tagChip, sectionHeader, countBadge, subHeader, ICON, NOTION_COLORS, notionStatusColor } from "./ui.js";

const FINISHED = "finished-v1";

export function boardInit(v, cx) {
  v.handle = cx.focus_handle();
  v.scroll = ScrollHandle.new();
  v.selected = null;
  v.showClosed = false;
  v.prevStatus = {};
  try { v.filter = JSON.parse(localStorage.getItem("tag-filter-v1") ?? "[]"); } catch { v.filter = []; }
  if (!Array.isArray(v.filter)) v.filter = [];
  try { v.finished = JSON.parse(localStorage.getItem(FINISHED) ?? "[]"); } catch { v.finished = []; }
  if (!Array.isArray(v.finished)) v.finished = [];
  v.catalog = [];
  if (checking()) return;
  cx.spawn(async cx => {
    await exec("mkdir", ["-p", appHome() + "/projects/notes", appHome() + "/projects/inbox"]);
    const text = await readTextFile(storePath());
    const data = parseStore(text ?? "");
    syncWithSpaces(data, spaces());
    persist(data);
    v.loaded = true;
    await processInbox();
    refreshCatalog(v, cx);
    refreshIntegrations(v, cx);
    cx.notify();
    for (;;) {
      try { await watchFolder(appHome() + "/projects/inbox"); } catch { break; }
      await processInbox();
      cx.notify();
    }
  });
  cx.timer.every(30000, cx => { if (appWindow()?.visible) refreshCatalog(v, cx); });
  cx.timer.every(120000, cx => { if (appWindow()?.visible) refreshIntegrations(v, cx); });
}

// ---------- background work ----------

async function loadNoteCounts(v) {
  const counts = {};
  for (const p of store().projects) {
    const text = (await readTextFile(notesPath(p.id)).catch(() => null)) ?? "";
    counts[p.id] = text.split(/\n\s*\n/).filter(x => x.trim()).length;
  }
  v.noteCounts = counts;
}

async function loadCatalog(v) {
  try {
    const roots = terminals().filter(t => t.state === "live").map(t => ({ address: t.address, pid: t.pid, foregroundPid: t.foreground?.pid }));
    const r = await exec("/usr/bin/python3", ["-B", appHome() + "/mods/projets/catalog.py", "--terminals", JSON.stringify(roots)], { timeout: 10000 });
    if (r.code === 0) v.catalog = JSON.parse(r.stdout).conversations ?? [];
  } catch {}
  attachConversations(v);
  await loadNoteCounts(v);
  await scanConversations(v);
}

// Artifacts an agent published and mockup files it made (mrscan.py) join the
// project's links. A × removal is respected (ignoredLinks).
function attachDeliverables(links) {
  const added = [];
  mutate(d => {
    for (const l of links) {
      const p = d.projects.find(x => x.id === l.project && !x.closed);
      if (!p || p.links.some(x => x.url === l.url) || (p.ignoredLinks ?? []).includes(l.url)) continue;
      p.links.unshift({ url: l.url, title: l.title || linkTitle(l.url), auto: "conversation" });
      added.push({ name: p.name, title: l.title });
    }
    return added.length > 0;
  });
  for (const a of added) notify({ title: a.name, body: "Link added (found in a conversation): " + a.title, level: "success", timeout: 4000 });
}

// MRs / PRs that an agent of the project created or pushed to: URLs printed by
// git push, glab mr create, gh pr create, a glab/gh api call or an MCP tool, in
// the transcripts of the project's conversations (mrscan.py). Kept if the forge
// knows them; a × removal is respected.
async function scanConversations(v) {
  if (checking()) return;
  const data = store();
  const wanted = data.projects.filter(p => !p.closed).flatMap(p => p.conversations.map(key => ({ project: p.id, key })));
  if (!wanted.length) return;
  let found = [], links = [];
  try {
    const r = await exec("/usr/bin/python3", ["-B", appHome() + "/mods/projets/mrscan.py", JSON.stringify(wanted)], { timeout: 20000 });
    if (r.code === 0) ({ found = [], links = [] } = JSON.parse(r.stdout));
  } catch { return; }
  attachDeliverables(links);
  v.scanVerdict ??= new Map();
  const loggedIn = await glabHosts();
  const attached = new Set(data.projects.flatMap(p => p.mrs.map(m => m.url)));
  const picks = [];
  await loadMigrations();
  for (const f of found) {
    const parsed = parseMrUrl(f.url);
    if (parsed && movedFrom(parsed.host, parsed.path)) continue;
    const p = data.projects.find(x => x.id === f.project);
    if (!parsed || !p || attached.has(parsed.url) || (p.ignoredMrs ?? []).includes(parsed.url)) continue;
    const id = parsed.url + "|" + f.since;
    if (!v.scanVerdict.has(id)) {
      if (!isGithub(parsed.host) && loggedIn && !loggedIn.has(parsed.host)) { v.scanVerdict.set(id, null); continue; }
      try {
        // The URL came out of a push / create command in this project's
        // conversation: it belongs here as long as the forge knows it.
        const mr = isGithub(parsed.host) ? await githubPull(parsed.path, parsed.iid) : await mergeRequest(parsed.host, parsed.path, parsed.iid);
        v.scanVerdict.set(id, mr?.url ? mr : null);
      } catch { continue; }   // forge unreachable: try again next time
    }
    const mr = v.scanVerdict.get(id);
    if (mr && !picks.some(x => x.mr.url === mr.url)) picks.push({ project: p.id, name: p.name, mr });
  }
  if (!picks.length) return;
  mutate(d => {
    let changed = false;
    for (const { project, mr } of picks) {
      const p = d.projects.find(x => x.id === project);
      if (!p || p.mrs.some(m => m.url === mr.url)) continue;
      p.mrs.unshift({ ...mr, auto: "conversation" });
      changed = true;
    }
    return changed;
  });
  for (const { name, mr } of picks)
    notify({ title: name, body: `${mrRef(mr)} attached (found in a conversation): ${mr.title}`, level: "success", timeout: 4000 });
}

function refreshCatalog(v, cx) {
  if (v.catalogBusy) return;
  v.catalogBusy = true;
  cx.spawn(async cx => {
    await loadCatalog(v);
    v.catalogBusy = false;
    cx.notify();
  });
}

// A conversation running in a project's space belongs to that project.
function attachConversations(v) {
  const rows = conversationGroups(v.catalog, agents(), panes(), spaces(), {}, {}).all;
  const slim = rows.filter(r => !r.key.startsWith("live:")).map(r => ({ key: r.key, id: r.id, provider: r.provider, title: r.title,
    cwd: r.cwd, terminal: r.terminal, space: r.space, live: r.live, updatedAt: r.updatedAt, resumable: r.resumable,
    runningElsewhere: r.runningElsewhere }));
  if (JSON.stringify(shared(CATALOG) ?? []) !== JSON.stringify(slim)) setShared(CATALOG, slim);
  const owner = new Map();
  for (const r of slim) if (r.space && r.live) owner.set(r.key, r.space);
  if (!owner.size) return;
  mutate(data => {
    let changed = false;
    for (const [key, space] of owner) {
      for (const p of data.projects) {
        const has = p.conversations.includes(key);
        if (p.space === space && !p.closed && !has) { p.conversations.unshift(key); changed = true; }
        else if (p.space !== space && has) { p.conversations = p.conversations.filter(k => k !== key); changed = true; }
      }
    }
    return changed;
  });
}

function refreshIntegrations(v, cx) {
  if (v.integrationsBusy) { v.integrationsAgain = true; return; }
  v.integrationsBusy = true;
  cx.spawn(async cx => {
    let rounds = 0;
    do {
      v.integrationsAgain = false;
      // A newly attached MR gets its pipeline and mergeability on a second pass.
      if (await refreshGitlab()) v.integrationsAgain = true;
      if (rounds === 0) await refreshNotion();
    } while (v.integrationsAgain && ++rounds < 3);
    v.integrationsBusy = false;
    cx.notify();
  });
}
export function requestRefresh() { setShared("projets.refresh", Date.now()); }

let lastGithubAt = null, lastGithubError = null;

// Repos that moved to another GitLab: projects/config.json "depots_migres",
// { "old.host/group/repo": "new.host/group/repo" }. Their old MRs are dropped
// everywhere and never picked up again; branches and pushes follow the move.
let migrations = {};
async function loadMigrations() {
  try { migrations = JSON.parse((await readTextFile(appHome() + "/projects/config.json")) ?? "{}").depots_migres ?? {}; }
  catch { migrations = {}; }
  if (!migrations || typeof migrations !== "object") migrations = {};
}
const movedFrom = (host, path) => Object.prototype.hasOwnProperty.call(migrations, host + "/" + path);
function followMove(b) {
  const to = migrations[b.host + "/" + b.path];
  if (!to) return b;
  const at = to.indexOf("/");
  return { ...b, host: to.slice(0, at), path: to.slice(at + 1) };
}

async function refreshGitlab() {
  await loadMigrations();
  if (Object.keys(migrations).length) mutate(d => {
    let changed = false;
    for (const p of d.projects) {
      const kept = p.mrs.filter(m => !movedFrom(m.host, m.path));
      if (kept.length !== p.mrs.length) { p.mrs = kept; changed = true; }
      const branches = (p.branches ?? []).map(followMove);
      if (JSON.stringify(branches) !== JSON.stringify(p.branches ?? [])) { p.branches = branches; changed = true; }
    }
    return changed;
  });
  // Which repo + branch each open project works on, from its terminals.
  const data = store();
  const work = new Map(); // project id -> [{host,path,branch}]
  const hosts = new Set(data.projects.flatMap(p => p.mrs.map(m => m.host)).filter(Boolean));
  // A checkout (~/Clubic/marty-js) is shared by every project: its current
  // branch is only a guess for a project that has neither pushed it nor owns
  // it while another project did.
  const open = data.projects.filter(p => !p.closed);
  const claimedElsewhere = (p, branch) => open.some(o => o.id !== p.id &&
    (ownBranches(o).includes(branch) || (o.branches ?? []).some(b => b.branch === branch && Date.now() - b.at < 30 * 86400000)));
  for (const p of open) {
    const tabIds = new Set(spaces().find(s => s.id === p.space)?.tabs.map(t => t.id) ?? []);
    for (const pane of panes().filter(x => tabIds.has(x.tab) && x.cwd && x.branch && !GENERIC_BRANCHES.has(x.branch))) {
      if (claimedElsewhere(p, pane.branch) && !ownBranches(p).includes(pane.branch)) continue;
      const repo = await repoOf(pane.cwd);
      if (!repo) continue;
      hosts.add(repo.host);
      const list = work.get(p.id) ?? [];
      list.push({ ...repo, branch: pane.branch });
      work.set(p.id, list);
    }
  }
  // Branches pushed from the project's terminals (herdr-projet push), kept 30 days.
  const pushed = [];
  for (const p of data.projects.filter(p => !p.closed)) {
    for (const b of (p.branches ?? []).filter(b => Date.now() - b.at < 30 * 86400000)) {
      hosts.add(b.host);
      const list = work.get(p.id) ?? [];
      list.push(b);
      work.set(p.id, list);
      pushed.push(b);
    }
  }
  // Default host: projects/config.json "gitlab_host".
  let fallbackHost = "gitlab.com";
  try { fallbackHost = JSON.parse((await readTextFile(appHome() + "/projects/config.json")) ?? "{}").gitlab_host || fallbackHost; } catch {}
  if (!hosts.size) hosts.add(fallbackHost);
  // GitLab: only the hosts glab is logged in to. GitHub: through its API.
  const githubHosts = [...hosts].filter(isGithub);
  for (const h of githubHosts) hosts.delete(h);
  const loggedIn = await glabHosts();
  // Unknown (glab did not answer): only the default host, never every host.
  if (loggedIn) { for (const host of [...hosts]) if (!loggedIn.has(host)) hosts.delete(host); }
  else for (const host of [...hosts]) if (!isGithub(host) && host !== fallbackHost) hosts.delete(host);
  // Project branches are searched on every GitLab glab is logged in to.
  const branchHosts = new Set([...hosts, ...(loggedIn ?? [])].filter(h => !isGithub(h)));
  // Without a gh token GitHub allows 60 calls an hour: poll it every 10 min then.
  const ghToken = await githubToken();
  const githubDue = Date.now() - (lastGithubAt ?? 0) > (ghToken ? 0 : 600000);
  if (githubDue) lastGithubAt = Date.now();
  const mine = [];
  let error = null, githubError = null;
  for (const host of hosts) {
    try { mine.push(...await myMergeRequests(host)); } catch (e) { error = e.message; }
  }
  // A pushed branch (or a branch checked out in a project terminal) may carry
  // someone else's MR / any PR: look it up directly.
  const looked = new Set();
  const candidates = [...pushed, ...[...work.values()].flat()];
  for (const b of candidates) {
    const id = b.host + " " + b.path + " " + b.branch;
    if (looked.has(id)) continue;
    looked.add(id);
    if (isGithub(b.host)) {
      if (!githubDue || githubError) continue;
      try { mine.push(...await githubBranchPulls(b.path, b.branch)); } catch (e) { githubError = e.message; }
      continue;
    }
    if (!hosts.has(b.host) || !pushed.includes(b)) continue;
    if (error || mine.some(m => m.host === b.host && m.path === b.path && m.branch === b.branch)) continue;
    try { mine.push(...await branchMergeRequests(b.host, b.path, b.branch)); } catch {}
  }
  // Each project's own branch: its open MRs / PRs in every repo belong to it.
  const byProjectBranch = [];
  let myPRs = [];
  if (githubDue && !githubError && data.projects.some(p => !p.closed && ownBranches(p).length)) {
    try { myPRs = await githubMyOpenPRs(); } catch (e) { githubError = e.message; }
  }
  for (const p of data.projects.filter(p => !p.closed)) for (const branch of ownBranches(p)) {
    for (const host of branchHosts) {
      try { for (const mr of await gitlabBranchMRs(host, branch)) byProjectBranch.push({ project: p.id, mr }); } catch {}
    }
    for (const mr of myPRs) if (mr.branch === branch) byProjectBranch.push({ project: p.id, mr });
  }
  for (const { mr } of byProjectBranch) if (!mine.some(m => m.url === mr.url)) mine.push(mr);
  // Nothing from a repo that moved away.
  for (let i = mine.length - 1; i >= 0; i--) if (movedFrom(mine[i].host, mine[i].path)) mine.splice(i, 1);
  for (let i = byProjectBranch.length - 1; i >= 0; i--) if (movedFrom(byProjectBranch[i].mr.host, byProjectBranch[i].mr.path)) byProjectBranch.splice(i, 1);
  // Attached MRs / PRs: full detail (pipeline or checks, mergeability) while
  // open, or when pasted by hand and not yet known.
  const known = new Map(mine.map(m => [m.url, m]));
  const seen = new Set();
  for (const p of data.projects.filter(p => !p.closed)) for (const m of p.mrs) {
    if (seen.has(m.url)) continue;
    seen.add(m.url);
    const parsed = parseMrUrl(m.url);
    if (!parsed) continue;
    const github = parsed.provider === "github";
    if (github ? (!githubDue || githubError) : error) continue;
    const live = known.get(m.url);
    const state = live?.state ?? m.state;
    if (m.title && state !== "opened" && state !== "draft") continue;
    try {
      if (github) { known.set(m.url, await githubPull(parsed.path, parsed.iid)); continue; }
      const fresh = await mergeRequest(parsed.host, parsed.path, parsed.iid);
      const pl = fresh.pipeline;
      if (pl?.status === "failed") {
        const same = m.pipeline?.id === pl.id && m.pipeline?.failed;
        pl.failed = same ? m.pipeline.failed : await failedJobs(parsed.host, parsed.path, pl.id).catch(() => []);
      }
      known.set(m.url, fresh);
    } catch (e) { if (github) githubError = e.message; }
  }
  if (githubDue || githubError) lastGithubError = githubError;
  setShared(GITLAB, { error: [error, lastGithubError].filter(Boolean).join(" · ") || null, checkedAt: Date.now() });
  let attached = false;
  mutate(d => {
    let changed = false;
    for (const p of d.projects) {
      p.ignoredMrs ??= [];
      for (const m of p.mrs) {
        const fresh = known.get(m.url);
        if (!fresh) continue;
        const before = JSON.stringify(m), oldPipe = m.pipeline?.status;
        Object.assign(m, fresh, { auto: m.auto });
        if (!("pipeline" in fresh) && before.includes('"pipeline"')) m.pipeline = JSON.parse(before).pipeline;
        if (JSON.stringify(m) === before) continue;
        changed = true;
        const now = m.pipeline?.status;
        if (oldPipe && now && oldPipe !== now && (now === "failed" || now === "success"))
          notify({ title: `${p.name} · ${mrRef(m)}`, level: now === "failed" ? "error" : "success",
            body: now === "failed" ? "Tests failed" + (m.pipeline.failed?.length ? " : " + m.pipeline.failed.join(", ") : "") : "Tests passed",
            action: { name: "space.select", args: { id: p.space } } });
      }
      // Its own branch wins: attach, and take the MR away from projects that
      // only guessed it (auto). A × removal in this project is respected.
      for (const { project, mr } of byProjectBranch) {
        if (project !== p.id || p.ignoredMrs.includes(mr.url)) continue;
        const own = p.mrs.find(m => m.url === mr.url);
        if (!own) { p.mrs.unshift({ ...mr, auto: "branch" }); changed = true; attached = true; }
        else if (own.auto && own.auto !== "branch") { own.auto = "branch"; changed = true; }
        for (const other of d.projects) {
          if (other === p) continue;
          const before = other.mrs.length;
          other.mrs = other.mrs.filter(m => !(m.url === mr.url && m.auto && m.auto !== "branch"));
          if (other.mrs.length !== before) changed = true;
        }
      }
      for (const w of work.get(p.id) ?? []) {
        for (const mr of mine) {
          if (mr.host !== w.host || mr.path !== w.path || mr.branch !== w.branch) continue;
          if (mr.state !== "opened" && mr.state !== "draft") continue;
          if (p.mrs.some(m => m.url === mr.url)) continue;
          if (byProjectBranch.some(x => x.mr.url === mr.url && x.project !== p.id)) continue;
          // Removed by hand (×): stays out, unless the branch was pushed again since.
          if (p.ignoredMrs.includes(mr.url)) {
            if (!(w.at > (p.ignoredAt?.[mr.url] ?? 0))) continue;
            p.ignoredMrs = p.ignoredMrs.filter(u => u !== mr.url);
            if (p.ignoredAt) delete p.ignoredAt[mr.url];
          }
          p.mrs.unshift({ ...mr, auto: true }); changed = true; attached = true;
        }
      }
    }
    return changed;
  });
  return attached;
}

async function refreshNotion() {
  const token = await notionToken();
  setShared("projets.notion-token", Boolean(token));
  if (!token) return;
  const updates = {};
  for (const p of store().projects.filter(p => p.notion?.url)) {
    try { updates[p.id] = await notionPage(p.notion.url, token); } catch (e) { updates[p.id] = { error: String(e.message ?? e) }; }
  }
  mutate(d => {
    let changed = false;
    for (const p of d.projects) {
      const u = updates[p.id];
      if (!u || !p.notion) continue;
      const before = JSON.stringify(p.notion), oldStatus = p.notion.status;
      Object.assign(p.notion, u.error ? { error: u.error } : { ...u, error: null, title: u.title || p.notion.title });
      if (JSON.stringify(p.notion) !== before) changed = true;
      if (!u.error && oldStatus && u.status && oldStatus !== u.status) {
        p.notion.previous = oldStatus;
        notify({ title: p.name + " · Notion", body: `Ticket moved: ${oldStatus} → ${u.status}`, level: "info",
          action: { name: "space.select", args: { id: p.space } } });
      }
    }
    return changed;
  });
}

// Entries written by `herdr-projet` (agents, git hooks, Claude Code hooks).
async function processInbox() {
  const dir = appHome() + "/projects/inbox";
  let files = [];
  try { files = (await fs.readdir(dir)).filter(f => f.endsWith(".json")).sort(); } catch { return; }
  for (const file of files) {
    let entry = null;
    try { entry = JSON.parse(await fs.readFile(dir + "/" + file, "utf8")); } catch {}
    await exec("rm", ["-f", dir + "/" + file]).catch(() => {});
    if (entry) await applyEntry(entry);
  }
}

function projectFor(entry, data) {
  const open = data.projects.filter(p => !p.closed);
  if (entry.project) return open.find(p => p.id === entry.project || p.name === entry.project) ?? null;
  if (entry.space) return open.find(p => p.space === entry.space) ?? null;
  if (entry.terminal) {
    const pane = panes().find(p => p.terminal === entry.terminal);
    const space = spaces().find(s => s.tabs.some(t => t.id === pane?.tab));
    if (space) return open.find(p => p.space === space.id) ?? null;
  }
  if (entry.cwd) {
    const best = open.filter(p => p.folder && p.folder !== "/" && (entry.cwd + "/").startsWith(p.folder.replace(/\/$/, "") + "/"))
      .sort((a, b) => b.folder.length - a.folder.length)[0];
    return best ?? null;
  }
  return null;
}

async function applyEntry(entry) {
  // herdr-projet changed something remotely (a Notion ticket): resync now.
  if (entry.action === "refresh") { requestRefresh(); return; }
  const data = store();
  const project = projectFor(entry, data);
  if (!project) { notify({ title: "herdr-projet", body: "No project found for: " + (entry.value ?? ""), level: "warning" }); return; }
  const value = String(entry.value ?? "").trim();
  if (entry.action === "note") {
    const path = notesPath(project.id);
    const old = (await readTextFile(path)) ?? "";
    const d = new Date(), two = n => String(n).padStart(2, "0");
    const stamp = `${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()} ${two(d.getHours())}:${two(d.getMinutes())}`;
    await saveText(path, (old ? old.replace(/\n*$/, "\n\n") : "") + `— ${stamp}\n${value}\n`);
    setShared("projets.notes-changed", { id: project.id, at: Date.now() });
    return;
  }
  mutate(d => {
    const p = d.projects.find(x => x.id === project.id);
    if (entry.action === "mr") {
      const mr = parseMrUrl(value);
      if (!mr || p.mrs.some(m => m.url === mr.url)) return false;
      p.mrs.unshift({ ...mr, title: entry.title ?? null, state: "opened" });
    } else if (entry.action === "notion") {
      p.notion = { url: value, title: entry.title ?? null };
    } else if (entry.action === "link") {
      if (!isUrl(value) || p.links.some(l => l.url === value)) return false;
      p.links.unshift({ url: value, title: entry.title || linkTitle(value) });
    } else if (entry.action === "tag") {
      const tags = value.split(/[\s,]+/).map(normalizeTag).filter(t => t && !p.tags.includes(t));
      if (!tags.length) return false;
      p.tags.push(...new Set(tags));
    } else if (entry.action === "untag") {
      const tags = new Set(value.split(/[\s,]+/).map(normalizeTag));
      if (!p.tags.some(t => tags.has(t))) return false;
      p.tags = p.tags.filter(t => !tags.has(t));
    } else if (entry.action === "push") {
      const repo = parseRemote(entry.remote);
      if (!repo || !value || GENERIC_BRANCHES.has(value)) return false;
      p.branches = (p.branches ?? []).filter(b => !(b.host === repo.host && b.path === repo.path && b.branch === value));
      p.branches.unshift({ ...repo, branch: value, at: Date.now() });
      p.branches = p.branches.slice(0, 20);
      // A branch pushed from a project's terminal becomes the project's own
      // branch, unless another project already owns it.
      if (!d.projects.some(o => !o.closed && ownBranches(o).includes(value))) claimBranch(d, p.id, value);
    } else if (entry.action === "mr-reset") {
      p.mrs = []; p.ignoredMrs = []; p.ignoredAt = {};
    } else if (entry.action === "branch-add") {
      if (!validBranch(value)) return false;
      const from = claimBranch(d, p.id, value);
      if (from) notify({ title: p.name, body: `Branch ${value} moved from “${from}”`, level: "info", timeout: 4000 });
    } else if (entry.action === "branch-rm") {
      if (!releaseBranch(d, p.id, value)) return false;
    } else if (entry.action === "conversation") {
      for (const o of d.projects) o.conversations = o.conversations.filter(k => k !== value);
      p.conversations.unshift(value);
    } else return false;
    p.updatedAt = Date.now();
  });
  if (entry.action === "push") { requestRefresh(); return; }
  notify({ title: project.name, body: { mr: "Merge request attached", notion: "Notion ticket attached", link: "Link added",
    tag: "Tags added: " + value.split(/[\s,]+/).map(t => "#" + normalizeTag(t)).join(" "),
    "mr-reset": "MRs / PRs reset: finding them again…", "branch-add": "Branch attached: " + value, "branch-rm": "Branch detached: " + value,
    untag: "Tags removed: " + value.split(/[\s,]+/).map(t => "#" + normalizeTag(t)).join(" "), conversation: "Conversation attached" }[entry.action] ?? "Updated", level: "success", timeout: 2500 });
  if (["mr", "notion", "branch-add", "mr-reset"].includes(entry.action)) requestRefresh();
}

// ---------- "Needs you": a stack, newest on top ----------
// One entry per agent: "blocked" (it asks you something) or "done" (its task
// finished). Entries only come from a status *change*, so an agent that stays
// done never comes back once read. An entry is read (removed) when ⌘K pops
// it, when you click it, when you are already in that agent's terminal, when
// the agent works again / gets its answer, or when its terminal is closed.

function saveStack(v) {
  if (!checking()) localStorage.setItem(FINISHED, JSON.stringify(v.finished));
}

function trackFinished(v) {
  const now = Date.now();
  let changed = false;
  const projectName = space => store().projects.find(p => p.space === space && !p.closed)?.name ?? "";
  const live = agents();
  // Only while Herdr is the active window: otherwise you are not looking at it.
  const here = appWindow()?.active ? focused()?.terminal : null;
  const drop = (terminal, kind) => {
    const before = v.finished.length;
    v.finished = v.finished.filter(f => !(f.terminal === terminal && (!kind || f.kind === kind)));
    if (v.finished.length !== before) changed = true;
  };
  const push = (a, kind) => {
    drop(a.address);
    v.finished.unshift({ kind, terminal: a.address, title: taskTitle(a), space: a.space, project: projectName(a.space), app: a.app, at: now });
    changed = true;
  };
  for (const a of live) {
    const prev = v.prevStatus[a.address];
    const status = a.status;
    if (status === "blocked" && prev !== "blocked") {
      // Asking now (or already asking when Herdr started and not in the stack yet).
      if (prev !== undefined || !v.finished.some(f => f.terminal === a.address && f.kind === "blocked")) push(a, "blocked");
    } else if (prev === "working" && (status === "done" || status === "idle")) push(a, "done");
    else if (status === "working") drop(a.address);
    else if (prev === "blocked" && status !== "blocked") drop(a.address, "blocked");
    v.prevStatus[a.address] = status;
  }
  // Closed terminals; the terminal you are looking at counts as read.
  const alive = new Set(live.map(a => a.address));
  const before = v.finished.length;
  v.finished = v.finished.filter(f => alive.has(f.terminal) && f.terminal !== here);
  if (v.finished.length !== before) changed = true;
  // Old entries saved before the stack (no kind) were finished tasks.
  for (const f of v.finished) if (!f.kind) { f.kind = "done"; changed = true; }
  if (v.finished.length > 40) { v.finished = v.finished.slice(0, 40); changed = true; }
  if (changed) saveStack(v);
}

// The stack, newest first. A request still pending stays "blocked" even if
// another entry came after it.
function attentionItems(v) {
  return v.finished.map(f => ({ ...f, kind: f.kind ?? "done" }));
}

// ⌘K: go to the next item after the one shown, wrapping around.
// Portrait windows: the project card goes under the terminals (work-body
// becomes a column) and the terminals take the full width. The window size is
// read from this sidebar's height and the tab bar's width (solarized-console).
function findNode(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) { const found = findNode(child, id); if (found) return found; }
  return null;
}

function removeNode(node, id) {
  if (!node?.children) return null;
  const at = node.children.findIndex(c => c?.id === id);
  if (at >= 0) return node.children.splice(at, 1)[0];
  for (const child of node.children) { const found = removeNode(child, id); if (found) return found; }
  return null;
}

// Landscape: [sidebar | work (tabs, main + card) | gauge].
// Portrait:  root column = [top row: sidebar | work | gauge] over the card,
//            which then spans the whole window width.
function compose(tree, portrait, height) {
  const next = JSON.parse(JSON.stringify(tree));
  const card = removeNode(next, "project-panel");
  if (!card) return null;
  const top = (next.children ?? []).find(c => c?.id === "top");
  if (top) next.children = [...top.children, ...next.children.filter(c => c !== top)];
  const body = findNode(next, "work-body");
  if (!body) return null;
  body.type = "row";
  if (portrait) {
    card.size = { px: Math.max(300, Math.min(700, Math.round(height * 0.3))) };
    card.max = 900;
    next.type = "column";
    next.children = [{ id: "top", type: "row", divider: next.divider, resizable: false, children: next.children }, card];
  } else {
    card.size = { px: 360 };
    card.max = 560;
    next.type = "row";
    body.children.push(card);
  }
  return next;
}

function orient(v) {
  if (checking() || !v.boardSize) return;
  const tabs = shared("console.tabs-width");
  if (!tabs) return;
  const tree = layout();
  if (!findNode(tree, "work-body") || !findNode(tree, "project-panel")) return;
  const portraitNow = tree.type === "column" && Boolean(findNode(tree, "top"));
  const legacy = findNode(tree, "work-body").type === "column";
  // In portrait the sidebar no longer spans the window: add the card's height back.
  const cardHeight = portraitNow ? (findNode(tree, "project-panel").size?.px ?? 0) : 0;
  const width = v.boardSize.width + tabs + 28, height = v.boardSize.height + cardHeight;
  if (height < 200) return;
  const ratio = width / height;
  const want = ratio < 0.9 ? true : ratio > 1.1 ? false : portraitNow;
  if ((want === portraitNow && !legacy) || Date.now() - (v.orientedAt ?? 0) < 1500) return;
  v.orientedAt = Date.now();
  const next = compose(tree, want, height);
  if (next) run("layout.set", { layout: next });
}

// A folder from projects/config.json, "~" expanded, only if it exists here.
async function configFolder(key) {
  try {
    const raw = String(JSON.parse((await readTextFile(appHome() + "/projects/config.json")) ?? "{}")[key] ?? "").trim();
    if (!raw) return null;
    const folder = raw === "~" ? home() : raw.replace(/^~\//, home() + "/");
    return (await exec("test", ["-d", folder])).code === 0 ? folder : null;
  } catch { return null; }
}

function newTab(cx) {
  const space = spaces().find(s => s.active);
  cx.spawn(async () => {
    const folder = space?.machine ? null : await configFolder("dossier_terminaux");
    run("tab.new", { ...(space ? { space: space.id } : {}), ...(folder ? { folder } : {}) });
  });
}

// ⌘K: pop the top of the stack: go to that agent, and the entry is read.
function attentionNext(v) {
  const item = attentionItems(v)[0];
  if (!item) { notify({ title: "Nothing waiting", body: "No requests or finished tasks.", level: "info", timeout: 2000 }); return; }
  dismissFinished(v, item.terminal);
  if (!goToAgent(item.terminal) && item.space) run("space.select", { id: item.space });
}

function dismissFinished(v, terminal) {
  v.finished = terminal ? v.finished.filter(f => f.terminal !== terminal) : [];
  saveStack(v);
}

// ---------- commands & keys ----------

export function visibleProjects(v) {
  const data = store();
  const order = new Map(spaces().map((s, i) => [s.id, i]));
  let open = [
    ...data.projects.filter(p => !p.closed && order.has(p.space)).sort((a, b) => order.get(a.space) - order.get(b.space)),
    ...data.projects.filter(p => p.closed && !p.archived).sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0)),
  ];
  if (v.filter.length) open = open.filter(p => v.filter.every(t => p.tags.includes(t)));
  const closed = data.projects.filter(p => p.closed && p.archived).sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0));
  return { open, closed: v.filter.length ? closed.filter(p => v.filter.every(t => p.tags.includes(t))) : closed };
}

export function archiveProject(p) {
  if (!p || p.archived) return;
  if (p.closed) { mutate(d => { const x = d.projects.find(y => y.id === p.id); if (!x) return false; x.archived = true; }); return; }
  setShared("projets.request", { kind: "archive", space: p.space, at: Date.now() });
  run("projets.request");
}

export function openProject(p) {
  if (!p) return;
  if (!p.closed) { run("space.select", { id: p.space }); return; }
  mutate(d => { const x = d.projects.find(y => y.id === p.id); x.pendingReopen = true; });
  // The sidebar reopens it: it reads the terminals folder first.
  setShared("projets.request", { kind: "reopen", id: p.id, at: Date.now() });
  run("projets.request");
}

export function boardCommand(v, command, cx) {
  if (command === "focus-projects") {
    const { open } = visibleProjects(v);
    v.selected = spaces().find(s => s.active)?.id ?? open[0]?.space;
    v.handle.focus();
  } else if (command === "jump" || command === "move") {
    const id = shared("projets.jump-open");
    if (id) { closeOverlay(id); setShared("projets.jump-open", null); }
    else openOverlay({ mod: "projets", kind: "dialog", width: 680, height: 470, props: { role: "jump", mode: command === "move" ? "move" : "projects" } });
  } else if (command === "new-tab") {
    // ⌘T: a new terminal tab in projects/config.json "dossier_terminaux" (local spaces).
    newTab(cx);
  } else if (command === "attention-next") {
    attentionNext(v);
  } else if (command === "tag") {
    const id = shared("projets.jump-open");
    if (id) { closeOverlay(id); setShared("projets.jump-open", null); }
    else openOverlay({ mod: "projets", kind: "dialog", width: 640, height: 440, props: { role: "jump", mode: "tag" } });
  } else if (command === "create" || command === "create-fix" || command === "create-perso") {
    openOverlay({ mod: "projets", kind: "dialog", width: 560, height: 500,
      props: { role: "jump", mode: "create", kind: { "create-fix": "fix", "create-perso": "perso" }[command] ?? "feature" } });
  } else if (command === "request") {
    handleRequest(v, cx);
  } else if (command === "panel") {
    run("layout.toggle", { id: "project-panel" });
  } else if (v.handle.is_focused() && (command === "next" || command === "previous")) {
    move(v, command === "next" ? 1 : -1);
  }
  cx.notify();
}

function handleRequest(v, cx) {
  const req = shared("projets.request");
  if (!req || checking()) return;
  setShared("projets.request", null);
  if (req.kind === "move") { moveTab(req.tab, req.space, cx); return; }
  if (req.kind === "archive") {
    // Attach the conversations running there first, so they can be resumed later.
    cx.spawn(async cx => {
      await loadCatalog(v);
      mutate(d => { const p = d.projects.find(x => x.space === req.space && !x.closed); if (!p) return false; p.archiveRequestedAt = Date.now(); });
      run("space.close", { id: req.space });
      cx.notify();
    });
    return;
  }
  if (req.kind === "reopen") {
    const p = store().projects.find(x => x.id === req.id);
    if (!p) return;
    cx.spawn(async () => {
      const folder = (await configFolder("dossier_terminaux")) ?? (p.folder || null);
      run("space.new", { name: p.name, ...(folder ? { folder } : {}) });
    });
    return;
  }
  if (req.kind !== "create") return;
  const known = new Set(spaces().map(s => s.id));
  cx.spawn(async cx => {
    // Where its first terminal starts: projects/config.json "dossier_terminaux",
    // else "dossier_par_defaut", else Herdr's default. No prompt.
    const folder = (await configFolder("dossier_terminaux")) ?? (await configFolder("dossier_par_defaut"));
    // Tags given by the project type: projects/config.json "tags_fix" (default
    // ["tma"]), "tags_perso" (default ["perso"]) and "tags_feature" (default none).
    const DEFAULT_TAGS = { fix: ["tma"], perso: ["perso"], feature: [] };
    let tags = [];
    try {
      const conf = JSON.parse((await readTextFile(appHome() + "/projects/config.json")) ?? "{}");
      const type = DEFAULT_TAGS[req.type] ? req.type : "feature";
      const list = conf["tags_" + type] ?? DEFAULT_TAGS[type];
      tags = (Array.isArray(list) ? list : []).map(normalizeTag).filter(Boolean);
    } catch { tags = DEFAULT_TAGS[req.type] ?? []; }
    run("space.new", { name: req.name, ...(folder ? { folder } : {}), focus: !req.moveTab && !req.attachConversation });
    if (!req.moveTab && !req.attachConversation && !req.branch && !req.notion && !tags.length) return;
    let tries = 0;
    const wait = () => cx.timer.after(250, cx => {
      const created = spaces().find(s => !known.has(s.id) && s.name === req.name);
      if (!created) { if (++tries < 20) wait(); return; }
      if (req.moveTab) moveTab(req.moveTab, created.id, cx);
      if (req.branch || req.notion || tags.length) mutate(d => {
        syncWithSpaces(d, spaces());
        const p = d.projects.find(x => x.space === created.id && !x.closed);
        if (!p) return false;
        if (req.branch) claimBranch(d, p.id, req.branch);
        if (req.notion) p.notion = { url: req.notion, title: null };
        for (const tag of tags) if (!p.tags.includes(tag)) p.tags.push(tag);
      });
      if (req.branch || req.notion) requestRefresh();
      if (req.attachConversation) mutate(d => {
        syncWithSpaces(d, spaces());
        for (const p of d.projects) p.conversations = p.conversations.filter(k => k !== req.attachConversation);
        d.projects.find(p => p.space === created.id && !p.closed)?.conversations.unshift(req.attachConversation);
      });
    });
    wait();
  });
}

function move(v, delta) {
  const { open } = visibleProjects(v);
  if (!open.length) return;
  const i = Math.max(0, open.findIndex(p => p.space === v.selected));
  const n = Math.max(0, Math.min(open.length - 1, i + delta));
  v.selected = open[n].space;
  v.scroll.scroll_to_item(n);
}

function key(v, e, cx) {
  if (!v.handle.is_focused()) return;
  if (e.key === "down" || e.key === "up") { cx.stop_propagation(); move(v, e.key === "down" ? 1 : -1); cx.notify(); }
  else if (e.key === "enter") {
    cx.stop_propagation();
    openProject(visibleProjects(v).open.find(p => p.space === v.selected));
  }
}

// ---------- render ----------

function projectRow(v, p, liveSpace) {
  const t = theme();
  const keyboard = v.handle.is_focused();
  const active = keyboard ? p.space === v.selected : Boolean(liveSpace?.active);
  const status = liveSpace?.status ?? null;
  const lead = p.tags[0] ? tagColor(p.tags[0]) : t.accent;
  return v_flex().id("project-" + p.id).w_full().min_w(0).px(8).py(7).gap(5).flex_none().rounded(2)
    .border_l(2).border_color(active ? lead : lead + "50").when(active, el => el.bg(t.selected))
    .cursor_pointer().hover(s => s.bg(t.hover))
    .on_click((e, cx) => {
      v.selected = p.space;
      if (e.click_count === 2 && !p.closed) run("space.rename", { id: p.space });
      else openProject(p);
      cx.notify();
    })
    // 1. status · name · GitLab / GitHub / Notion marks · actions
    .child(h_flex().w_full().min_w(0).gap(7).items_center()
      .child(p.closed ? div().size(6).flex_none().rounded_full().border(1).border_color(t.dim) : statusMark(status))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(p.closed ? t.muted : t.foreground).child(p.name))
      .child(links(p))
      .when(p.closed && !p.archived, el => el.child(iconButton("archive-" + p.id, "archive", "Archive this project", () => archiveProject(p), 20)))
      .when(!p.closed && Boolean(liveSpace?.active), el => el.child(iconButton("archive-" + p.id, "archive", "Archive this project (closes its terminals, keeps its card)", () => archiveProject(p), 20)))
      .when(Boolean(p.archived), el => el.child(iconButton("forget-" + p.id, "x", "Forget this project (its notes stay on disk)", () =>
        mutate(d => { d.projects = d.projects.filter(x => x.id !== p.id); }), 20))))
    // 2. counts: agents, terminals, notes, links (or why it is closed)
    .child(counts(v, p))
    // 3. tags
    .when(p.tags.length > 0, el => el.child(h_flex().gap(3).flex_wrap()
      .children(p.tags.map(tag => tagChip(`row-tag-${p.id}-${tag}`, tag, { small: true, active: v.filter.includes(tag) })))))
    .tooltip(p.name + (p.folder ? "\n" + p.folder : "") + (p.closed ? (p.archived ? "\nArchived" : "\nNo terminal left") + " · click to reopen (conversations can be resumed from the card)" : "\nDouble-click · rename"));
}

function counts(v, p) {
  const t = theme();
  if (p.closed) {
    const text = (p.archived ? "Archived" + (p.closedAt ? " " + frDate(p.closedAt) : "") : "No terminal · click to reopen")
      + (p.conversations.length ? ` · ${p.conversations.length} conv.` : "");
    return div().truncate().text_size(9.5).text_color(t.dim).child(text);
  }
  const tabIds = new Set(spaces().find(s => s.id === p.space)?.tabs.map(x => x.id) ?? []);
  const agentSet = new Set(agents().filter(a => a.space === p.space).map(a => a.address));
  const terminalsCount = panes().filter(x => tabIds.has(x.tab) && x.terminal && !agentSet.has(x.terminal)).length;
  const notes = v.noteCounts?.[p.id] ?? 0;
  const item = (id, icon, n, label) => h_flex().id(id).gap(3).flex_none().items_center()
    .text_color(n ? t.muted : t.border).tooltip(`${n} ${label}${n === 1 ? "" : "s"}`)
    .child(svg(icon).size(11)).child(div().text_size(9.5).child(String(n)));
  return h_flex().gap(10).items_center()
    .child(item("cnt-agents-" + p.id, "mods/projets/bot.svg", agentSet.size, "agent"))
    .child(item("cnt-terms-" + p.id, "mods/workspace-chrome/terminal.svg", terminalsCount, "terminal"))
    .child(item("cnt-notes-" + p.id, "mods/workspace-chrome/file-text.svg", notes, "note"))
    .child(item("cnt-links-" + p.id, "mods/projets/link.svg", p.links.length, "link"));
}

function frDate(at) {
  const d = new Date(at);
  return ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()] + " " + d.getDate();
}

// GitLab and Notion marks on a project row: present only when linked.
// GitLab: red if a pipeline fails, blue while tests run, green when every open
// MR is mergeable, else orange. Notion: the ticket's column.
function links(p) {
  const t = theme();
  const open = p.mrs.filter(m => m.state === "opened" || m.state === "draft");
  const mark = (id, icon, color, label, tooltip) => h_flex().id(id).h(18).px(4).gap(3).flex_none().items_center().rounded(2)
    .border(1).border_color(color + "40").bg(color + "10").tooltip(tooltip)
    .child(svg("mods/projets/" + icon + ".svg").size(11).text_color(color))
    .when(Boolean(label), el => el.child(div().max_w(70).truncate().text_size(9).text_color(color).child(label)));
  const items = [];
  for (const [provider, icon, name, unit] of [["gitlab", "gitlab", "GitLab", "MR"], ["github", "github", "GitHub", "PR"]]) {
    const all = p.mrs.filter(m => (isGithubMr(m) ? "github" : "gitlab") === provider);
    if (!all.length) continue;
    const open = all.filter(m => m.state === "opened" || m.state === "draft");
    const failed = open.filter(m => m.pipeline?.status === "failed").length;
    const running = open.some(m => ["running", "pending", "created"].includes(m.pipeline?.status));
    const ready = open.length && open.every(m => m.mergeStatus === "mergeable");
    const color = !open.length ? t.dim : failed ? "#dc322f" : running ? "#268bd2" : ready ? "#859900" : "#cb4b16";
    items.push(mark(provider + "-" + p.id, icon, color, String(open.length),
      `${name}: ${open.length} open ${unit}${open.length === 1 ? "" : "s"} of ${all.length}` +
      (failed ? `\n${failed} with failing tests` : running ? "\nTests running" : ready ? "\nAll mergeable" : "")));
  }
  if (p.notion) {
    const color = notionStatusColor(p.notion.status, p.notion.statusColor);
    items.push(mark("nt-" + p.id, "notion", color, "",
      "Notion: " + (p.notion.title ?? "ticket") + (p.notion.status ? "\nStatus: " + p.notion.status : p.notion.error ? "\n" + p.notion.error : "")));
  }
  return h_flex().gap(3).flex_none().items_center().children(items);
}

function mrSummary(p) {
  const open = p.mrs.filter(m => m.state === "opened" || m.state === "draft");
  if (open.some(m => m.pipeline?.status === "failed")) return " ✗";
  if (open.some(m => ["running", "pending", "created"].includes(m.pipeline?.status))) return " ◌";
  if (open.length && open.every(m => m.mergeStatus === "mergeable")) return " ✓";
  return "";
}

function hiddenCount(v) {
  const all = store().projects.filter(p => !p.archived);
  return all.length - all.filter(p => v.filter.every(t => p.tags.includes(t))).length;
}

function toggleTag(v, tag) {
  v.filter = v.filter.includes(tag) ? v.filter.filter(x => x !== tag) : [...v.filter, tag];
  if (!checking()) localStorage.setItem("tag-filter-v1", JSON.stringify(v.filter));
}

function tagBar(v) {
  const t = theme(), tags = allTags(store());
  if (!tags.length) return null;
  return h_flex().id("tag-bar").min_h(31).px(9).py(5).gap(4).flex_none().flex_wrap().items_center().border_b(1).border_color(t.border)
    .child(div().id("tag-all").px(6).h(20).flex().items_center().rounded(2).border(1)
      .border_color(v.filter.length ? t.border : t.accent + "80").text_size(10).text_color(v.filter.length ? t.dim : t.accent)
      .cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => { v.filter = []; localStorage.setItem("tag-filter-v1", "[]"); cx.notify(); })
      .child("All"))
    .children(tags.map(tag => tagChip("filter-" + tag, tag, { active: v.filter.includes(tag), onClick: (_e, cx) => { toggleTag(v, tag); cx.notify(); } })));
}

function projectsSection(v) {
  const t = theme();
  const { open, closed } = visibleProjects(v);
  const live = new Map(spaces().map(s => [s.id, s]));
  const focusedBox = v.handle.is_focused();
  return v_flex().id("section-projects").flex_1().flex_grow(2).min_h(0).w_full().bg(t.background)
    .border(1).border_color(focusedBox ? t.accent : t.border).rounded(3)
    .on_mouse_down("left", () => v.handle.focus())
    .child(sectionHeader("01", "PROJECTS · ⌘1", t.accent, [
      iconButton("projects-search", "search", "Search projects · ⌘G", () => boardCommand(v, "jump", { notify() {} }), 23),
      countBadge(open.length, t.accent)]))
    .child(tagBar(v) ?? div())
    .when(focusedBox, el => el.child(div().px(10).py(5).text_size(9).text_color(t.dim).child("↑↓ ⌘T ⌘N · move   ↵ · open   ⌘G · search")))
    .when(v.filter.length > 0, el => el.child(h_flex().id("filter-banner").mx(5).mt(5).px(8).h(24).gap(6).flex_none().items_center().rounded(2)
      .bg(t.blocked + "18").border(1).border_color(t.blocked + "60")
      .child(div().flex_1().truncate().text_size(9.5).text_color(t.foreground)
        .child(`Filter ${v.filter.map(x => "#" + x).join(" + ")}` + (hiddenCount(v) ? ` · ${hiddenCount(v)} project${hiddenCount(v) > 1 ? "s" : ""} hidden` : "")))
      .child(div().id("filter-clear").px(5).h(18).flex().items_center().rounded(2).text_size(9).text_color(t.blocked).cursor_pointer()
        .hover(s => s.bg(t.hover)).on_click((_e, cx) => { v.filter = []; if (!checking()) localStorage.setItem("tag-filter-v1", "[]"); cx.notify(); })
        .child("Show all"))))
    .child(v_flex().id("project-scroll").flex_1().min_h(0).px(5).pt(5).pb(6).gap(4).overflow_y_scrollbar().track_scroll(v.scroll)
      .when(!open.length, el => el.child(div().px(6).py(7).text_size(10.5).text_color(t.dim)
        .child(v.filter.length ? "No project with these tags." : "No open project.")))
      .children(open.map(p => projectRow(v, p, live.get(p.space))))
      .when(closed.length > 0, el => el
        .child(h_flex().id("toggle-closed").mt(6).px(6).h(24).gap(6).items_center().rounded(2).cursor_pointer().hover(s => s.bg(t.hover))
          .on_click((_e, cx) => { v.showClosed = !v.showClosed; cx.notify(); })
          .child(svg(ICON(v.showClosed ? "chevron-down" : "chevron-right")).size(11).text_color(t.dim))
          .child(div().text_size(9).font_family("Geist Mono").text_color(t.dim).child(`ARCHIVED (${closed.length})`)))
        .when(v.showClosed, el => el.children(closed.map(p => projectRow(v, p, null))))));
}

function alertRow(v, kind, item, top = false) {
  const t = theme();
  const color = kind === "blocked" ? t.blocked : t.done;
  const current = focused()?.terminal === item.terminal;
  return h_flex().id(`alert-${kind}-${item.terminal}`).w_full().min_w(0).px(8).py(7).gap(8).flex_none().items_center().rounded(2)
    .border_l(current ? 3 : 2).border_color(color).bg(current ? t.selected : color + "0d").cursor_pointer().hover(s => s.bg(t.hover))
    .on_click((_e, cx) => {
      dismissFinished(v, item.terminal);
      if (!goToAgent(item.terminal) && item.space) run("space.select", { id: item.space });
      cx.notify();
    })
    .child(kind === "blocked" ? div().size(7).flex_none().bg(color).loop("opacity", { from: 0.35, to: 1, period: 1100 })
      : svg(ICON("check")).size(12).flex_none().text_color(color))
    .child(v_flex().flex_1().min_w(0).gap(3)
      .child(div().truncate().text_size(11.5).text_color(t.foreground).child(item.title))
      .child(div().truncate().text_size(9.5).text_color(color).child([kind === "blocked" ? "Needs your input " + ago(item.at) : "Finished " + ago(item.at), item.project].filter(Boolean).join(" · "))))
    .when(top, el => el.child(div().px(4).h(16).flex().flex_none().items_center().rounded(2).border(1).border_color(color + "60")
      .text_size(8.5).font_family("Geist Mono").text_color(color).child("⌘K")))
    .child(iconButton("dismiss-" + item.terminal, "x", "Mark as read", (_e, cx) => { dismissFinished(v, item.terminal); cx.notify(); }, 22));
}

function ago(at) {
  const m = Math.round((Date.now() - at) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
}

function alertsSection(v) {
  const t = theme();
  const items = attentionItems(v);
  return v_flex().id("section-alerts").flex_1().flex_grow(1).min_h(0).w_full().bg(t.background).border(1).border_color(t.border).rounded(3)
    .child(sectionHeader("02", "NEEDS YOU · ⌘K latest", t.blocked, [
      ...(items.length ? [div().id("clear-finished").px(5).h(21).flex().items_center().rounded(2).text_size(9).text_color(t.dim)
        .cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Mark everything as read")
        .on_click((_e, cx) => { dismissFinished(v, null); cx.notify(); }).child("Clear")] : []),
      countBadge(items.length, t.blocked)]))
    .child(v_flex().id("alert-scroll").flex_1().min_h(0).px(5).pt(5).pb(6).gap(4).overflow_y_scrollbar()
      .when(!items.length, el => el.child(div().px(6).py(7).text_size(10.5).text_color(t.dim).child("Nothing waiting.")))
      .children(items.map((item, index) => alertRow(v, item.kind, item, index === 0))));
}

export function boardRender(v, cx) {
  const t = theme();
  if (!checking() && v.loaded) {
    const data = JSON.parse(JSON.stringify(store()));
    if (syncWithSpaces(data, spaces())) persist(data);
    if (shared("projets.refresh") && shared("projets.refresh") !== v.lastRefreshRequest) {
      v.lastRefreshRequest = shared("projets.refresh");
      refreshIntegrations(v, cx);
    }
  }
  trackFinished(v);
  const saved = shared("projets.notes-saved");
  if (saved && saved !== v.notesSavedSeen && !checking()) {
    v.notesSavedSeen = saved;
    cx.spawn(async cx => { await loadNoteCounts(v); cx.notify(); });
  }
  const order = [...agents().filter(a => a.status === "blocked"), ...agents().filter(a => a.status !== "blocked")].map(a => a.address);
  setAgentOrder(order);
  orient(v);
  return v_flex().id("projets-board").track_focus(v.handle).on_key_down((e, cx) => key(v, e, cx))
    .on_size_change((size, cx) => { v.boardSize = size; orient(v); })
    .size_full().min_h(0).bg(t.chrome).px(10).pb(8).gap(8)
    .child(h_flex().h(40).flex_none().px(4).gap(3).items_center()
      .child(h_flex().mr(4).gap(2).items_center().child(div().w(2).h(11).bg(t.accent)).child(div().w(2).h(7).bg(t.accent + "70")))
      .child(div().flex_1().text_size(10.5).font_semibold().text_color(t.foreground).child("PROJECTS"))
      .child(iconButton("board-new", "folder-plus", "New project · ⌘⇧N", () => openOverlay({ mod: "projets", kind: "dialog", width: 560, height: 470, props: { role: "jump", mode: "create" } })))
      .child(iconButton("board-move", "git-compare", "Move the active tab to a project · ⌘⇧G", () => boardCommand(v, "move", { notify() {} })))
      .child(iconButton("board-panel", "panel-right", "Project card · ⌘I", () => run("layout.toggle", { id: "project-panel" })))
      .child(iconButton("board-settings", "settings", "Settings · ⌘,", () => run("app.settings"))))
    .child(projectsSection(v))
    .child(alertsSection(v));
}
