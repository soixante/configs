import { taskTitle } from "./model.js";

export const PROVIDERS = {
  codex: { label: "Codex", color: "#268bd2" },
  claude: { label: "Claude", color: "#cb4b16" },
  other: { label: "Agent", color: "#657b83" },
};

export function providerOf(agent) {
  const text = `${agent?.app ?? ""} ${agent?.program?.key ?? ""}`.toLowerCase();
  return text.includes("claude") ? "claude" : text.includes("codex") ? "codex" : "other";
}

export function conversationGroups(catalog, agents, panes, spaces, completed, hidden = {}) {
  const byTerminal = new Map(agents.map(agent => [agent.address, agent]));
  const byPaneTerminal = new Map(panes.filter(pane => pane.terminal).map(pane => [pane.terminal, pane]));
  const spaceByTab = new Map(spaces.flatMap(space => space.tabs.map(tab => [tab.id, space])));
  const rows = [];
  const mapped = new Set();
  const attached = new Map(catalog.filter(row => row.terminal && byPaneTerminal.has(row.terminal)).map(row => [row.key, row.terminal]));
  const assigned = new Set(attached.values());
  // Older Codex TUIs can share an app-server outside their terminal's process
  // tree. Match only a unique native title + working directory in that case.
  const normalize = text => (text ?? "").normalize("NFKC").replace(/[’‘]/g, "'").trim().toLowerCase();
  for (const agent of agents) {
    if (assigned.has(agent.address)) continue;
    const liveTitle = normalize(taskTitle(agent));
    const cwd = byPaneTerminal.get(agent.address)?.cwd;
    const matches = catalog.filter(row => !attached.has(row.key) && row.provider === providerOf(agent)
      && cwd && row.cwd === cwd && normalize(row.title)
      && (liveTitle === normalize(row.title) || liveTitle.startsWith(normalize(row.title) + " |")));
    if (matches.length === 1) { attached.set(matches[0].key, agent.address); assigned.add(agent.address); }
  }
  for (const conversation of catalog) {
    const terminal = attached.get(conversation.key) ?? conversation.terminal;
    const agent = byTerminal.get(terminal);
    const pane = byPaneTerminal.get(terminal);
    const live = Boolean(pane);
    if (live) mapped.add(terminal);
    rows.push({ ...conversation, terminal: live ? terminal : null, runningElsewhere: live ? false : conversation.runningElsewhere,
      agent, tab: agent?.tab ?? pane?.tab, space: spaceByTab.get(agent?.tab ?? pane?.tab)?.id,
      status: agent?.status ?? pane?.status ?? null, live });
  }
  // New sessions appear immediately, before their native catalog has been written.
  for (const agent of agents) {
    if (mapped.has(agent.address)) continue;
    rows.push({ key: "live:" + agent.address, provider: providerOf(agent), title: taskTitle(agent),
      terminal: agent.address, tab: agent.tab, space: agent.space, agent, live: true,
      status: agent.status, updatedAt: Number.MAX_SAFE_INTEGER, cwd: byPaneTerminal.get(agent.address)?.cwd });
  }
  // Keep removed conversations recoverable even if a later catalog no longer
  // returns them. A snapshot never carries a stale live terminal association.
  const known = new Set(rows.map(row => row.key));
  for (const [key, snapshot] of Object.entries(hidden)) {
    if (known.has(key) || !snapshot || typeof snapshot !== "object") continue;
    rows.push({ ...snapshot, key, terminal: null, live: false, runningElsewhere: false, status: null });
  }
  for (const row of rows) {
    row.hidden = Boolean(hidden[row.key]);
    const choice = completed[row.key];
    row.completed = choice ? choice.done : Boolean(row.nativeArchived);
  }
  rows.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  return { all: rows, ongoing: rows.filter(row => !row.completed && !row.hidden),
    completed: rows.filter(row => row.completed),
    attention: rows.filter(row => !row.completed && row.status === "blocked") };
}
