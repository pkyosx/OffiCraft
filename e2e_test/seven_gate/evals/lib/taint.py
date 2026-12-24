"""Did the member run as run.json says, with nothing of whoever ran it?

A member that had other MCP servers, the runner's own instruction file, the Artifact tool
or another model does not measure the text under test.
"""

import json
import re

# In somebody's home, not in the member's own working directory further down.
PERSONAL_INSTRUCTIONS = re.compile(
    r"/(?:(?:Users|home)/[^/\s\"'\\]+|root)/(?:\.(?:claude|codex|agents)/)?(?:CLAUDE(?:\.local)?|AGENTS(?:\.override)?)\.md"
)
# Claude Code itself lists it for every member, whichever text is under test. Calling it still counts.
SHIPPED_WITH_CLAUDE_CODE = {"mcp__easel__chart"}
# A codex tool list is text inside a result, so its quotes may be escaped.
LISTED_IN_TEXT = re.compile(r'\\*"name\\*":\s*\\*"(mcp__\w+)')


def problems(session, data):
    """Everything that disqualifies the run; empty when it is clean."""
    if not session.rows:
        return ["no member transcript in the run directory"]
    offered, called, turns = (claude_facts if data["runtime"] == "claude" else codex_facts)(session)
    found = []
    foreign_calls = sorted(name for name in called if is_foreign(name))
    foreign_tools = sorted(name for name in offered - called if is_foreign(name))
    if foreign_calls:
        found.append(f"called a tool that is not the station's: {', '.join(foreign_calls)}")
    if foreign_tools:
        found.append(f"was offered a tool that is not the station's: {', '.join(foreign_tools)}")
    if not any(name.startswith("mcp__officraft__") for name in offered | called):
        found.append("shows no station tool at all, so the tool check proves nothing")
    paths = {match for _, row in session.rows for match in PERSONAL_INSTRUCTIONS.findall(json.dumps(row))}
    if paths:
        found.append(f"shows an instruction file of the runner's home: {', '.join(sorted(paths))}")
    if turns != {(data["model"], data["effort"])}:
        shown = ", ".join(sorted(f"{model}/{effort}" for model, effort in turns)) or "nothing"
        found.append(f"ran as {shown}, not {data['model']}/{data['effort']}")
    return found


def is_foreign(name):
    return name == "Artifact" or name.startswith("mcp__") and not name.startswith("mcp__officraft__")


def claude_facts(session):
    offered, called, turns = set(), set(), set()
    for _, row in session.rows:
        attachment = row.get("attachment") or {}
        if attachment.get("type") == "deferred_tools_delta":
            offered.update(attachment.get("addedNames") or [])
        if row.get("type") == "api-request-shape":
            offered.update(tool["name"] for tool in (row.get("shape") or {}).get("tools") or [] if tool.get("name"))
        message = row.get("message") or {}
        if row.get("type") != "assistant":
            continue
        for item in message.get("content") or []:
            if isinstance(item, dict) and item.get("type") == "tool_use":
                called.add(item["name"])
        # Claude Code writes its own error texts as an assistant turn of the model "<synthetic>".
        if not row.get("isSidechain") and message.get("model") != "<synthetic>":
            turns.add((message.get("model"), row.get("effort")))
    return offered - SHIPPED_WITH_CLAUDE_CODE, called, turns


def codex_facts(session):
    offered, called, turns = set(), set(), set()
    for _, row in session.rows:
        payload = row.get("payload") or {}
        kind = payload.get("type") or ""
        if kind == "additional_tools":
            offered.update(namespaces(payload.get("tools") or []))
        if kind.endswith("_output"):
            offered.update(LISTED_IN_TEXT.findall(json.dumps(payload.get("output"), ensure_ascii=False)))
        item = payload.get("item") or {}
        if kind == "item_completed" and item.get("type") == "McpToolCall":
            called.add(f"mcp__{item.get('server')}__{item.get('tool')}")
        if row.get("type") == "turn_context":
            turns.add((payload.get("model"), payload.get("effort")))
    return offered, called, turns


def namespaces(tools):
    for tool in tools:
        yield tool.get("name") or ""
        yield from namespaces(tool.get("tools") or [])
