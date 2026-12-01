"""Find GitLab MR / GitHub PR URLs that agents created or pushed, in the
transcripts of the conversations attached to projects. Read-only.

Only URLs printed by a command that creates or pushes count (git push,
glab mr create, gh pr create, glab/gh api on merge_requests/pulls, an MCP
"create merge/pull request" tool): a URL merely mentioned or read in a file
does not. Results are cached by file size.

Also deliverables to keep in the project's links: claude.ai artifacts the
agent published (the url of a publish / create call's result), and local mockups the
agent pointed to in its own messages (an existing .html / .svg / .pdf / image
file, written during the conversation, outside any git repo: not source code).

argv[1] or stdin:  [{"project": "<id>", "key": "claude:<uuid>" | "codex:<uuid>"}, ...]
stdout:            {"found": [{"project", "key", "url", "since"}],      since = conversation start (ms)
                    "links": [{"project", "key", "url", "title"}]}
"""
import json
import pathlib
import re
import sys

HOME = pathlib.Path.home()
CACHE = pathlib.Path(__file__).resolve().parents[2] / "projects" / ".mrscan-cache.json"
VERSION = 7
URL = re.compile(r"https://(?:[a-z0-9.-]+/[A-Za-z0-9_.\-/]+?/-/merge_requests/\d+|github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/pull/\d+)")
CREATES = re.compile(
    r"\bgit\s+push\b|\bglab\s+mr\s+(?:create|new)\b|\bgh\s+pr\s+create\b"
    r"|\b(?:glab|gh)\s+api\b.*\b(?:merge_requests|pulls)\b"
    r"|create_?merge_?request|create_?pull_?request|mergerequests?_create|pull_?requests?_create",
    re.I | re.S)
ARTIFACT = re.compile(r"https://claude\.ai/(?:code/)?artifacts?/[A-Za-z0-9_-]+")
FILE = re.compile(r"(?<![\w/.:-])((?:~|/(?:Users|private|tmp|var))/[^\s`'\"<>()\[\]|*]+?\.(?:html?|svg|pdf|png|jpe?g|webp|gif))(?![\w])", re.I)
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


def in_git_repo(path):
    for parent in path.parents:
        if (parent / ".git").exists():
            return True
        if parent == HOME or str(parent) == "/":
            return False
    return False


PUBLISHES = re.compile(r"publish|create_from_type|create_artifact", re.I)


def published_artifact(name, args, output):
    """The artifact a publishing call made or updated: the "url" of its result.
    Reading calls (guide, list, describe, read) are ignored: their results name
    templates and other people's artifacts."""
    if name == "Artifact":   # Claude Code's own tool; mcp__…artifacts__publish_files otherwise
        if (args.get("action") or "publish") != "publish" or args.get("asset"):
            return None
    elif not (re.search(r"artifact", name, re.I) and PUBLISHES.search(name)):
        return None
    url = None
    for chunk in re.findall(r"\{.*\}", output, re.S):
        try:
            data = json.loads(chunk)
        except ValueError:
            continue
        if isinstance(data, dict) and isinstance(data.get("url"), str) and ARTIFACT.match(data["url"]):
            url = data["url"]
            break
    if not url:
        hits = ARTIFACT.findall(output)
        url = hits[0] if len(hits) == 1 else None
    if not url:
        return None
    title = args.get("title") or (pathlib.Path(args["file_path"]).stem if isinstance(args.get("file_path"), str) else "")
    return {"url": ARTIFACT.match(url).group(0), "title": title}


def deliverables(texts, artifacts, since):
    """Published artifacts and local mockup files, in the order they appeared."""
    links = []
    def add(url, title):
        old = next((l for l in links if l["url"] == url), None)
        if not old:
            links.append({"url": url, "title": title})
        elif title and old["title"] in ("", "Artifact"):
            old["title"] = title
    for a in artifacts:
        add(a["url"], a["title"] or "Artifact")
    for text in texts:
        for raw in FILE.findall(text):
            p = pathlib.Path(raw.rstrip(".,;:")).expanduser()
            try:
                # Made during the conversation, not a file it merely read.
                if p.is_file() and p.stat().st_mtime * 1000 >= since - 60000 and not in_git_repo(p):
                    add("file://" + str(p.resolve()), p.name)
            except OSError:
                pass
    return links


