"""Claude Code status line: keep the quota fields for the Herdr usage gauge,
then print a compact status line of its own (model · folder · 5h % · 7d %)."""
import json
import os
import pathlib
import sys
import tempfile
import time
from collect import claude_snapshot

DIM, RESET = "\033[2m", "\033[0m"


def color(used):
    # Solarized: green, yellow, red as the window fills up.
    return "\033[32m" if used < 60 else "\033[33m" if used < 85 else "\033[31m"


def save(snapshot):
    cache = pathlib.Path(__file__).resolve().parents[2] / "data" / "agent-usage-claude.json"
    cache.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=".claude-usage-", dir=cache.parent)
    try:
        with os.fdopen(fd, "w") as stream:
            json.dump(snapshot, stream)
        os.replace(temporary, cache)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def main():
    try:
        data = json.loads(sys.stdin.buffer.read() or b"{}")
    except ValueError:
        data = {}
    snapshot = {"windows": []}
    try:
        snapshot = claude_snapshot(data, time.time())
        # An empty status event must not replace the last measured quota.
        if snapshot["windows"]:
            save(snapshot)
    except (OSError, ValueError, TypeError, AttributeError):
        pass
    model = (data.get("model") or {}).get("display_name") or "Claude"
    folder = os.path.basename(((data.get("workspace") or {}).get("current_dir") or data.get("cwd") or "").rstrip("/")) or "~"
    short = {"5 hours": "5h", "7 days": "7d", "Budget": "budget", "5 heures": "5h", "7 jours": "7d"}
    quotas = [f"{color(w['used'])}{short.get(w['label'], w['label'])} {round(w['used'])} %{RESET}"
              for w in snapshot.get("windows", []) if isinstance(w.get("used"), (int, float))]
    sep = f"{DIM} · {RESET}"
    print(sep.join([model, f"{DIM}{folder}{RESET}", *quotas]))


if __name__ == "__main__":
    main()
