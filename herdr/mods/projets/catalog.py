"""Local conversation catalog: metadata only, read-only, no credentials/network."""
import argparse
import datetime
import json
import os
import pathlib
import re
import sqlite3
import subprocess

UUID = re.compile(r"^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$")


def stamp(value):
    if isinstance(value, (int, float)):
        return value / 1000 if value > 10**12 else value
    try:
        return datetime.datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    except (ValueError, TypeError, AttributeError):
        return 0


def database(path):
    connection = sqlite3.connect("file:" + str(path) + "?mode=ro", uri=True, timeout=.2)
    connection.row_factory = sqlite3.Row
    return connection


def codex_catalog(home):
    entries = {}
    warnings = []
    try:
        with database(home / ".codex/state_5.sqlite") as db:
            rows = db.execute("SELECT id,title,cwd,updated_at,archived FROM threads WHERE source IN ('cli','vscode') AND (thread_source IS NULL OR thread_source='user') ORDER BY updated_at DESC LIMIT 500")
            for row in rows:
                entries[row["id"]] = dict(provider="codex", id=row["id"], title=row["title"], cwd=row["cwd"],
                    updatedAt=stamp(row["updated_at"]), nativeArchived=bool(row["archived"]))
    except (OSError, sqlite3.Error):
        warnings.append("Index de sessions Codex indisponible")
    try:
        with database(home / ".codex/sqlite/codex.db") as db:
            rows = db.execute("SELECT thread_id,display_title,cwd,source_updated_at FROM local_thread_catalog WHERE host_id='local' AND source_kind IN ('cli','vscode') AND missing_candidate=0 ORDER BY source_updated_at DESC LIMIT 500")
            for row in rows:
                entry = entries.setdefault(row["thread_id"], dict(provider="codex", id=row["thread_id"], nativeArchived=False))
                entry.update(title=row["display_title"] or entry.get("title"), cwd=row["cwd"] or entry.get("cwd"),
                    updatedAt=max(stamp(row["source_updated_at"]), entry.get("updatedAt", 0)))
    except (OSError, sqlite3.Error):
        if not entries:
            warnings.append("Catalogue de titres Codex indisponible")
    return list(entries.values()), warnings


def jsonl_metadata(path):
    # First prompt/cwd + latest native title, without loading a whole transcript.
    size = path.stat().st_size
    with path.open("rb") as stream:
        head = stream.read(131072)
        if size > len(head):
            stream.seek(max(len(head), size - 262144))
            tail = stream.read()
        else:
            tail = b""
    result = {"id": path.stem, "updatedAt": path.stat().st_mtime}
    for raw in (head + b"\n" + tail).splitlines():
        try:
            item = json.loads(raw)
        except (ValueError, UnicodeDecodeError):
            continue
        # Claude background jobs can copy the entire parent transcript with
        # isSidechain=false. Their explicit sessionKind identifies the fork.
        if item.get("sessionKind") == "bg":
            result["background"] = True
        if item.get("isSidechain"):
            continue
        if item.get("cwd"):
            result["cwd"] = item["cwd"]
        kind = item.get("type")
        if kind == "custom-title" and item.get("customTitle"):
            result["custom"] = item["customTitle"]
        if kind == "ai-title" and item.get("aiTitle"):
            result["title"] = item["aiTitle"]
        if kind == "summary" and item.get("summary"):
            result["summary"] = item["summary"]
        if kind == "user" and "first" not in result:
            content = (item.get("message") or {}).get("content")
            if isinstance(content, list):
                content = " ".join(block.get("text", "") for block in content if isinstance(block, dict) and block.get("type") == "text")
            if isinstance(content, str) and content.strip() and not content.startswith("<"):
                result["first"] = content.strip().splitlines()[0][:160]
    result["title"] = result.get("custom") or result.get("title") or result.get("summary") or result.get("first") or "Conversation Claude"
    return {k: v for k, v in result.items() if k not in ("custom", "first", "summary")}


