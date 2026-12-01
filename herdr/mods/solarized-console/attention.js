// One stop per tab, in the app's space/tab order. Focus its blocked agent,
// including the right pane when an agent shares a tab with other terminals.
export function nextAttentionTarget(spaces, agents, currentTab, completedTabs = [], completedTerminals = []) {
  const blocked = new Map();
  const ignored = new Set(completedTerminals);
  for (const agent of agents) {
    if (agent.status === "blocked" && !ignored.has(agent.address) && !blocked.has(agent.tab)) blocked.set(agent.tab, agent);
  }
  const ordered = spaces.flatMap(space => space.tabs.map(tab => ({ space: space.id, tab: tab.id,
    waiting: tab.status === "blocked" || blocked.has(tab.id), terminal: blocked.get(tab.id)?.address ?? null })));
  const completed = new Set(completedTabs);
  const waiting = ordered.filter(tab => tab.waiting && !completed.has(tab.tab));
  if (!waiting.length) return null;
  const current = waiting.findIndex(tab => tab.tab === currentTab);
  if (current >= 0) return waiting[(current + 1) % waiting.length];
  const index = ordered.findIndex(tab => tab.tab === currentTab);
  return waiting.find(tab => ordered.indexOf(tab) > index) ?? waiting[0];
}
