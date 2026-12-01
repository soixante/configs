// Resolve the conversation identity before choosing a notification label.
// Never identify a conversation by provider alone: several can use the same agent.
export function notificationContent(notification, rows, agents, panes) {
  const action = notification.action ?? {}, args = action.args ?? {};
  const terminal = typeof args.terminal === "string" ? args.terminal : null;
  let candidates = terminal ? rows.filter(row => row.terminal === terminal) : [];
  if (!terminal && action.name === "tab.select" && typeof args.id === "string") {
    const terminals = new Set(panes.filter(pane => pane.tab === args.id).map(pane => pane.terminal));
    candidates = rows.filter(row => terminals.has(row.terminal));
  }
  if (!terminal && candidates.length === 0) {
    // Some native alerts carry the terminal title as their body rather than
    // a focus action. Accept only an exact, unique live-title match.
    const titles = new Set([notification.title, notification.body].filter(Boolean));
    const matches = agents.filter(agent => agent.title && titles.has(agent.title));
    const terminals = new Set(matches.map(agent => agent.address));
    candidates = rows.filter(row => terminals.has(row.terminal));
  }
  if (candidates.length !== 1 || !candidates[0].renamed) return {};
  const row = candidates[0];
  const agent = agents.find(agent => agent.address === row.terminal);
  const nativeTitle = agent?.title;
  let body = notification.body;
  if (!body || body === nativeTitle || body === row.title) body = notification.title;
  if (body === nativeTitle || body === row.title) body = "";
  return { title: row.title, body };
}
