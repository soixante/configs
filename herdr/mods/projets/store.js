// Pure helpers for the project store. A project is a Herdr space plus what
// lives outside the terminal: tags, conversations, merge requests, a Notion
// ticket, links and free notes. Data: ~/.config/herdr-app/projects/projets.json.

import { shared } from "herdr";

export const TAG_COLORS = ["#b58900", "#cb4b16", "#dc322f", "#d33682", "#6c71c4", "#268bd2", "#2aa198", "#859900"];
export const TAG_PALETTE = [...TAG_COLORS, "#586e75"];
export const GENERIC_BRANCHES = new Set(["main", "master", "develop", "dev", "staging", "preprod", "production", "prod", "HEAD"]);

// A color chosen in the ⌘E dialog (projets.json "tagColors"), else one
// derived from the name: stable, but without meaning.
export function autoTagColor(tag) {
  let h = 0;
  for (const c of String(tag)) h = (h * 31 + c.codePointAt(0)) >>> 0;
  return TAG_COLORS[h % TAG_COLORS.length];
}

export function tagColor(tag) {
  return shared("projets.data")?.tagColors?.[tag] ?? autoTagColor(tag);
}

export function emptyStore() {
  return { version: 1, projects: [] };
}

export function parseStore(text) {
  try {
    const data = JSON.parse(text);
    if (data && Array.isArray(data.projects)) return data;
  } catch {}
  return emptyStore();
}

