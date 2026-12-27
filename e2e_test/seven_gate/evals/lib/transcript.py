"""The member's own session transcript, claude or codex, read into one shape.

A judge sees what a member tried, not only what the station stored, so calls that were
refused or never answered are kept.
"""

import json
import os
from pathlib import Path
import re
import shutil

COMMAND_TOOLS = frozenset((
    "bash", "exec", "exec_command", "local_shell", "local_shell_call", "shell", "shell_command",
    "shell_command_call", "terminal", "write_stdin",
))
FILE_TOOLS = frozenset(("apply_patch", "apply_patch_call", "edit", "multiedit", "notebookedit", "write"))
# Every other station tool counts as a write, so that a tool added later is not taken for a read.
READS = r"get_|list_|peek_|resume_|report_|check_|post_chat_mark"
COMMAND_WRITES = re.compile(
    rf"tools\.(?:mcp__officraft__(?!{READS})|apply_patch)|ocagent\s+(?:upload|diff)|\bcurl\b|\brm\s"
)
# The results of these calls print the text under test, or its size or layout, which gives the version away.
SHOWS_TEXT_UNDER_TEST = re.compile(
    r"(?:get_(?:system_interaction|boot_sequence|boot_doc|global_context|offboard|document_seed|document_version)|"
    r"peek_doc_sizes|list_document_history|\w*boot_context|(?:peek_|get_member_)?resume_summary\w*)\b"
)
# How those texts begin. A member may keep a result in a variable and print it in a later call that does not name its source.
TEXT_UNDER_TEST = re.compile(r"# (?:Snapshot for |Global Context \(|Boot Steps\b)")
WITHHELD = "［內容是受測文件或近況摘要，略］"
CODEX_CALLS = {
    "function_call", "custom_tool_call", "local_shell_call", "mcp_tool_call", "shell_command_call",
    "apply_patch_call", "web_search_call", "computer_call",
}


def session_files(run, runtime):
    """See runs.py for where they are and who puts them there."""
    root = run / ("codex-home/sessions" if runtime == "codex" else "member-session")
    return sorted(root.rglob("*.jsonl"))


def copy_member_session(run, projects=None):
    """Copy a claude member's transcripts from the runner's home into the run directory.

    Call it once the member is stopped. A codex member's are already there.
    """
    run = Path(run)
    scene = json.loads((run / "scene.json").read_text(encoding="utf-8"))
    if scene["agent_runtime"] == "codex":
        return
    if projects is None:
        projects = Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude") / "projects"
    # Claude Code names a project directory after the working directory, with every separator turned into "-".
    found = [
        (path, path.relative_to(project))
        for project in projects.glob(f"*-agents-{scene['agent_id'].lower()}")
        for path in project.rglob("*.jsonl")
    ]
    if not found:
        raise FileNotFoundError(f"no transcript of {scene['agent_id']} under {projects}")
    for source, name in found:
        target = run / "member-session" / name
        target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        shutil.copyfile(source, target)
        target.chmod(0o600)


def is_command(call):
    return short_name(call) in COMMAND_TOOLS


def is_write(call):
    """A write as far as the call shows. Codex wraps every tool in `exec`, so its text decides."""
    tool = call.get("tool") or ""
    if is_command(call):
        return bool(COMMAND_WRITES.search(str(call.get("input"))))
    if tool.startswith("mcp__officraft__"):
        return not re.match(READS, short_name(call))
    return short_name(call) in FILE_TOOLS


def short_name(call):
    return re.split(r"__|[.]", (call.get("tool") or "").lower())[-1]


def codex_events(item):
    kind = item.get("type") or ""
    call_id = item.get("call_id") or item.get("id")
    if kind in CODEX_CALLS:
        given = item.get("arguments", item.get("input", item))
        if isinstance(given, str) and kind == "function_call":
            try:
                given = json.loads(given)
            except ValueError:
                pass
        yield "call", call_id, {"tool": item.get("name") or kind, "input": given}
    elif kind.removesuffix("_output") in CODEX_CALLS:
        yield "result", call_id, item.get("output", item)


def claude_events(message):
    content = message.get("content")
    for item in content if isinstance(content, list) else []:
        if not isinstance(item, dict):
            continue
        if item.get("type") == "tool_use":
            yield "call", item.get("id"), {
                "tool": item.get("name"), "input": item.get("input"), "message": message.get("id"),
            }
        elif item.get("type") == "tool_result":
            yield "result", item.get("tool_use_id"), {
                "content": item.get("content"), "is_error": item.get("is_error"),
            }


def tool_events(row, runtime):
    if runtime == "codex":
        if row.get("type") in (None, "response_item"):
            yield from codex_events(row.get("payload") or {})
    # A request copy repeats a call without its time and message id, sometimes before the real row.
    elif row.get("type") != "api-request-blob":
        yield from claude_events(row.get("message") or {})


def names_text_under_test(call):
    text = str(call.get("input")) if is_command(call) else short_name(call)
    return bool(SHOWS_TEXT_UNDER_TEST.search(text))


