"""Read quota telemetry locally; never read credentials or send network requests."""
import datetime
import json
import math
import pathlib
import sys
import time


def number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def quota(value, minutes, percent_key="used_percent", reset_key="resets_at", label=None):
    if not isinstance(value, dict) or not number(value.get(percent_key)):
        return None
    reset = value.get(reset_key)
    return {
        "used": min(100, max(0, value[percent_key])),
        "minutes": minutes,
        "label": label or ("7 jours" if minutes == 10080 else "5 heures" if minutes == 300 else f"{minutes} min"),
        "resetsAt": reset if number(reset) else None,
    }


def codex_snapshot(payload, timestamp):
    windows = []
    for name in ("primary", "secondary"):
        raw = payload.get(name)
        if not isinstance(raw, dict):
            continue
        minutes = raw.get("window_minutes")
        if not number(minutes) or minutes <= 0:
            continue
        window = quota(raw, minutes)
        if window:
            windows.append(window)
    return {"observedAt": timestamp, "windows": windows, "source": "Codex · données locales"}


def read_codex(root):
    newest = None
    # New clients can migrate their history; files remain a read-only fallback.
    paths = sorted(root.rglob("*.jsonl"), key=lambda p: p.stat().st_mtime, reverse=True)[:12] if root.exists() else []
    for path in paths:
        try:
            with path.open("rb") as stream:
                stream.seek(max(0, path.stat().st_size - 2 * 1024 * 1024))
                lines = stream.read().splitlines()
            for line in reversed(lines):
                if b'"rate_limits"' not in line:
                    continue
                try:
                    event = json.loads(line)
                    payload = event.get("payload", {})
                    rates = payload.get("rate_limits")
                    if event.get("type") != "event_msg" or payload.get("type") != "token_count" or not isinstance(rates, dict):
                        continue
                    if rates.get("limit_id") not in (None, "codex"):
                        continue
                    timestamp = datetime.datetime.fromisoformat(event["timestamp"].replace("Z", "+00:00")).timestamp()
                    snapshot = codex_snapshot(rates, timestamp)
                    if snapshot["windows"] and (not newest or timestamp > newest["observedAt"]):
                        newest = snapshot
                    break
                except (ValueError, KeyError, TypeError):
                    continue
        except OSError:
            continue
    return newest or {"observedAt": None, "windows": [], "source": "Codex · données locales"}


def claude_snapshot(data, now):
    rates = data.get("rate_limits") or {}
    windows = []
    for name, minutes, label in (("five_hour", 300, "5 heures"), ("seven_day", 10080, "7 jours"), ("spend_limit", 0, "Budget")):
        window = quota(rates.get(name), minutes, "used_percentage", label=label)
        if window:
            windows.append(window)
    return {"observedAt": now, "windows": windows, "source": "Claude · barre de statut"}


def read_claude(cache):
    try:
        value = json.loads(cache.read_text())
        if isinstance(value, dict) and isinstance(value.get("windows"), list):
            return value
    except (OSError, ValueError):
        pass
    return {"observedAt": None, "windows": [], "source": "Claude · barre de statut"}


if __name__ == "__main__":
    home = pathlib.Path.home()
    app = pathlib.Path(__file__).resolve().parents[2]
    print(json.dumps({
        "codex": read_codex(home / ".codex" / "sessions"),
        "claude": read_claude(app / "data" / "agent-usage-claude.json"),
        "checkedAt": time.time(),
    }))
