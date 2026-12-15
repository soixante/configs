// Pure state transitions. Herdr acknowledges "done" as "idle" on focus.
export function taskTitle(agent) {
  const title = (agent.title ?? "").replace(/^\[ [!.] \] /, "")
    .replace(/^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏✦✋⏳✓✔●·\s-]+/u, "").trim();
  const generic = !title || title === agent.address || title === agent.program?.name
    || title.toLowerCase() === agent.program?.key || /^[~/]|^[A-Za-z]:\\/.test(title);
  return agent.pane_name || (agent.tab_named ? agent.tab_name : null)
    || (!generic ? title : null) || agent.program?.name || agent.app || "Agent";
}

export function updateTasks(previous, agents, now) {
  const state = { current: { ...(previous.current ?? {}) }, history: [...(previous.history ?? [])] };
  for (const agent of agents) {
    const old = state.current[agent.address];
    const status = agent.status;
    const completed = status === "done" || (status === "idle" && (old?.status === "working" || old?.completed));
    const record = {
      address: agent.address, title: taskTitle(agent), space: agent.space_name,
      program: agent.program?.name ?? agent.app ?? "Agent", status, completed,
      startedAt: old?.startedAt ?? now,
      completedAt: completed ? (old?.completedAt ?? now) : null
    };
    // A new run keeps the previous finished task in the history.
    if (old?.completed && !completed && status !== "idle") {
      state.history.unshift(old);
      record.startedAt = now;
    }
    state.current[agent.address] = record;
  }
  const live = new Set(agents.map(a => a.address));
  for (const [address, old] of Object.entries(state.current)) {
    if (live.has(address)) continue;
    if (old.completed) state.history.unshift(old);
    delete state.current[address];
  }
  state.history = state.history.slice(0, 60);
  return state;
}

export function taskGroups(state, agents) {
  const byAddress = new Map(agents.map(a => [a.address, a]));
  const live = Object.values(state.current);
  const item = task => ({ ...task, agent: byAddress.get(task.address) });
  return {
    working: live.filter(t => t.status === "working").map(item),
    attention: live.filter(t => !t.completed && t.status !== "working").map(item),
    done: [...live.filter(t => t.completed), ...state.history]
      .sort((a, b) => b.completedAt - a.completedAt).map(task => ({ ...task,
        agent: byAddress.get(task.address), historical: !live.includes(task) }))
  };
}
