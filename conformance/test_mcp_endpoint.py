"""An AI tool at `/mcp` from its first call to its disconnect.

The routes only make sense in this order (each step needs what the one before
returned), so they are pinned as one flow instead of one happy row each.
"""

from __future__ import annotations

import base64
import hashlib
import uuid
from urllib.parse import parse_qs, urlencode, urlparse

import httpx

from conftest import AgentIdentity

CALLBACK = "https://tool.example/callback"
VERIFIER = "conformance-verifier-that-is-long-enough-0123456789"


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_connect_send_and_disconnect(
    client: httpx.Client, owner_token: str, agent_a: AgentIdentity
) -> None:
    owner = _auth(owner_token)
    member, text = agent_a.member_id, f"hello {uuid.uuid4().hex[:8]}"
    address = "/mcp"
    call = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {
            "name": "send_message",
            "arguments": {"member": member, "message": text, "wait": False},
        },
    }

    # The refusal leads the tool to the sign-in documents.
    r = client.post(address, json=call)
    assert r.status_code == 401, r.text
    named = r.headers["WWW-Authenticate"].split('resource_metadata="')[1].rstrip('"')
    assert urlparse(named).path == f"/.well-known/oauth-protected-resource{address}"
    r = client.get(urlparse(named).path)
    assert r.status_code == 200, r.text
    resource, issuer = r.json()["resource"], r.json()["authorization_servers"][0]
    assert urlparse(resource).path == address
    issuer_path = urlparse(issuer).path
    r = client.get(f"/.well-known/oauth-authorization-server{issuer_path}")
    assert r.status_code == 200 and r.json()["issuer"] == issuer, r.text
    register = urlparse(r.json()["registration_endpoint"]).path
    token_path = urlparse(r.json()["token_endpoint"]).path

    r = client.post(
        register, json={"client_name": "Conf tool", "redirect_uris": [CALLBACK]}
    )
    assert r.status_code == 201, r.text
    client_id = r.json()["client_id"]

    challenge = hashlib.sha256(VERIFIER.encode()).digest()
    consent = {
        "query": "?"
        + urlencode(
            {
                "response_type": "code",
                "client_id": client_id,
                "redirect_uri": CALLBACK,
                "code_challenge": base64.urlsafe_b64encode(challenge)
                .rstrip(b"=")
                .decode(),
                "code_challenge_method": "S256",
                "state": "s",
                "resource": resource,
            }
        ),
    }
    r = client.post("/api/mcp-consents", json=consent, headers=owner)
    assert r.status_code == 200, r.text
    assert r.json()["client_name"] == "Conf tool"
    assert r.json()["redirect_host"] == "tool.example"
    assert r.json()["redirect_url"] == ""
    r = client.post(
        "/api/mcp-consents", json={**consent, "decision": "allow"}, headers=owner
    )
    assert r.status_code == 200, r.text
    back = parse_qs(urlparse(r.json()["redirect_url"]).query)
    assert back["state"] == ["s"]

    form = {
        "grant_type": "authorization_code",
        "code": back["code"][0],
        "client_id": client_id,
        "redirect_uri": CALLBACK,
        "code_verifier": VERIFIER,
    }
    r = client.post(token_path, data=form)
    assert r.status_code == 200, r.text
    tokens = r.json()
    r = client.post(token_path, data=form)
    assert r.status_code == 400 and r.json()["error"] == "invalid_grant", r.text
    r = client.post(
        token_path,
        data={
            "grant_type": "refresh_token",
            "client_id": client_id,
            "refresh_token": tokens["refresh_token"],
        },
    )
    assert r.status_code == 200, r.text
    access = _auth(r.json()["access_token"])

    r = client.post(address, json=call, headers=access)
    assert r.status_code == 200 and r.json()["result"]["isError"] is False, r.text
    r = client.get("/api/chat", params={"with": member}, headers=owner)
    assert r.status_code == 200, r.text
    got = [m for m in r.json()["messages"] if m["body"] == text]
    assert len(got) == 1 and got[0]["from"] == "owner", got
    assert got[0]["meta"] == {"via_mcp": "Conf tool"}, got

    # No other route writes the mark.
    r = client.post(
        "/api/chat",
        json={"to": member, "body": f"{text} typed", "meta": {"via_mcp": "Conf tool"}},
        headers=owner,
    )
    assert r.status_code == 200, r.text
    r = client.get("/api/chat", params={"ids": r.json()["id"]}, headers=owner)
    assert r.json()["messages"][0]["meta"] == {}, r.text

    # A file the member sent opens without logging in, by the link show_file gives.
    data = b"conformance file"
    r = client.post(
        "/api/chat",
        json={
            "to": "owner",
            "attachments": [
                {"data_b64": base64.b64encode(data).decode(), "filename": "conf.html"}
            ],
        },
        headers=_auth(agent_a.token),
    )
    assert r.status_code == 200, r.text
    show = {
        **call,
        "params": {
            "name": "show_file",
            "arguments": {"member": member, "file": r.json()["attachments"][0]["id"]},
        },
    }
    r = client.post(address, json=show, headers=access)
    assert r.status_code == 200 and r.json()["result"]["isError"] is False, r.text
    said = r.json()["result"]["content"][0]["text"]
    link = next(urlparse(w).path for w in said.split() if "/mcp/file/" in w)
    r = client.get(link)
    assert r.status_code == 200 and r.content == data, r.text
    assert r.headers["Content-Disposition"].startswith("attachment;"), r.headers
    assert r.headers["Cache-Control"] == "private, no-store", r.headers
    r = client.get(link, headers={"Range": "bytes=0-3"})
    assert r.status_code == 206 and r.content == data[:4], r.text

    # The tool's token is no OffiCraft credential.
    assert client.get("/api/members", headers=access).status_code == 401

    r = client.get("/api/mcp-connections", headers=owner)
    assert r.status_code == 200, r.text
    listed = [c for c in r.json() if c["client_name"] == "Conf tool"]
    assert len(listed) == 1, r.text
    connection = listed[0]
    assert (connection["can_read"], connection["can_write"]) == (True, True), connection
    assert connection["all_members"] is True, connection
    path = f"/api/mcp-connections/{connection['id']}"

    r = client.patch(path, json={"can_write": False}, headers=owner)
    assert r.status_code == 200 and r.json()["can_write"] is False, r.text
    r = client.post(address, json=call, headers=access)
    assert r.status_code == 200 and r.json()["result"]["isError"] is True, r.text

    r = client.delete(path, headers=owner)
    assert r.status_code == 200, r.text
    assert connection["id"] not in [c["id"] for c in r.json()], r.text
    assert client.post(address, json=call, headers=access).status_code == 401
    assert client.get(link).status_code == 404