def created_urls(path):
    """URLs in the output of calls whose command / tool creates or pushes,
    and the deliverables (artifacts, mockup files) the agent pointed to."""
    creating = {}   # call id -> bool
    artifact_calls = {}   # call id -> (tool name, input)
    slug_titles = {}
    urls = set()
    said, artifacts = [], []
    with open(path, encoding="utf-8", errors="replace") as stream:
        for line in stream:
            if "tool" not in line and "function_call" not in line and "assistant" not in line:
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
                    if block.get("type") == "text" and (record.get("message") or {}).get("role") == "assistant":
                        said.append(block.get("text") or "")
                    elif block.get("type") == "tool_use":
                        creating[block.get("id")] = bool(CREATES.search(block.get("name", "") + "\n" + text_of(block.get("input"))))
                        if re.search(r"artifact", block.get("name", ""), re.I) and isinstance(block.get("input"), dict):
                            artifact_calls[block.get("id")] = (block.get("name", ""), block["input"])
                    elif block.get("type") == "tool_result" and block.get("tool_use_id") in artifact_calls:
                        name, args = artifact_calls[block.get("tool_use_id")]
                        output = text_of(block.get("content"))
                        # The title given at creation (create_from_type, Artifact
                        # publish) names the later publishes to the same slug.
                        # The result's slug is the artifact's (the input's may be its type's).
                        own = re.search(r'"slug"\s*:\s*"([0-9a-f-]{36})"(?:\s*,\s*"title"\s*:\s*"((?:[^"\\\\]|\\\\.)*)")?', output)
                        slug = own.group(1) if own else args.get("slug")
                        title = args.get("title") or (own.group(2) if own and own.group(2) else None)
                        if slug and title:
                            slug_titles.setdefault(slug, title)
                        found = published_artifact(name, args, output)
                        if found:
                            found["slug"] = slug
                            artifacts.append(found)
                    elif block.get("type") == "tool_result" and creating.get(block.get("tool_use_id")):
                        output = text_of(block.get("content")) + "\n" + text_of(record.get("toolUseResult"))
                        urls.update(URL.findall(output))
            # Codex: function_call / custom_tool_call, then their *_output.
            payload = record.get("payload") or {}
            kind = payload.get("type")
            if kind == "message" and payload.get("role") == "assistant":
                said.append(text_of(payload.get("content")))
            elif kind in ("function_call", "custom_tool_call", "local_shell_call"):
                spec = payload.get("name", "") + "\n" + text_of(payload.get("arguments")) + text_of(payload.get("input")) + text_of(payload.get("action"))
                creating[payload.get("call_id")] = bool(CREATES.search(spec))
            elif kind in ("function_call_output", "custom_tool_call_output") and creating.get(payload.get("call_id")):
                urls.update(URL.findall(text_of(payload.get("output"))))
    for a in artifacts:
        a["title"] = a["title"] or slug_titles.get(a.pop("slug", None) or "", "")
        a.pop("slug", None)
    return sorted(u.rstrip(".") for u in urls), deliverables(said, artifacts, started(path))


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
    found, fresh, links_out = [], {}, []
    for item in wanted:
        path = transcript(item["key"], codex_index)
        if not path:
            continue
        size = path.stat().st_size
        entry = files.get(str(path))
        if not entry or entry.get("size") != size:
            urls, links = created_urls(path)
            entry = {"size": size, "since": started(path), "urls": urls, "links": links}
        fresh[str(path)] = entry
        for url in entry["urls"]:
            found.append({"project": item["project"], "key": item["key"], "url": url, "since": entry["since"]})
        for link in entry.get("links", []):
            links_out.append({"project": item["project"], "key": item["key"], **link})
    try:
        CACHE.write_text(json.dumps({"version": VERSION, "files": fresh}))
    except OSError:
        pass
    print(json.dumps({"found": found, "links": links_out}))


if __name__ == "__main__":
    main()