def claude_catalog(home):
    entries = {}
    live = []
    background_ids = set()
    sessions = []
    # Read provenance before process liveness: even an exited job must never
    # reappear as an independent conversation from its copied transcript.
    for path in (home / ".claude/sessions").glob("*.json"):
        try:
            session = json.loads(path.read_text())
            identity = session.get("sessionId")
            if not isinstance(identity, str) or not UUID.fullmatch(identity):
                continue
            if session.get("spare") or session.get("kind") not in (None, "interactive"):
                background_ids.add(identity)
                continue
            sessions.append(session)
        except (OSError, ValueError, TypeError):
            continue
    root = home / ".claude/projects"
    paths = sorted(root.glob("*/*.jsonl"), key=lambda p: p.stat().st_mtime, reverse=True)[:150]
    for path in paths:
        if not UUID.fullmatch(path.stem) or path.stem in background_ids:
            continue
        try:
            entry = jsonl_metadata(path)
            if entry.pop("background", False):
                continue
            entry.update(provider="claude", nativeArchived=False)
            entries[entry["id"]] = entry
        except OSError:
            pass
    for session in sessions:
        try:
            identity, pid = session["sessionId"], session.get("pid")
            if identity in background_ids or not isinstance(pid, int):
                continue
            os.kill(pid, 0)
            live.append((identity, pid))
            entries.setdefault(identity, dict(provider="claude", id=identity,
                title=session.get("name") or "Nouvelle conversation Claude", cwd=session.get("cwd"),
                updatedAt=stamp(session.get("updatedAt")), nativeArchived=False))
        except (OSError, ValueError, TypeError):
            continue
    return list(entries.values()), live


def process_parents():
    try:
        result = subprocess.run(["/bin/ps", "-ax", "-o", "pid=,ppid="], capture_output=True, text=True, timeout=2)
        return {int(pid): int(parent) for pid, parent in (line.split() for line in result.stdout.splitlines())}
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return {}


def codex_holders(home):
    locks = [p for p in (home / ".codex/thread-writer-locks").glob("*.lock") if UUID.fullmatch(p.stem)]
    if not locks:
        return []
    try:
        result = subprocess.run(["/usr/sbin/lsof", "-Fpn", *map(str, locks)], capture_output=True, text=True, timeout=3)
        pid = None
        holders = []
        for line in result.stdout.splitlines():
            if line.startswith("p"):
                pid = int(line[1:])
            elif line.startswith("n") and pid:
                identity = pathlib.Path(line[1:]).stem
                if UUID.fullmatch(identity):
                    holders.append((identity, pid))
        return holders
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return []


def bind_terminal(pid, roots, parents):
    seen = set()
    while pid and pid not in seen:
        if pid in roots:
            return roots[pid]
        seen.add(pid)
        pid = parents.get(pid)
    return None


def collect(home, terminals):
    codex, warnings = codex_catalog(home)
    claude, claude_live = claude_catalog(home)
    roots = {pid: terminal["address"] for terminal in terminals for pid in (terminal.get("pid"), terminal.get("foregroundPid")) if isinstance(pid, int) and pid > 0}
    parents = process_parents()
    bindings = {}
    for provider, live in (("codex", codex_holders(home)), ("claude", claude_live)):
        for identity, pid in live:
            terminal = bind_terminal(pid, roots, parents)
            key = provider + ":" + identity
            # Prefer a matching Herdr terminal if another client holds the same session too.
            if terminal or key not in bindings:
                bindings[key] = terminal
    result = []
    for entry in codex + claude:
        identity = entry.get("id", "")
        if not UUID.fullmatch(identity):
            continue
        entry["key"] = entry["provider"] + ":" + identity
        entry["title"] = " ".join(str(entry.get("title") or "Conversation").split())[:220]
        entry["cwd"] = entry.get("cwd") or str(home)
        entry["terminal"] = bindings.get(entry["key"])
        entry["runningElsewhere"] = entry["key"] in bindings and not entry["terminal"]
        entry["resumable"] = pathlib.Path(entry["cwd"]).is_dir()
        result.append(entry)
    return {"conversations": sorted(result, key=lambda entry: entry.get("updatedAt", 0), reverse=True), "warnings": warnings}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--terminals", default="[]")
    args = parser.parse_args()
    print(json.dumps(collect(pathlib.Path.home(), json.loads(args.terminals))))
