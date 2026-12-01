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
  let hosts = null;
  try {
    const r = await exec("glab", ["auth", "status"], { timeout: 15000 });
    const found = (r.stdout + "\n" + r.stderr).split("\n").map(l => l.trim()).filter(l => /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(l));
    if (found.length) hosts = new Set(found);
  } catch {}
  glabHostsCache = { at: Date.now(), hosts };
  return hosts;
}

async function glab(host, path) {
  const r = await exec("glab", ["api", "--hostname", host, path], { timeout: 20000 });
  if (r.code !== 0) {
    const text = (r.stderr || r.stdout || "").trim();
    const err = new Error(/401|invalid_token|expired/i.test(text)
      ? `GitLab : jeton expiré — lance « glab auth login --hostname ${host} »`
      : `GitLab (${host}) indisponible : ` + text.split("\n")[0].slice(0, 120));
    throw err;
  }
  return JSON.parse(r.stdout);
}

export function mrFromApi(host, mr) {
  const out = { url: mr.web_url, host, path: mr.references?.full?.split("!")[0] ?? "", iid: mr.iid,
    title: mr.title, state: mr.draft ? "draft" : mr.state, branch: mr.source_branch,
    updatedAt: Date.parse(mr.updated_at) || 0,
    mergeStatus: mr.detailed_merge_status ?? null, conflicts: Boolean(mr.has_conflicts) };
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
    ?? props.find(([name, p]) => p.type === "select" && p.select && /statu|état|etat|stage|étape|colonne/i.test(name));
  if (preferred) {
    const v = preferred[1].status ?? preferred[1].select;
    status = v.name; statusColor = v.color;
  }
  return { title, status, statusColor, checkedAt: Date.now() };
}
