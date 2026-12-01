// Store reads/writes shared by every copy (sidebar, panel, Cmd G dialog).
import { shared, setShared, readTextFile, writeTextFile, appHome, checking, run, spaces, panes, agents, hc, notify, exec } from "herdr";
import { emptyStore } from "./store.js";

export const KEY = "projets.data";
export const CATALOG = "projets.catalog";
export const GITLAB = "projets.gitlab";

export const storePath = () => appHome() + "/projects/projets.json";
export const notesPath = id => appHome() + "/projects/notes/" + id + ".md";

export function store() {
  return shared(KEY) ?? emptyStore();
}

let queue = Promise.resolve();
// Compare-and-swap writes, one after another, latest content wins.
export function saveText(path, text) {
  if (checking()) return queue;
  queue = queue.then(async () => {
    const current = await readTextFile(path);
    if (current !== text) await writeTextFile(path, text, current);
  }).catch(e => console.log("projets: write failed " + path + " " + e));
  return queue;
}

export function persist(data) {
  setShared(KEY, data);
  return saveText(storePath(), JSON.stringify(data, null, 2));
}

export function mutate(fn) {
  const data = JSON.parse(JSON.stringify(store()));
  const result = fn(data);
  if (result === false) return;
  persist(data);
}

export function mutateProject(id, fn) {
  mutate(data => {
    const p = data.projects.find(x => x.id === id);
    if (!p) return false;
    const r = fn(p, data);
    if (r === false) return false;
    p.updatedAt = Date.now();
  });
}

// Show an agent's terminal: its project (space), its tab, then its pane.
// (agent.focus alone does not switch the space shown by this layout.)
export function goToAgent(address) {
  const agent = agents().find(a => a.address === address);
  const pane = panes().find(p => p.terminal === address);
  const tab = agent?.tab ?? pane?.tab;
  const space = agent?.space ?? spaces().find(s => s.tabs.some(t => t.id === tab))?.id;
  if (!space || !tab) return false;
  run("space.select", { id: space });
  run("tab.select", { id: tab });
  run("pane.focus", { terminal: address });
  return true;
}

export function openUrl(url, firefox = false) {
  if (checking()) return;
  exec("open", firefox ? ["-a", "Firefox", url] : [url]).catch(() => {});
}

export function resumeArgv(row) {
  if (!row?.id || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(row.id)) return null;
  if (row.provider === "codex") return ["codex", "--no-daemon", "resume", row.id];
  if (row.provider === "claude") return ["claude", "--resume", row.id];
  return null;
}

function randomHex(n) {
  let s = "";
  while (s.length < n) s += Math.random().toString(16).slice(2);
  return s.slice(0, n);
}

// Move a tab, its terminals still running, into another space: park each
// terminal (it leaves its pane, keeps running), then label it for the target
// space under a new tab id, which Herdr adopts there. Mod panes are dropped.
export function moveTab(tabId, targetSpaceId, cx) {
  const source = spaces().find(s => s.tabs.some(t => t.id === tabId));
  const target = spaces().find(s => s.id === targetSpaceId);
  if (!source || !target || source.id === target.id) return;
  if (source.machine || target.machine) {
    notify({ title: "Déplacement impossible", body: "Seuls les onglets de cette machine peuvent changer de projet.", level: "warning" });
    return;
  }
  const tab = source.tabs.find(t => t.id === tabId);
  const terminals = panes().filter(p => p.tab === tabId && p.terminal).map(p => p.terminal);
  if (!terminals.length) return;
  const newTab = "tb" + randomHex(32);
  const name = tab?.named ? tab.name : null;
  for (const terminal of terminals) run("terminal.park", { terminal });
  cx.timer.after(700, cx => {
    cx.spawn(async cx => {
      for (const terminal of terminals) await hc(["label", terminal, "herdr.space=" + target.id, "herdr.tab=" + newTab]);
      cx.timer.after(900, () => {
        if (name) run("tab.rename", { id: newTab, name });
      });
    });
  });
}