export function newId() {
  return "pr" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

export function blankProject(space) {
  return { id: newId(), space: space.id, name: space.name, folder: space.folder ?? "", machine: space.machine ?? null,
    tags: [], conversations: [], mrs: [], notion: null, links: [], closed: false,
    createdAt: Date.now(), updatedAt: Date.now() };
}

// Every space is a project; a project whose space went away is "closed" and
// can be reopened. Returns [store, changed].
export function syncWithSpaces(store, spaces) {
  let changed = false;
  const bySpace = new Map(store.projects.filter(p => p.space).map(p => [p.space, p]));
  const live = new Set(spaces.map(s => s.id));
  for (const space of spaces) {
    let project = bySpace.get(space.id);
    if (!project) {
      // A space reopened from a closed project by name is the same project.
      // (Reopen, or a space recreated under the same name after ctrl-D.)
      project = store.projects.filter(p => p.closed && p.name === space.name)
        .sort((a, b) => (b.pendingReopen ? 1 : 0) - (a.pendingReopen ? 1 : 0) || (b.closedAt ?? 0) - (a.closedAt ?? 0))[0];
      if (project) { project.space = space.id; project.closed = false; project.archived = false; delete project.pendingReopen; }
      else { project = blankProject(space); store.projects.push(project); }
      changed = true;
    }
    if (project.closed) { project.closed = false; project.archived = false; changed = true; }
    if (project.name !== space.name || (space.folder && project.folder !== space.folder)) {
      project.name = space.name;
      if (space.folder) project.folder = space.folder;
      changed = true;
    }
  }
  for (const project of store.projects) {
    if (!project.closed && !live.has(project.space)) {
      // Archived only through the Archive button (confirmed within 2 min);
      // a space that closed otherwise (ctrl-D on its last terminal) stays in the list.
      project.closed = true; project.closedAt = Date.now();
      project.archived = Date.now() - (project.archiveRequestedAt ?? 0) < 120000;
      delete project.archiveRequestedAt;
      changed = true;
    }
  }
  return changed;
}

export function projectBySpace(store, spaceId) {
  return store.projects.find(p => !p.closed && p.space === spaceId) ?? null;
}

export function allTags(store) {
  const count = new Map();
  for (const p of store.projects) for (const t of p.tags ?? []) count.set(t, (count.get(t) ?? 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([t]) => t);
}

// A project's own branches: every MR / PR opened from one of them belongs to
// it. A branch belongs to one project at most. (Older data: a single "branch".)
export function ownBranches(p) {
  return p?.ownBranches ?? (p?.branch ? [p.branch] : []);
}

export function validBranch(name) {
  const b = String(name ?? "").trim();
  return Boolean(b) && !/[\s~^:?*\[\\]|\.\.|\/\/|^\/|\/$|\.lock$/.test(b);
}

// Give `branch` to project `id`, taking it from any other project.
// Returns the name of the project it was taken from, if any.
export function claimBranch(data, id, branch) {
  let from = null;
  for (const p of data.projects) {
    const list = ownBranches(p);
    delete p.branch;
    if (p.id === id) p.ownBranches = list.includes(branch) ? list : [...list, branch];
    else if (list.includes(branch)) { p.ownBranches = list.filter(b => b !== branch); from = p.name; }
    else p.ownBranches = list;
  }
  return from;
}

export function releaseBranch(data, id, branch) {
  const p = data.projects.find(x => x.id === id);
  if (!p) return false;
  const list = ownBranches(p);
  delete p.branch;
  p.ownBranches = list.filter(b => b !== branch);
  return list.length !== p.ownBranches.length;
}

// "Ajout d'un composant" → "feat/ajout-d-un-composant"
export function branchSlug(name, prefix = "feat/") {
  const slug = String(name ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48).replace(/-+$/, "");
  return slug ? prefix + slug : "";
}

export function normalizeTag(text) {
  return String(text ?? "").trim().replace(/^#/, "").replace(/\s+/g, "-").toLowerCase().slice(0, 32);
}

// https://gitlab.host/group/sub/repo/-/merge_requests/123
// https://github.com/owner/repo/pull/12
export function parseMrUrl(url) {
  const text = String(url ?? "").trim();
  const m = /^https?:\/\/([^/]+)\/(.+?)\/-\/merge_requests\/(\d+)/.exec(text);
  if (m) return { host: m[1], path: m[2], iid: Number(m[3]), provider: "gitlab", url: `https://${m[1]}/${m[2]}/-/merge_requests/${m[3]}` };
  const g = /^https?:\/\/(?:www\.)?github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(text);
  return g ? { host: "github.com", path: g[1], iid: Number(g[2]), provider: "github", url: `https://github.com/${g[1]}/pull/${g[2]}` } : null;
}

export function isGithubMr(m) {
  return m?.provider === "github" || /(^|\.)github\.com$/i.test(m?.host ?? "");
}

export function mrRef(m) {
  return (isGithubMr(m) ? "#" : "!") + m.iid;
}

// git@host:group/repo.git or https://host/group/repo(.git)
export function parseRemote(remote) {
  const s = String(remote ?? "").trim();
  // URL form first: in ssh://git@host:2201/group/repo the ":2201" is a port, not the path.
  let m = /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+?)(?:\.git)?\/?$/.exec(s) ?? /^[^@\/]+@([^:\/]+):(.+?)(?:\.git)?$/.exec(s);
  return m ? { host: m[1], path: m[2] } : null;
}

// Page id of a Notion URL. A ticket opened from a database view looks like
// …/<database id>?v=<view>&p=<page id>: the page is the "p" parameter.
export function notionPageId(url) {
  const text = String(url ?? "").replace(/-/g, "");
  const param = /[?&]p=([0-9a-f]{32})/i.exec(text);
  if (param) return param[1].toLowerCase();
  const path = text.split(/[?#]/)[0];
  const m = /([0-9a-f]{32})$/i.exec(path) ?? /([0-9a-f]{32})/i.exec(path);
  return m ? m[1].toLowerCase() : null;
}

export function isUrl(text) {
  return /^https?:\/\/\S+$/i.test(String(text ?? "").trim());
}

export function linkTitle(url) {
  try {
    const u = new URL(url);
    const tail = u.pathname.replace(/\/$/, "").split("/").pop();
    return u.hostname.replace(/^www\./, "") + (tail ? " / " + decodeURIComponent(tail).slice(0, 60) : "");
  } catch { return url; }
}

export function normalize(text) {
  return String(text ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[’‘]/g, "'").toLowerCase().trim();
}

function match(text, token) {
  if (text === token) return 160;
  if (text.startsWith(token)) return 120;
  const at = text.indexOf(token);
  if (at >= 0) return 90 - Math.min(at, 40);
  let pos = -1, gaps = 0;
  for (const letter of token) {
    const next = text.indexOf(letter, pos + 1);
    if (next < 0) return null;
    gaps += next - pos - 1;
    pos = next;
  }
  return Math.max(1, 40 - gaps);
}

// rows: [{ key, title, context, boost }]
export function search(rows, query) {
  const tokens = normalize(query).split(/\s+/).filter(Boolean);
  return rows.map((row, index) => {
    const title = normalize(row.title), context = normalize(row.context);
    let score = row.boost ?? 0;
    for (const token of tokens) {
      const a = match(title, token), b = match(context, token);
      if (a === null && b === null) return null;
      score += Math.max(a === null ? -Infinity : a * 3, b === null ? -Infinity : b);
    }
    return { row, score, index };
  }).filter(Boolean).sort((a, b) => b.score - a.score || a.index - b.index).map(x => x.row);
}

export function finishedTitle(agent, taskTitle) {
  return taskTitle(agent);
}