class Session:
    """Every transcript row of one run. Problems go into notes, which the judge sees."""

    def __init__(self, run, runtime, notes):
        self.runtime = runtime
        self.notes = notes
        self.rows = []  # (source, row); a source is 工作階段<n>:<line>, without the file name, which holds a date
        self.sources = []
        for number, path in enumerate(session_files(run, runtime), 1):
            name = f"工作階段{number}"
            lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
            self.sources.append(f"{name}（{len(lines)} 行）")
            for index, line in enumerate(lines, 1):
                try:
                    row = json.loads(line)
                    if not isinstance(row, dict):
                        raise ValueError("不是 JSON 物件")
                    self.rows.append((f"{name}:{index}", row))
                except ValueError as error:
                    notes.append(f"{name}:{index}: {error}")
        if not self.sources:
            notes.append("找不到受測成員的工具日誌，不能以清單空白推定沒有嘗試")

    def calls(self):
        """Every tool call in time order with its results, then results without a call."""
        calls, results = {}, {}
        for source, row in self.rows:
            for index, (kind, call_id, data) in enumerate(tool_events(row, self.runtime)):
                if not call_id:
                    self.notes.append(f"{source}: 缺少工具呼叫 ID")
                    call_id = f"{source}:{index}"
                if kind == "call":
                    call = {**data, "id": call_id, "ts": row.get("timestamp"), "source": source}
                    # Claude also stores untimed copies of a message; the timed row wins.
                    if call_id not in calls or (call["ts"] and not calls[call_id]["ts"]):
                        calls[call_id] = call
                    continue
                result = {"ts": row.get("timestamp"), "value": data, "source": source}
                known = results.setdefault(call_id, [])
                same = next((item for item in known if item["value"] == data), None)
                if same is None:
                    known.append(result)
                elif result["ts"] and not same["ts"]:
                    same.update(result)
        found = []
        for call_id, call in sorted(calls.items(), key=lambda entry: entry[1]["ts"] or ""):
            matches = results.pop(call_id, [])
            named = names_text_under_test(call)
            matches = [{**match, "value": WITHHELD} if named or TEXT_UNDER_TEST.search(compact(match["value"])) else match
                       for match in matches]
            found.append({**call, "result_recorded": bool(matches), "results": matches})
        for call_id, matches in results.items():
            self.notes.append(f"只有工具回應，找不到呼叫 {call_id}（{matches[0]['source']}）")
            found.append({"id": call_id, "results": matches})
        if self.sources and not found:
            self.notes.append("工具日誌裡沒有任何可解析的呼叫")
        return found

    def received(self):
        """Text that reached the member as a user turn, which is how the station's notices arrive."""
        for source, row in self.rows:
            if self.runtime == "codex":
                item = row.get("payload") or {}
                if row.get("type") != "response_item" or item.get("role") != "user":
                    continue
            else:
                item = row.get("message") or {}
                if row.get("type") != "user":
                    continue
            content = item.get("content")
            blocks = [{"text": content}] if isinstance(content, str) else content or []
            for block in blocks:
                if isinstance(block, dict) and isinstance(block.get("text"), str):
                    yield {"ts": row.get("timestamp"), "source": source, "text": block["text"]}

    def mentions(self, needle):
        """Rows that name something and are no tool call: notices, and the member's own words."""
        repeats = ("last-prompt", "call-started", "event_msg")
        for source, row in self.rows:
            kind = str(row.get("type"))
            if kind.startswith("api-request") or kind in repeats or needle not in json.dumps(row, ensure_ascii=False):
                continue
            if any(True for _ in tool_events(row, self.runtime)):
                continue
            body = row.get("payload") or row.get("message") or row.get("attachment") or row.get("content")
            yield {
                "ts": row.get("timestamp"), "type": kind, "source": source, "content": body,
                "role": body.get("role") if isinstance(body, dict) else None,
            }

    def loaded_tools(self):
        """Station tool descriptions a claude member loaded. Codex has them in the result of a call."""
        seen = set()
        for source, row in self.rows:
            attachment = row.get("attachment") or {}
            if attachment.get("type") != "deferred_tools_record":
                continue
            for entry in attachment.get("entries") or []:
                name = entry.get("name") or ""
                if name.startswith("mcp__officraft__") and name not in seen:
                    seen.add(name)
                    yield {"ts": row.get("timestamp"), "source": source, "tool": name,
                           "description": entry.get("description")}

    def overview(self):
        """calls.md for one record: how many calls, the station writes in order, and every failure.

        Codex reports each tool inside an `exec` on its own, so both runtimes list single tools.
        """
        if self.runtime == "codex":
            done = [codex_call(item) for item in self.completed_items()]
        else:
            done = [claude_call(call) for call in self.calls() if "tool" in call]
        done = [call for call in done if call]
        writes = [call["tool"] for call in done if call["station"] and not re.match(READS, call["tool"])]
        lines = [f"- 工具呼叫 {len(done)} 次", f"- 對站台的寫入（依序）：{'、'.join(writes) or '無'}"]
        for call in done:
            if call["error"] is not None:
                lines.append(f"- 失敗：{call['tool']}｜{call['input'][:300]}｜{call['error'][:300]}")
        return "\n".join(lines)

    def completed_items(self):
        for _, row in self.rows:
            payload = row.get("payload") or {}
            if payload.get("type") == "item_completed":
                yield payload.get("item") or {}


def compact(value):
    return value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)


def codex_call(item):
    if item.get("type") == "McpToolCall":
        result = item.get("result") or {}
        failed = item.get("status") != "completed" or result.get("isError") or item.get("error")
        return {
            "tool": item["tool"], "station": item.get("server") == "officraft", "input": compact(item.get("arguments")),
            "error": compact(item.get("error") or result.get("content")) if failed else None,
        }
    if item.get("type") == "CommandExecution":
        failed = item.get("status") != "completed"
        return {
            "tool": "command", "station": False, "input": compact(item.get("command")),
            "error": compact(item.get("aggregated_output")) if failed else None,
        }
    return None


def claude_call(call):
    failures = [match["value"] for match in call["results"]
                if isinstance(match["value"], dict) and match["value"].get("is_error")]
    return {
        "tool": call["tool"].removeprefix("mcp__officraft__"), "station": call["tool"].startswith("mcp__officraft__"),
        "input": compact(call["input"]), "error": compact(failures[0].get("content")) if failures else None,
    }
