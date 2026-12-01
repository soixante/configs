export const PROVIDERS = [
  { id: "codex", name: "Codex", color: "#268bd2", legend: "Extérieur", code: "CX" },
  { id: "claude", name: "Claude", color: "#cb4b16", legend: "Intérieur", code: "CL" },
];

export function validWindows(snapshot, now) {
  return (snapshot?.windows ?? []).filter(w => Number.isFinite(w.used)
    && w.used >= 0 && w.used <= 100 && (!w.resetsAt || w.resetsAt > now));
}

export function mainWindow(snapshot, now) {
  return validWindows(snapshot, now)[0] ?? null;
}

export function percent(value) {
  if (!Number.isFinite(value)) return "—";
  return value < 1 && value > 0 ? "< 1" : String(Math.round(value));
}

export function resetLabel(timestamp, now) {
  if (!timestamp) return "Réinitialisation non communiquée";
  const minutes = Math.max(0, Math.ceil((timestamp - now) / 60));
  if (minutes <= 0) return "Réinitialisation à confirmer";
  if (minutes < 60) return `Réinitialisation dans ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Réinitialisation dans ${hours} h ${minutes % 60} min`;
  return `Réinitialisation dans ${Math.floor(hours / 24)} j ${hours % 24} h`;
}

export function measurementLabel(snapshot, now) {
  if (!snapshot?.observedAt) return "En attente de télémétrie";
  const age = Math.max(0, now - snapshot.observedAt);
  if (age < 120) return "Mesure reçue à l’instant";
  if (age < 3600) return `Dernière mesure : ${Math.floor(age / 60)} min`;
  if (age < 86400) return `Dernière mesure : ${Math.floor(age / 3600)} h`;
  return `Dernière mesure : ${Math.floor(age / 86400)} j`;
}
