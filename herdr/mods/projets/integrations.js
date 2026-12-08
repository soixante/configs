// GitLab (through glab, the person's own auth) and Notion (an integration
// token in projects/notion-token). Both are read-only.
import { exec, readTextFile, appHome } from "herdr";
import { parseRemote, notionPageId } from "./store.js";

const remoteCache = new Map();

export async function repoOf(cwd) {
  if (!cwd) return null;
  if (remoteCache.has(cwd)) return remoteCache.get(cwd);
  let repo = null;
  try {
    const r = await exec("git", ["-C", cwd, "remote", "get-url", "origin"], { timeout: 3000 });
    if (r.code === 0) repo = parseRemote(r.stdout);
  } catch {}
  remoteCache.set(cwd, repo);
  return repo;
}

// Hosts glab is logged in to (`glab auth status` prints each host on its own line).
// Anything else (github.com…) is never asked.
let glabHostsCache = null;
export async function glabHosts() {
  if (glabHostsCache && Date.now() - glabHostsCache.at < 600000) return glabHostsCache.hosts;
  let hosts = glabHostsCache?.hosts ?? null;
  try {
    // Slow when a configured host does not answer (gitlab.com without a token).
    const r = await exec("glab", ["auth", "status"], { timeout: 60000 });
    // Each host on its own line, then its checks: keep those "Logged in".
    const found = new Set();
    let current = null;
    for (const raw of (r.stdout + "\n" + r.stderr).split("\n")) {
      const line = raw.trim();
      if (/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(line)) current = line;
      else if (current && /Logged in to/i.test(line)) found.add(current);
    }
    if (found.size) hosts = found;
  } catch {}
  glabHostsCache = { at: Date.now(), hosts };
  return hosts;
}

async function glab(host, path) {
  const r = await exec("glab", ["api", "--hostname", host, path], { timeout: 20000 });
  if (r.code !== 0) {
    const text = (r.stderr || r.stdout || "").trim();
    const err = new Error(/401|invalid_token|expired/i.test(text)
      ? `GitLab: token expired — run “glab auth login --hostname ${host}”`
      : `GitLab (${host}) unavailable: ` + text.split("\n")[0].slice(0, 120));
    throw err;
  }
  return JSON.parse(r.stdout);
}

export function mrFromApi(host, mr) {
  const out = { url: mr.web_url, host, path: mr.references?.full?.split("!")[0] ?? "", iid: mr.iid,
    title: mr.title, state: mr.draft ? "draft" : mr.state, branch: mr.source_branch,
    updatedAt: Date.parse(mr.updated_at) || 0,
    mergeStatus: mr.detailed_merge_status ?? null, conflicts: Boolean(mr.has_conflicts),
    author: mr.author?.username ?? null, createdAt: Date.parse(mr.created_at) || 0 };
  // Only the single-MR endpoint carries the pipeline.
  if ("head_pipeline" in mr) {
    const hp = mr.head_pipeline;
    out.pipeline = hp ? { id: hp.id, status: hp.status, url: hp.web_url, projectId: hp.project_id ?? mr.project_id } : null;
  }
  return out;
}

// Names of the failed jobs of a pipeline (the "tests" that broke).
export async function failedJobs(host, path, pipelineId) {
  const jobs = await glab(host, `projects/${encodeURIComponent(path)}/pipelines/${pipelineId}/jobs?scope[]=failed&per_page=20`);
  return jobs.filter(j => !j.allow_failure).map(j => j.name);
}

// The person's own MRs on a host, most recently updated first.
export async function myMergeRequests(host) {
  const list = await glab(host, "merge_requests?scope=created_by_me&state=all&per_page=60&order_by=updated_at");
  return list.map(mr => mrFromApi(host, mr));
}

export async function branchMergeRequests(host, path, branch) {
  const list = await glab(host, `projects/${encodeURIComponent(path)}/merge_requests?source_branch=${encodeURIComponent(branch)}&state=opened`);
  return list.map(mr => mrFromApi(host, mr));
}

// Who "me" is on a forge, to keep only MRs / PRs the person opened.
const loginCache = new Map();
export async function myLogin(host) {
  if (loginCache.has(host)) return loginCache.get(host);
  let login = null;
  try {
    if (isGithub(host)) login = (await githubToken()) ? (await gh("user")).login : null;
    else login = (await glab(host, "user")).username;
  } catch {}
  if (login) loginCache.set(host, login);
  return login;
}

// Open MRs from a branch, in every project of the instance (a project's own branch).
export async function gitlabBranchMRs(host, branch) {
  const list = await glab(host, `merge_requests?scope=all&state=opened&per_page=20&source_branch=${encodeURIComponent(branch)}`);
  return list.map(mr => mrFromApi(host, mr));
}

export async function mergeRequest(host, path, iid) {
  return mrFromApi(host, await glab(host, `projects/${encodeURIComponent(path)}/merge_requests/${iid}`));
}

export async function notionToken() {
  const text = await readTextFile(appHome() + "/projects/notion-token");
  return text?.trim() || null;
}

function plain(rich) {
  return (rich ?? []).map(r => r.plain_text ?? "").join("").trim();
}

// Title and "where it is" (a status or select property: Statut, Status, État…).
export async function notionPage(url, token) {
  const id = notionPageId(url);
  if (!id || !token) return null;
  const res = await fetch("https://api.notion.com/v1/pages/" + id, {
    headers: { Authorization: "Bearer " + token, "Notion-Version": "2022-06-28" } });
  if (!res.ok) throw new Error("Notion " + res.status);
  const page = await res.json();
  let title = null, status = null, statusColor = null;
  const props = Object.entries(page.properties ?? {});
  for (const [, p] of props) if (p.type === "title") title = plain(p.title);
  const preferred = props.find(([name, p]) => p.type === "status" && p.status)
    ?? props.find(([name, p]) => p.type === "select" && p.select && /statu|état|etat|stage|étape|colonne|column|state/i.test(name));
  if (preferred) {
    const v = preferred[1].status ?? preferred[1].select;
    status = v.name; statusColor = v.color;
  }
  return { title, status, statusColor, checkedAt: Date.now() };
}

