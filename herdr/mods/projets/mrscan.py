"""Find GitLab MR / GitHub PR URLs that agents created or pushed, in the
transcripts of the conversations attached to projects. Read-only.

Only URLs printed by a command that creates or pushes count (git push,
glab mr create, gh pr create, glab/gh api on merge_requests/pulls, an MCP
"create merge/pull request" tool): a URL merely mentioned or read in a file
does not. Results are cached by file size.

argv[1] or stdin:  [{"project": "<id>", "key": "claude:<uuid>" | "codex:<uuid>"}, ...]
stdout:            {"found": [{"project", "key", "url", "since"}]}   since = conversation start (ms)
"""
import json
import pathlib
import re
import sys

HOME = pathlib.Path.home()
CACHE = pathlib.Path(__file__).resolve().parents[2] / "projects" / ".mrscan-cache.json"
VERSION = 2
URL = re.compile(r"https://(?:[a-z0-9.-]+/[A-Za-z0-9_.\-/]+?/-/merge_requests/\d+|github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/pull/\d+)")
CREATES = re.compile(
    r"\bgit\s+push\b|\bglab\s+mr\s+(?:create|new)\b|\bgh\s+pr\s+create\b"
    r"|\b(?:glab|gh)\s+api\b.*\b(?:merge_requests|pulls)\b"
    r"|create_?merge_?request|create_?pull_?request|mergerequests?_create|pull_?requests?_create",
    re.I | re.S)
UUID = re.compile(r"^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$", re.I)


def transcript(key, codex_index):
    provider, _, ident = key.partition(":")
    if not UUID.match(ident):
        return None
    if provider == "claude":
        found = list((HOME / ".claude/projects").glob(f"*/{ident}.jsonl"))
        return found[0] if found else None
    if provider == "codex":
        return codex_index.get(ident.lower())
    return None


def codex_files():
    index = {}
    root = HOME / ".codex/sessions"
    if root.is_dir():
        for path in root.glob("*/*/*/rollout-*.jsonl"):
            ident = path.stem[-36:].lower()
            if UUID.match(ident):
                index[ident] = path
    return index


def started(path):
    st = path.stat()
    return int(getattr(st, "st_birthtime", st.st_mtime) * 1000)


def text_of(value):
    """Flatten tool inputs / outputs (strings, lists of blocks, dicts) to text."""
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return "\n".join(text_of(v) for v in value)
    if isinstance(value, dict):
        if "text" in value and isinstance(value["text"], str):
            return value["text"]
        return json.dumps(value, ensure_ascii=False)
    return str(value)


def created_urls(path):
    """URLs in the output of calls whose command / tool creates or pushes."""
    creating = {}   # call id -> bool
    urls = set()
    with open(path, encoding="utf-8", errors="replace") as stream:
        for line in stream:
            if "tool" not in line and "function_call" not in line:
                continue
            try:
                record = json.loads(line)
            except ValueError:
                continue
            # Claude Code: assistant tool_use, then user tool_result.
            content = (record.get("message") or {}).get("content")
            if isinstance(content, list):
                for block in content:
                    if not isinstance(block, dict):
                        continue
                    if block.get("type") == "tool_use":
                        creating[block.get("id")] = bool(CREATES.search(block.get("name", "") + "\n" + text_of(block.get("input"))))
                    elif block.get("type") == "tool_result" and creating.get(block.get("tool_use_id")):
                        output = text_of(block.get("content")) + "\n" + text_of(record.get("toolUseResult"))
                        urls.update(URL.findall(output))
            # Codex: function_call / custom_tool_call, then their *_output.
            payload = record.get("payload") or {}
            kind = payload.get("type")
            if kind in ("function_call", "custom_tool_call", "local_shell_call"):
                spec = payload.get("name", "") + "\n" + text_of(payload.get("arguments")) + text_of(payload.get("input")) + text_of(payload.get("action"))
                creating[payload.get("call_id")] = bool(CREATES.search(spec))
            elif kind in ("function_call_output", "custom_tool_call_output") and creating.get(payload.get("call_id")):
                urls.update(URL.findall(text_of(payload.get("output"))))
    return sorted(u.rstrip(".") for u in urls)


def main():
    wanted = json.loads(sys.argv[1]) if len(sys.argv) > 1 else json.load(sys.stdin)
    try:
        cache = json.loads(CACHE.read_text())
        if cache.get("version") != VERSION:
            cache = {}
    except (OSError, ValueError):
        cache = {}
    files = cache.get("files", {})
    codex_index = codex_files() if any(w["key"].startswith("codex:") for w in wanted) else {}
    found, fresh = [], {}
    for item in wanted:
        path = transcript(item["key"], codex_index)
        if not path:
            continue
        size = path.stat().st_size
        entry = files.get(str(path))
        if not entry or entry.get("size") != size:
            entry = {"size": size, "since": started(path), "urls": created_urls(path)}
        fresh[str(path)] = entry
        for url in entry["urls"]:
            found.append({"project": item["project"], "key": item["key"], "url": url, "since": entry["since"]})
    try:
        CACHE.write_text(json.dumps({"version": VERSION, "files": fresh}))
    except OSError:
        pass
    print(json.dumps({"found": found}))


if __name__ == "__main__":
    main()
