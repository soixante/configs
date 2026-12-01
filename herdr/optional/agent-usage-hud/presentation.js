// Two Claude gauges: the 5-hour session window and the weekly (7-day) window,
// both from the status line (capture_claude.py).
export const PROVIDERS = [
  { id: "claude-5h", source: "claude", minutes: 300, name: "Claude · 5 hours", color: "#cb4b16" },
  { id: "claude-7d", source: "claude", minutes: 10080, name: "Claude · week", color: "#6c71c4" },
];

export function validWindows(snapshot, now) {
  return (snapshot?.windows ?? []).filter(w => Number.isFinite(w.used)
    && w.used >= 0 && w.used <= 100 && (!w.resetsAt || w.resetsAt > now));
}

export function mainWindow(snapshot, now, minutes) {
  const windows = validWindows(snapshot, now);
  return (minutes ? windows.find(w => w.minutes === minutes) : windows[0]) ?? null;
}

export function percent(value) {
  if (!Number.isFinite(value)) return "—";
  return value < 1 && value > 0 ? "< 1" : String(Math.round(value));
}

export function resetLabel(timestamp, now) {
  if (!timestamp) return "Reset time unknown";
  const minutes = Math.max(0, Math.ceil((timestamp - now) / 60));
  if (minutes <= 0) return "Reset pending";
  if (minutes < 60) return `Resets in ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Resets in ${hours} h ${minutes % 60} min`;
  return `Resets in ${Math.floor(hours / 24)} d ${hours % 24} h`;
}

export function measurementLabel(snapshot, now) {
  if (!snapshot?.observedAt) return "Waiting for telemetry";
  const age = Math.max(0, now - snapshot.observedAt);
  if (age < 120) return "Measured just now";
  if (age < 3600) return `Last measured ${Math.floor(age / 60)} min ago`;
  if (age < 86400) return `Last measured ${Math.floor(age / 3600)} h ago`;
  return `Last measured ${Math.floor(age / 86400)} d ago`;
}