// ---------- GitHub (pull requests) ----------
// Token from `gh auth token` when gh is installed and logged in; otherwise
// anonymous calls (public repos only, 60 requests an hour).

export const isGithub = host => /(^|\.)github\.com$/i.test(host ?? "");

let ghTokenCache = null;
export async function githubToken() {
  if (ghTokenCache && Date.now() - ghTokenCache.at < 600000) return ghTokenCache.token;
  let token = null;
  try {
    const r = await exec("gh", ["auth", "token"], { timeout: 10000 });
    if (r.code === 0 && r.stdout.trim()) token = r.stdout.trim();
  } catch {}
  ghTokenCache = { at: Date.now(), token };
  return token;
}

async function gh(path) {
  const token = await githubToken();
  const headers = { Accept: "application/vnd.github+json", "User-Agent": "herdr-projets", "X-GitHub-Api-Version": "2022-11-28" };
  if (token) headers.Authorization = "Bearer " + token;
  const res = await fetch("https://api.github.com/" + path, { headers });
  if (!res.ok) {
    const hint = token ? "" : " — install gh, then “gh auth login” (private repos, higher limits)";
    throw new Error(`GitHub unavailable: HTTP ${res.status} (${path.split("?")[0]})` + (res.status === 403 && !token ? " (anonymous rate limit reached)" : "") + hint);
  }
  return res.json();
}

const GH_MERGE = { clean: "mergeable", has_hooks: "mergeable", dirty: "conflict", behind: "need_rebase",
  blocked: "blocked_status", unstable: "ci_must_pass", draft: "draft_status", unknown: "checking" };

function prFromApi(pr) {
  return { url: pr.html_url, host: "github.com", path: pr.base?.repo?.full_name ?? "", iid: pr.number,
    title: pr.title, state: pr.merged_at ? "merged" : pr.state === "closed" ? "closed" : pr.draft ? "draft" : "opened",
    branch: pr.head?.ref ?? null, updatedAt: Date.parse(pr.updated_at) || 0, provider: "github",
    author: pr.user?.login ?? null, createdAt: Date.parse(pr.created_at) || 0 };
}

// All the person's open PRs with their branch, in one GraphQL call (the REST
// search API refuses bursts of one query per branch).
export async function githubMyOpenPRs() {
  const token = await githubToken();
  if (!token) return [];
  const query = `{ search(query: "is:pr is:open author:@me", type: ISSUE, first: 100) {
    nodes { ... on PullRequest { url number title headRefName isDraft repository { nameWithOwner } } } } }`;
  const res = await fetch("https://api.github.com/graphql", { method: "POST",
    headers: { Authorization: "Bearer " + token, "User-Agent": "herdr-projets", "Content-Type": "application/json" },
    body: JSON.stringify({ query }) });
  if (!res.ok) throw new Error(`GitHub unavailable: HTTP ${res.status} (graphql)`);
  const data = await res.json();
  return (data?.data?.search?.nodes ?? []).filter(n => n?.url).map(n => ({ url: n.url, host: "github.com",
    path: n.repository.nameWithOwner, iid: n.number, title: n.title, state: n.isDraft ? "draft" : "opened",
    branch: n.headRefName, provider: "github" }));
}

// Open PRs from a branch, in any repo (needs a gh token: GitHub search).
export async function githubBranchSearch(branch) {
  if (!(await githubToken())) return [];
  const q = encodeURIComponent(`is:pr is:open author:@me head:${branch}`);
  const res = await gh(`search/issues?q=${q}&per_page=20`);
  return (res.items ?? []).map(i => {
    const m = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(i.html_url ?? "");
    return m ? { url: i.html_url, host: "github.com", path: m[1], iid: Number(m[2]), title: i.title, state: i.draft ? "draft" : "opened", branch, provider: "github" } : null;
  }).filter(Boolean);
}

export async function githubBranchPulls(path, branch) {
  const owner = path.split("/")[0];
  const list = await gh(`repos/${path}/pulls?head=${encodeURIComponent(owner + ":" + branch)}&state=all&per_page=10`);
  return list.map(prFromApi);
}

// One PR with its merge state and its checks (GitHub Actions and other apps).
export async function githubPull(path, number) {
  const pr = await gh(`repos/${path}/pulls/${number}`);
  const out = prFromApi(pr);
  out.mergeStatus = pr.merged_at || pr.state === "closed" ? "not_open" : GH_MERGE[pr.mergeable_state] ?? null;
  out.conflicts = pr.mergeable_state === "dirty";
  out.pipeline = null;
  try {
    const runs = (await gh(`repos/${path}/commits/${pr.head.sha}/check-runs?per_page=100`)).check_runs ?? [];
    if (runs.length) {
      const failed = runs.filter(r => ["failure", "timed_out", "action_required"].includes(r.conclusion)).map(r => r.name);
      const running = runs.some(r => r.status !== "completed");
      const cancelled = runs.every(r => r.conclusion === "cancelled");
      out.pipeline = { id: pr.head.sha, url: pr.html_url + "/checks",
        status: failed.length ? "failed" : running ? "running" : cancelled ? "canceled" : "success", failed };
    }
  } catch {}
  return out;
}
