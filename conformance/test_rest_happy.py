"""REST happy-path face — every manifest row, minimum-viable identity, spec shape.

Second conformance batch. The auth matrix (test_auth_matrix.py) pins WHO may
call each route; this file pins WHAT a permitted call returns: for every row of
``routes_manifest.json`` a concrete happy request is fired as the route's
lowest-friction passing identity (owner for admin/owner routes, a scratch agent
for the self-report rows, anonymous for public rows) and the response is
validated against the committed ``spec/openapi.json`` declaration:

  * the expected success status (200 for every JSON route today);
  * the response body against the spec's declared response schema
    (``schema_check.violations`` — $ref/required/type/anyOf subset);
  * per-row semantic ``check`` hooks for contract points the schema cannot
    express (echoes, token-null rules, catalog equality, binary round-trips).

Coverage has the same teeth as the matrix: ``test_happy_covers_manifest``
fails the run when a manifest row is neither in ``HAPPY`` nor in the explicit
``SKIPPED_HAPPY`` table (reason required), and
``test_openapi_covers_manifest`` pins the manifest row set to the frozen
``spec/openapi.json`` operations. Both of those compare the manifest to another
hand-written list; what carries them back to the server is that the route
table the mux is built from is generated from that same frozen spec
(``bin/gen-routes`` → ``server/ocserverd/routes_gen.go``) — so a served route
the manifest never learned about reddens here.

Rows that serve non-JSON bytes (binaries, install.sh, chat attachment blob) or
a non-OpenAPI protocol (MCP JSON-RPC) carry ``nonjson`` with a reason: status
is still asserted and a semantic ``check`` replaces schema validation.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import pathlib
import struct
import time
import urllib.parse
import uuid
from dataclasses import dataclass, field
from typing import Any, Callable

import httpx
import pytest

from conftest import AgentIdentity, hire_member, mint_member_token
from schema_check import violations

HERE = pathlib.Path(__file__).resolve().parent
SPEC = json.loads((HERE.parent / "spec" / "openapi.json").read_text(encoding="utf-8"))
MCP_CATALOG = json.loads(
    (HERE.parent / "spec" / "mcp-catalog.json").read_text(encoding="utf-8")
)

# A 1x1 transparent PNG — a REAL image payload so the attachment round-trip
# also exercises the is_image/gallery face.
_PNG_B64 = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8"
    "z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)
_PNG_BYTES = base64.b64decode(_PNG_B64)


def _auth(token: str | None) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"} if token else {}


# ── TOTP, computed here from the RFC rather than from the server's code ───────
# 🔴 THIS IS THE INTEROP PROOF, and it is why it is hand-rolled from stdlib
# instead of imported: this suite is a language-agnostic BLACK BOX (the run
# script greps for server imports and fails if it finds any). A code computed
# independently from RFC 6238 — HMAC-SHA1, 6 digits, 30s step, the triple every
# authenticator app implements — verifying against this server is the only
# evidence in the tree that a real phone will work. Reusing the server's own
# helper would prove the server agrees with itself.
_TOTP_STEP = 30
_TOTP_DIGITS = 6


def _totp_key(secret: str) -> bytes:
    """Decode a base32 TOTP secret the way an authenticator does (unpadded,
    case-insensitive). Raises on anything an app could not consume."""
    cleaned = secret.strip().replace(" ", "").replace("-", "").upper()
    pad = "=" * (-len(cleaned) % 8)
    key = base64.b32decode(cleaned + pad)
    assert key, f"empty TOTP key from {secret!r}"
    return key


def _totp_align_to_step_start(min_headroom: float = 12.0) -> None:
    """Wait out the tail of the current 30s step when little of it is left.

    🔴 WHY THE CEREMONY NEEDS THIS. The server accepts a code from the current
    step ±1 — exactly THREE steps at any instant — and it SPENDS each step it
    accepts (single-use codes). A ceremony with three code-consuming operations
    (activate, login, disable) therefore needs all three slots, and they only
    stay valid if the window does not slide mid-test. Starting 2s before a step
    boundary would move the window under us and invalidate the earliest slot.
    Waiting a few seconds is far cheaper (and far less flaky) than sleeping a
    whole step between operations.
    """
    remaining = _TOTP_STEP - (time.time() % _TOTP_STEP)
    if remaining < min_headroom:
        time.sleep(remaining + 0.5)


def _totp_code(secret: str, at: float | None = None, step_offset: int = 0) -> str:
    """RFC 6238 code. ``step_offset`` shifts by whole 30s steps — needed because
    the server SPENDS each step it accepts (replay defence), so the code that
    armed the factor cannot also open a session."""
    counter = int((at if at is not None else time.time()) // _TOTP_STEP) + step_offset
    digest = hmac.new(_totp_key(secret), struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    truncated = struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF
    return str(truncated % (10 ** _TOTP_DIGITS)).zfill(_TOTP_DIGITS)


@dataclass
class HCtx:
    """Everything a happy row needs to build its concrete request."""

    client: httpx.Client
    owner_token: str
    agent: AgentIdentity  # this file's OWN scratch agent (self-report rows)
    machine_id: str  # this file's OWN scratch machine (mutating machine rows)
    fresh_member: Callable[[], str]
    fresh_machine: Callable[[], str]
    fresh_role: Callable[[], str]
    _attachment: tuple[str, bytes] | None = field(default=None, repr=False)
    _put_theme_id: str | None = field(default=None, repr=False)
    _put_theme_set_id: str | None = field(default=None, repr=False)
    _avatar_to_delete_url: str | None = field(default=None, repr=False)
    _owner_avatar_to_delete_url: str | None = field(default=None, repr=False)
    _reorder_step_ids: list[str] = field(default_factory=list, repr=False)
    # Of the outside answer the last external card got.
    _external_answered_ts: float = field(default=0, repr=False)

    def token(self, identity: str) -> str | None:
        return {"owner": self.owner_token, "agent": self.agent.token, "none": None}[
            identity
        ]

    def attachment(self) -> tuple[str, bytes]:
        """Lazily seed ONE chat attachment (owner → happy agent); cached so the
        chat rows share a single fixture regardless of execution order."""
        if self._attachment is None:
            r = self.client.post(
                "/api/chat",
                json={
                    "to": self.agent.member_id,
                    "body": "conformance attachment seed",
                    "attachments": [
                        {
                            "data_b64": _PNG_B64,
                            "filename": "conf.png",
                            "mime": "image/png",
                        }
                    ],
                },
                headers=_auth(self.owner_token),
            )
            assert r.status_code == 200, f"attachment seed failed: {r.text}"
            atts = r.json()["attachments"]
            assert len(atts) == 1 and atts[0]["id"], f"bad attachment echo: {atts}"
            self._attachment = (atts[0]["id"], _PNG_BYTES)
        return self._attachment


@pytest.fixture(scope="session")
def hctx(
    client, owner_token, fresh_member, fresh_machine, fresh_role, developer_mode_on
) -> HCtx:
    member_id = hire_member(client, owner_token, "conf-happy-agent")
    token = mint_member_token(client, owner_token, member_id, ttl_days=1)
    return HCtx(
        client=client,
        owner_token=owner_token,
        agent=AgentIdentity(member_id=member_id, token=token, role_key=""),
        machine_id=fresh_machine(),
        fresh_member=fresh_member,
        fresh_machine=fresh_machine,
        fresh_role=fresh_role,
    )


# ── The happy table ──────────────────────────────────────────────────────────

PathLike = str | Callable[[HCtx], str]
CheckFn = Callable[[HCtx, httpx.Response], None]


@dataclass
class Happy:
    """One happy row. ``identity`` is the LOWEST-friction identity that passes
    the route's authz gate; ``status`` the spec success status; ``nonjson`` a
    reason string for rows whose body is not spec-schema JSON."""

    identity: str = "owner"  # "owner" | "agent" | "none"
    path: PathLike | None = None  # default: the manifest template (no params)
    body: Any = None
    status: int = 200
    nonjson: str = ""
    check: CheckFn | None = None


def _check_cost_reset_receipt(_ctx: HCtx, r: httpx.Response) -> None:
    """A fresh member has never reported telemetry and has banked nothing, so
    the receipt honestly says NOTHING WAS DESTROYED — both halves null rather
    than 0. That distinction is the wire contract (null = there was nothing to
    clear; 0 would read as "zero was cleared"), and it is what lets the cockpit
    fall back to the existing "both null -> dash" rule after a reset instead of
    rendering $0."""
    data = r.json()
    assert data["member_id"], data
    assert data["cleared_cost"] is None, data
    assert data["cleared_banked_cost"] is None, data


def _check_account_cost_reset_receipt(_ctx: HCtx, r: httpx.Response) -> None:
    """Nobody has ever reported under a scratch account tag, so the receipt
    honestly says NOTHING WAS DESTROYED — null rather than 0. Two contracts ride
    on that: null means "there was nothing to clear" while 0 would read as "zero
    was cleared" (the same null semantics as CostResetDTO), and an unknown tag is
    a SUCCESS rather than a 404, because an account is a free telemetry string
    with no roster row — "no such account" and "that account has nothing to
    clear" are the same state. Without the second, the owner's second press —
    the likely one, having just cleared it — would look like an error."""
    data = r.json()
    assert data["account"], data
    assert data.get("cleared_cost") is None, data


# ── T-91: the fifteen agent-lifecycle writes answer a receipt ────────────────
# Owner extended the reshape over them on 2026-09-06. Two things have to be
# pinned here and they are different claims: that the ANSWER is the receipt and
# nothing wider, and that the write still DID what it says. The first is key-set
# equality rather than a presence check, because an assertion that only names
# the keys it wants stays green when the whole roster row comes back around it —
# which is the exact regression this reshape exists to prevent. The second moved
# to a follow-up GET, which is what the cockpit itself does now.
_LIFECYCLE_KEYS = {"id"}
_ACTIVATE_KEYS = {"id", "activation_pending", "last_op_reason"}
_RELOCATE_KEYS = {"id", "relocation_pending", "relocation_deferred"}

# ── the READ faces, pinned the same way and for the mirror-image reason ──────
# The three flags above must stay off the unified MemberDTO read contract.
#
# 🔴 EQUALITY, NOT CONTAINMENT, and the choice is the whole value of the
# assertion: a check that only asserts the keys it wants stays green when a
# dead field grows back around it, which is exactly how the six survived a
# whole reshape. Equality reddens on a re-added field AND on a silently dropped
# one, and the failure prints which of the two by diffing the sets.
#
# The base member set is exact for staff. Worker-only fields are optional on the
# same MemberDTO, so outsource rows sit between the base and declared sets.
_MEMBER_READ_KEYS = {
    "actual_effort", "actual_machine", "actual_model", "actual_runtime",
    "avatar_url", "desired_machine_id", "desired_state", "effort",
    "forced_stop_at", "forced_stop_live", "id", "kind", "last_op",
    "last_op_at", "last_op_log", "last_op_ok", "last_op_reason", "machine", "model",
    "model_call_last_success_ts", "model_call_warnings", "name", "owner_id",
    "presence", "refocus_deadline", "refocus_op", "refocus_since", "role_key",
    "role_name", "roster_status", "runtime", "runtime_login_warnings",
    "schema_version", "terminal_attach_command", "unread_count",
}
_MEMBER_DECLARED_KEYS = _MEMBER_READ_KEYS | {
    "account", "banked_cost", "compaction_count", "context_pct", "cost",
    "created_ts", "creator_id", "delegated_by", "status", "task_created_ts",
    "task_id", "task_no", "task_status", "task_title", "task_type_key",
    "task_type_name",
}

_DEAD_ON_READ = {"activation_pending", "relocation_pending", "relocation_deferred"}


def _member_row_keys(row: dict) -> None:
    """One MemberDTO as every read face serves it — exact key set."""
    assert set(row) == _MEMBER_READ_KEYS, (
        "MemberDTO read-face key set changed: unexpected "
        f"{sorted(set(row) - _MEMBER_READ_KEYS)}, missing "
        f"{sorted(_MEMBER_READ_KEYS - set(row))}. "
        + ("activation_pending / relocation_pending / relocation_deferred are "
           "RESPONSE-ONLY signals and live on the receipts the activate and "
           "relocate answer, never on a roster row — nothing on a read path can "
           "set them here (T-91). "
           if set(row) & _DEAD_ON_READ else "")
        + "If the new key is a genuine roster field, update _MEMBER_READ_KEYS "
          "here and memberReadFaceKeys in "
          "server/ocserverd/read_face_key_sets_t91_test.go."
    )


def _check_member_read(ctx: HCtx, r: httpx.Response) -> None:
    d = r.json()
    assert d["id"] == ctx.agent.member_id, d
    _member_row_keys(d)


def _check_member_list(_ctx: HCtx, r: httpx.Response) -> None:
    rows = r.json()
    assert isinstance(rows, list) and rows, "expected a non-empty list"
    for row in rows:
        if row["kind"] == "outsource":
            assert _MEMBER_READ_KEYS <= set(row) <= _MEMBER_DECLARED_KEYS
        else:
            _member_row_keys(row)


def _receipt_then_member(keys: set[str], predicate=None, *, required: set[str] | None = None):
    """Pin the receipt's key set, then re-read the member it names.

    ``keys`` is the CLOSED set the response may draw from; ``required`` names the
    ones that must actually be present (the optional flags are omitted when they
    have nothing to report, so containment is the honest test for those and
    equality would fail on a healthy answer).
    """

    def check(ctx: HCtx, r: httpx.Response) -> None:
        d = r.json()
        assert set(d) <= keys, d
        assert set(d) >= (required or {"id"}), d
        assert d["id"], d
        if predicate is None:
            return
        g = ctx.client.get(
            f"/api/members/{d['id']}",
            headers={"Authorization": f"Bearer {ctx.owner_token}"},
        )
        assert g.status_code == 200, (g.status_code, g.text)
        assert predicate(ctx, g.json()), f"post-write read: {json.dumps(g.json())[:500]}"

    return check


def _check_dismiss_receipt(ctx: HCtx, r: httpx.Response) -> None:
    d = r.json()
    assert set(d) == _LIFECYCLE_KEYS, d
    assert d["id"], d
    g = ctx.client.get(
        f"/api/members/{d['id']}",
        headers={"Authorization": f"Bearer {ctx.owner_token}"},
    )
    assert g.status_code == 200, (g.status_code, g.text[:200])
    assert g.json()["roster_status"] == "removed", (
        "a dismissed member still reads as on the roster — the dismiss did not land: "
        f"{g.text[:200]}")


def _check_version(_ctx: HCtx, r: httpx.Response) -> None:
    data = r.json()
    assert data["version"] and data["catalog_hash"], data


def _check_login(_ctx: HCtx, r: httpx.Response) -> None:
    data = r.json()
    assert data["token"] and data["token_type"] == "bearer", data


def _check_signing_keys(_ctx: HCtx, r: httpx.Response) -> None:
    """The ring as the outside may see it: ids, creation times, exactly one
    signer — and NOTHING that could be key material.

    The leak check is deliberately structural rather than a list of field names
    to forbid: it walks every key object and asserts its key set is exactly the
    three documented fields, so a future field carrying a fingerprint, a hash
    prefix or the key itself reddens here without anyone having predicted its
    name. (Why it matters: on an install predating the ring the signing key IS
    SHA-256 over the owner password, so publishing any digest of it is an
    offline dictionary attack on that password.)"""
    data = r.json()
    keys = data["keys"]
    assert keys, data
    assert sum(1 for k in keys if k["is_signing"]) == 1, data
    for k in keys:
        assert set(k) == {"key_id", "created_ts", "is_signing"}, k
        assert isinstance(k["key_id"], str) and k["key_id"], k
        assert isinstance(k["created_ts"], (int, float)), k


def _check_signing_key_rotated(ctx: HCtx, r: httpx.Response) -> None:
    """A rotation puts a BRAND-NEW key in charge: after the call the ring holds
    at least two keys and the one signing is the newest by ``created_ts``.

    ⚠️ What this row does NOT prove is that the rotation dropped nothing — that
    needs a reading taken BEFORE the call, which a response-only check cannot
    take. It is pinned where a before/after IS available:
    TestT62_RotationTakesEffectWithoutRestart and
    TestT62_RetiredKeyVerifiesButNeverSigns
    (server/ocserverd/keyring_rotation_t62_test.go), which mint a token under the
    outgoing key and require it to keep passing the live gate afterwards. Saying
    so here rather than writing a check that cannot see it: a subset assertion
    against a ring re-read after the fact would pass no matter what the route
    did."""
    _check_signing_keys(ctx, r)
    keys = r.json()["keys"]
    assert len(keys) >= 2, keys
    signing = [k for k in keys if k["is_signing"]][0]
    assert signing["created_ts"] == max(k["created_ts"] for k in keys), keys
    assert signing["created_ts"] > 0, signing


def _happy_signing_key_remove_path(ctx: HCtx) -> str:
    """Aim the removal at a key that signed NOTHING anyone is holding.

    Rotate twice: the key created by the first rotation signs only between the
    two calls, and this harness mints no credential in that window. Removing THAT
    key is the route's full semantics with none of the poisoning — removing the
    ORIGINAL key would revoke the very token this request authenticates with,
    and every row after it.

    If the ring cannot produce such a key the row fails rather than silently
    aiming somewhere harmless: a removal probe that never removes anything is
    the failure mode this file exists to prevent."""
    hdr = _auth(ctx.owner_token)
    before = {
        k["key_id"]
        for k in ctx.client.get("/api/auth/signing-keys", headers=hdr).json()["keys"]
    }
    ctx.client.post("/api/auth/signing-keys/rotate", headers=hdr)
    mid = [
        k
        for k in ctx.client.get("/api/auth/signing-keys", headers=hdr).json()["keys"]
        if k["key_id"] not in before
    ]
    assert len(mid) == 1, mid
    ctx.client.post("/api/auth/signing-keys/rotate", headers=hdr)
    return f"/api/auth/signing-keys/{mid[0]['key_id']}/remove"


def _check_signing_key_removed(ctx: HCtx, r: httpx.Response) -> None:
    """The removed key is gone from the ring the call answers with, and the ring
    still has a signer (a removal that left the server unable to mint would be a
    far worse outcome than a refused one)."""
    _check_signing_keys(ctx, r)
    removed = r.request.url.path.split("/")[-2]
    assert removed not in {k["key_id"] for k in r.json()["keys"]}, (removed, r.json())


def _happy_mfa_enroll_path(ctx: HCtx) -> str:
    """Seed the ship-dark flag so enrol answers 200 rather than 403. Inert:
    offering the factor arms nothing, so no later login fixture needs a code."""
    ctx.client.post(
        "/api/auth/mfa/offer",
        json={"offered": True},
        headers=_auth(ctx.owner_token),
    )
    return "/api/auth/mfa/enroll"


def _check_mfa_state(_ctx: HCtx, r: httpx.Response) -> None:
    data = r.json()
    assert isinstance(data["offered"], bool), data
    assert isinstance(data["enrolled"], bool), data
    # A secret is disclosed exactly once, by enrol — never by the state read.
    assert data["secret"] is None and data["otpauth_uri"] is None, data


def _check_login_protection(_ctx: HCtx, r: httpx.Response) -> None:
    data = r.json()
    assert set(data) == {"mfa_enrolled", "passkey_count"}, data
    assert isinstance(data["mfa_enrolled"], bool), data
    assert isinstance(data["passkey_count"], int) and data["passkey_count"] >= 0, data


def _check_mfa_offer(_ctx: HCtx, r: httpx.Response) -> None:
    data = r.json()
    assert data["offered"] is True, data
    assert data["enrolled"] is False, "offering the feature must not arm anything"


def _check_mfa_enroll(_ctx: HCtx, r: httpx.Response) -> None:
    data = r.json()
    # enroll hands back a usable secret AND must NOT claim the factor is armed:
    # a UI that trusted `enrolled` here would tell the owner they are protected
    # while the next login still takes the password alone.
    assert data["enrolled"] is False, data
    assert data["secret"], data
    assert data["otpauth_uri"].startswith("otpauth://totp/"), data
    # The secret must be decodable base32 — an authenticator cannot use anything
    # else, and a malformed one fails only later, on the phone.
    _totp_key(data["secret"])


def _check_install_sh(_ctx: HCtx, r: httpx.Response) -> None:
    # lifecycle.md §5: templates the request base URL + token into text/plain.
    assert r.headers.get("content-type", "").startswith("text/plain"), r.headers
    assert "conf-happy-boot-token" in r.text, "token not templated into script"


def _check_install_machine_sh(ctx: HCtx, r: httpx.Response) -> None:
    assert r.headers.get("content-type", "").startswith("text/plain"), r.headers
    assert r.text.startswith("#!/bin/sh\n"), r.text[:80]
    other = ctx.client.get("/install-machine.sh", headers={"Host": "other.example"})
    assert "BASE='https://other.example' " in other.text, "address not templated into script"
    hostile = ctx.client.get("/install-machine.sh", headers={"Host": "x';id;'"})
    assert hostile.status_code == 422, f"a Host with shell syntax was served: {hostile.text[:200]}"


def _check_binary(_ctx: HCtx, r: httpx.Response) -> None:
    assert len(r.content) > 0, "binary route served an empty body"


def _check_mcp_tools_list(_ctx: HCtx, r: httpx.Response) -> None:
    # The happy-path client is owner-scoped and therefore sees the whole catalog.
    payload = r.json()
    assert payload.get("jsonrpc") == "2.0" and payload.get("id") == 1, payload
    assert "error" not in payload, payload
    tools = payload["result"]["tools"]
    served = {t["name"] for t in tools}
    committed = {t["name"] for t in MCP_CATALOG["tools"]}
    assert served == committed, (
        f"tools/list drifted from spec/mcp-catalog.json: "
        f"served-only={sorted(served - committed)} "
        f"catalog-only={sorted(committed - served)}"
    )
    for tool in tools:
        assert isinstance(tool.get("inputSchema"), dict), f"tool without inputSchema: {tool}"


def _check_upload_ref(ctx: HCtx, r: httpx.Response) -> None:
    # The upload answers the light ref; the stored bytes serve back verbatim.
    ref = r.json()
    assert ref["id"].startswith("att-"), ref
    assert ref["mime"] == "image/png" and ref["filename"] == "conf-upload.png", ref
    served = ctx.client.get(
        f"/api/chat/attachment/{ref['id']}",
        headers=_auth(ctx.token("agent")),
    )
    assert served.status_code == 200 and served.content == _PNG_BYTES


def _check_external_attachment(ctx: HCtx, r: httpx.Response) -> None:
    assert r.content == ctx.attachment()[1]
    assert r.headers["content-security-policy"] == "sandbox", r.headers
    assert r.headers["x-content-type-options"] == "nosniff", r.headers


def _check_external_background(ctx: HCtx, r: httpx.Response) -> None:
    assert r.content == _PNG_BYTES
    assert r.headers["content-type"] == "image/png", r.headers
    assert r.headers["content-security-policy"] == "sandbox", r.headers
    assert r.headers["x-content-type-options"] == "nosniff", r.headers
    assert r.headers["cache-control"] == "no-store", r.headers
    # Deleting the theme also unsets it as the display theme.
    gone = ctx.client.delete("/api/themes/conf-external-look", headers=_auth(ctx.owner_token))
    assert gone.status_code == 200, gone.text


def _check_attachment_roundtrip(ctx: HCtx, r: httpx.Response) -> None:
    _att_id, payload = ctx.attachment()
    assert r.content == payload, "attachment bytes did not round-trip"


def _seeded_avatar_delete_path(ctx: HCtx) -> str:
    """Give the DELETE happy row its own precondition.

    Parametrized route order is not a contract, so the adjacent PUT row cannot
    be the setup: without this seed a broken no-op DELETE still answers the
    same empty avatar_url and the conformance row stays green.
    """
    path = f"/api/members/{ctx.agent.member_id}/avatar"
    seeded = ctx.client.put(
        path + "?filename=conf-delete.png&mime=image/png",
        content=_PNG_BYTES,
        headers=_auth(ctx.owner_token),
    )
    assert seeded.status_code == 200, f"avatar delete seed failed: {seeded.text}"
    url = seeded.json()["avatar_url"]
    assert url.startswith("/api/chat/attachment/ava-"), seeded.json()
    ctx._avatar_to_delete_url = url
    return path


def _check_avatar_delete(ctx: HCtx, r: httpx.Response) -> None:
    data = r.json()
    assert data["member_id"] == ctx.agent.member_id and data["avatar_url"] == "", data
    assert ctx._avatar_to_delete_url is not None, "DELETE row ran without its seed"
    old = ctx.client.get(
        ctx._avatar_to_delete_url,
        headers=_auth(ctx.owner_token),
    )
    assert old.status_code == 404, (
        f"DELETE left its previously referenced blob reachable: "
        f"{old.status_code} {old.text[:200]}"
    )
    ctx._avatar_to_delete_url = None


def _check_owner_avatar_put(ctx: HCtx, r: httpx.Response) -> None:
    _expect(
        r,
        lambda d: d["avatar_url"].startswith("/api/chat/attachment/ava-")
        and d["mime"] == "image/png"
        and d["filename"] == "conf-owner.png",
    )
    url = r.json()["avatar_url"]
    settings = ctx.client.get("/api/settings", headers=_auth(ctx.owner_token))
    assert settings.json()["owner_avatar_url"] == url, settings.json()
    served = ctx.client.get(url, headers=_auth(ctx.owner_token))
    assert served.status_code == 200 and served.content == _PNG_BYTES


def _seeded_owner_avatar_delete_path(ctx: HCtx) -> str:
    path = "/api/owner/avatar"
    seeded = ctx.client.put(
        path + "?mime=image/png",
        content=_PNG_BYTES,
        headers=_auth(ctx.owner_token),
    )
    assert seeded.status_code == 200, f"owner avatar delete seed failed: {seeded.text}"
    url = seeded.json()["avatar_url"]
    assert url.startswith("/api/chat/attachment/ava-"), seeded.json()
    ctx._owner_avatar_to_delete_url = url
    return path


def _check_owner_avatar_delete(ctx: HCtx, r: httpx.Response) -> None:
    assert r.json()["avatar_url"] == "", r.json()
    assert ctx._owner_avatar_to_delete_url is not None, "DELETE row ran without its seed"
    old = ctx.client.get(ctx._owner_avatar_to_delete_url, headers=_auth(ctx.owner_token))
    assert old.status_code == 404, (
        f"DELETE left the owner's previous avatar blob reachable: "
        f"{old.status_code} {old.text[:200]}"
    )
    settings = ctx.client.get("/api/settings", headers=_auth(ctx.owner_token))
    assert settings.json()["owner_avatar_url"] == "", settings.json()
    ctx._owner_avatar_to_delete_url = None


def _check_bootstrap_role_only(_ctx: HCtx, r: httpx.Response) -> None:
    # lifecycle.md §2.3: a request with only a role (no member_id) MUST get
    # token: null.
    data = r.json()
    assert data["token"] is None, f"role-only bootstrap minted a token: {data}"
    assert data["role"] and data["context"], data


def _check_share_link_shape(ctx: HCtx, r: httpx.Response) -> None:
    att_id, _payload = ctx.attachment()
    url = r.json()["url"]
    assert url.startswith(f"/api/chat/attachment/{att_id}?sig="), url
    sig = url.split("sig=", 1)[1]
    assert sig and "&" not in sig, f"malformed sig segment: {url}"


def _diff_pair_path(ctx: HCtx) -> str:
    att_id, _payload = ctx.attachment()
    return "/api/diff?" + urllib.parse.urlencode({"before": att_id, "after": att_id})


def _check_diff_pair(ctx: HCtx, r: httpx.Response) -> None:
    att_id, _payload = ctx.attachment()
    d = r.json()
    for name in ("before", "after"):
        side = d[name]
        assert side["address"] == att_id, side
        assert side["gone"] is False, side
        # The side carries the RESOLVED content and the stored mime — not a
        # second address the reader would have to fetch. (The fixture is a PNG,
        # so `text` is those bytes as a string; what is pinned here is that the
        # field is present and the mime came along, not the bytes.)
        assert isinstance(side["text"], str) and side["text"], side
        assert side["mime"] == "image/png", side


def _check_diff_share_link(ctx: HCtx, r: httpx.Response) -> None:
    """The minted link is SERVER-RELATIVE, carries the same four parameters, and
    reads the pair with NO credential at all — the whole point of the external
    flavour."""
    att_id, _payload = ctx.attachment()
    url = r.json()["url"]
    assert url.startswith("/diff?"), url
    query = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
    assert query["before"] == [att_id] and query["after"] == [att_id], query
    assert query.get("sig") and query["sig"][0], f"no signature on the external link: {url}"

    signed = "/api/diff?" + urllib.parse.urlparse(url).query
    anon = ctx.client.get(signed)
    assert anon.status_code == 200, f"credential-less read failed: {anon.status_code} {anon.text}"
    assert anon.json()["before"]["address"] == att_id, anon.text

    # Replacing the last base64url character has to CHANGE it: when the
    # signature already ends in "X" the "tampered" url is the original, the
    # server answers 200 and a healthy build fails the assertion below about
    # once in every 64 runs. The Go twin (api_diff_test.go) handles the same
    # collision; this copy did not.
    sig = query["sig"][0]
    tampered_sig = sig[:-1] + ("Y" if sig.endswith("X") else "X")
    tampered = signed.replace("sig=" + sig, "sig=" + tampered_sig)
    bad = ctx.client.get(tampered)
    assert bad.status_code == 401, f"a tampered sig must be 401: {bad.status_code} {bad.text}"


def _seeded_chat_path(template: str) -> Callable[[HCtx], str]:
    def build(ctx: HCtx) -> str:
        ctx.attachment()  # ensure at least one message/attachment exists
        return f"{template}?with={ctx.agent.member_id}"

    return build


def _nonempty_list(_ctx: HCtx, r: httpx.Response) -> None:
    assert isinstance(r.json(), list) and r.json(), "expected a non-empty list"


def _check_credential_policy_matches_settings(
    ctx: HCtx, r: httpx.Response
) -> None:
    """``lifetime_secs`` must BE the org setting, not a number that resembles
    it. A warden derives its renewal threshold from whatever this face answers,
    so a copy that drifted from ``warden_credential_lifetime_secs`` would move
    the whole fleet's renewal date with the owner's typed value unchanged and
    nothing anywhere going red."""
    lifetime = r.json().get("lifetime_secs")
    assert isinstance(lifetime, int) and not isinstance(lifetime, bool), (
        f"lifetime_secs must be an integer, got {lifetime!r}"
    )
    settings = ctx.client.get("/api/settings", headers=_auth(ctx.owner_token))
    assert settings.status_code == 200, (
        f"settings read for the cross-check failed: "
        f"{settings.status_code} {settings.text[:200]}"
    )
    declared = settings.json()["warden_credential_lifetime_secs"]
    assert lifetime == declared, (
        f"credential-policy answers lifetime_secs={lifetime}, but "
        f"warden_credential_lifetime_secs={declared} on the settings face"
    )


def chat_messages(r: httpx.Response) -> list:
    """The rows out of a ``GET /api/chat`` response.

    That route answers an OBJECT since T-48 — ``{messages, next_cursor}`` — on
    EVERY parameter combination, because a bare array had nowhere to say
    "there is more in this direction". Reading the body through here rather
    than indexing it directly means the envelope is re-asserted by every chat
    test in the suite, and a regression to the bare array fails all of them
    with one sentence instead of an IndexError.
    """
    body = r.json()
    assert isinstance(body, dict), f"GET /api/chat must answer an object: {r.text}"
    msgs = body.get("messages")
    assert isinstance(msgs, list), f"the envelope must carry `messages`: {r.text}"
    return msgs


def _nonempty_chat_page(_ctx: HCtx, r: httpx.Response) -> None:
    assert chat_messages(r), "expected a non-empty chat page"


def test_list_answers_carry_sizes_but_never_the_documents(client, owner_token):
    """The three list endpoints answer a DIRECTORY, not the documents (T-1170).

    This is the ticket's core promise and the ONLY thing this test looks at: a
    list row must carry the SIZE of each long document and not the document.
    It lives in the black-box suite because the promise is about the WIRE, and
    the two halves that implement it — the Go handlers and the cockpit's
    generated client — were each green against their own fixtures while
    disagreeing with one another about a field name. A suite that only ever
    asks one side cannot see that.

    Every assertion is written to fail on the two DIFFERENT ways this regresses:
      * the prose comes back (the key is present at all), and
      * the size stops being real (0, or absent) — a size-shaped 0 is worse
        than an honest omission, because it reads as a measurement.

    The corpus is seeded here rather than assumed, so an empty station cannot
    make this pass by having nothing to leak.
    """
    h = _auth(owner_token)
    prose = "conformance directory probe — long enough to be worth omitting\n" * 4
    n = len(prose)

    # ── seed: one manual with both documents, one role definition, one
    # retained revision. Absence has to mean "omitted", never "empty".
    type_key = f"conf-dir-{uuid.uuid4().hex[:8]}"
    r = client.post("/api/task-manuals", json={"type_key": type_key}, headers=h)
    assert r.status_code == 200, r.text
    r = client.post(
        f"/api/task-manuals/{type_key}",
        json={"sop_md": prose},
        headers=h,
    )
    assert r.status_code == 200, r.text

    r = client.post("/api/roles", json={"name": "conformance directory role"}, headers=h)
    assert r.status_code == 200, r.text
    # T-91: create answers a receipt naming the minted key, not the role.
    role_key = r.json()["role_key"]
    r = client.post(
        f"/api/roles/{role_key}", json={"definition_md": "conf role prose"}, headers=h
    )
    assert r.status_code == 200, r.text

    for text in ("conf directory history v1", "conf directory history v2"):
        r = client.post("/api/global-context", json={"text": text}, headers=h)
        assert r.status_code == 200, r.text

    # ── list_task_manuals ───────────────────────────────────────────────────
    r = client.get("/api/task-manuals", headers=h)
    assert r.status_code == 200, r.text
    rows = {m["type_key"]: m for m in r.json()}
    assert type_key in rows, "the manual just created is not on its own listing"
    m = rows[type_key]
    for absent in ("sop_md",):
        assert absent not in m, (
            f"list_task_manuals still carries {absent!r} — the default answer "
            f"is the directory, and the body is GET /api/task-manuals/{{type_key}}"
        )
    assert m["sop_md_chars"] == n, f"sop_md_chars={m['sop_md_chars']!r}, want {n}"

    # ── list_roles ──────────────────────────────────────────────────────────
    r = client.get("/api/roles", headers=h)
    assert r.status_code == 200, r.text
    roles = {x["key"]: x for x in r.json()}
    assert role_key in roles, "the role just created is not on the roster"
    role = roles[role_key]
    assert "definition_md" not in role, (
        "list_roles still carries definition_md — the document is GET /api/roles/{role}"
    )
    assert role["size_chars"] == len("conf role prose"), (
        f"size_chars={role['size_chars']!r}, want {len('conf role prose')}"
    )

    # ── list_document_history ───────────────────────────────────────────────
    r = client.get("/api/document-history/global_context/global", headers=h)
    assert r.status_code == 200, r.text
    versions = r.json()
    assert versions, "two writes retained no version — this check would be vacuous"
    v = versions[0]
    assert "content" not in v, (
        "list_document_history still carries content — the body is "
        "GET /api/document-history/{kind}/{key}/{id}"
    )
    # `field_chars` is a MAP keyed by the kind's own field names, and
    # `tombstoned` is its OWN boolean rather than an entry of that map: leaving
    # it in would report the length of the string "true" — a 4 that looks like
    # a measurement — where a reader looks for how long a field was.
    assert isinstance(v["field_chars"], dict) and v["field_chars"], (
        f"field_chars is not a populated map: {v.get('field_chars')!r}"
    )
    assert "tombstoned" not in v["field_chars"], (
        f"tombstoned leaked into field_chars: {v['field_chars']!r}"
    )
    assert isinstance(v["tombstoned"], bool), (
        f"tombstoned is not a boolean: {v['tombstoned']!r}"
    )
    want = len("conf directory history v1")
    assert v["field_chars"]["text"] == want, (
        f"field_chars.text={v['field_chars']['text']!r}, want {want} — a size "
        f"that is not the real length is worse than no size at all"
    )
    # …and the text IS reachable, one revision at a time. Without this the
    # assertions above would also pass against a server that lost the prose.
    r = client.get(
        f"/api/document-history/global_context/global/{v['id']}", headers=h
    )
    assert r.status_code == 200, r.text
    assert r.json()["content"]["text"] == "conf directory history v1", r.text


def test_members_default_includes_outsource_workers_and_light_preserves_kind(
    client, owner_token, hctx, fresh_machine
):
    before = client.get("/api/members", headers=_auth(owner_token))
    assert before.status_code == 200, before.text
    before_ids = {member["id"] for member in before.json()}

    created = client.post(
        "/api/tasks",
        json={
            "title": f"member-list-guard-{uuid.uuid4().hex[:8]}",
            "executor_member_id": hctx.agent.member_id,
        },
        headers=_auth(hctx.agent.token),
    )
    assert created.status_code == 200, created.text
    # T-91: create answers taskCreateResultDTO — the minted id, not the task.
    task_id = created.json()["task_id"]
    reassigned = client.post(
        f"/api/tasks/{task_id}/reassign",
        json={"target": {"kind": "outsource", "machine": fresh_machine()}},
        headers=_auth(owner_token),
    )
    assert reassigned.status_code == 200, reassigned.text
    assert reassigned.json()["executor_id"] == ""

    members = client.get("/api/members", headers=_auth(owner_token))
    assert members.status_code == 200, members.text
    workers = [
        member
        for member in members.json()
        if member["id"].startswith("ow-") and member["id"] not in before_ids
    ]
    assert len(workers) == 1
    assert workers[0]["kind"] == "outsource"
    worker_id = workers[0]["id"]

    light = client.get("/api/members?fields=light", headers=_auth(owner_token))
    assert light.status_code == 200, light.text
    light_worker = next(member for member in light.json() if member["id"] == worker_id)
    assert light_worker["kind"] == "outsource"


def _happy_chat_delete_path(ctx: HCtx) -> str:
    """A fresh owner message to the happy agent: the only kind the owner may
    delete, and only while it is younger than 24 hours."""
    r = ctx.client.post(
        "/api/chat",
        json={"to": ctx.agent.member_id, "body": "conf happy delete"},
        headers=_auth(ctx.owner_token),
    )
    assert r.status_code == 200, f"happy delete message failed: {r.status_code} {r.text}"
    return f"/api/chat/{r.json()['id']}"


def _happy_card(ctx: HCtx) -> str:
    """A fresh WAITING reply card opened by the happy agent (the real
    initiator identity: agents open cards, owners answer them)."""
    r = ctx.client.post(
        "/api/reply-cards",
        json={"kind": "decision", "summary": "conf happy card",
              "options": [{"text": "AI pick"}, {"text": "other"}], "linked_task": None},
        headers=_auth(ctx.agent.token),
    )
    assert r.status_code == 200, f"happy card failed: {r.status_code} {r.text}"
    return r.json()["id"]


def _happy_secret_card(ctx: HCtx) -> str:
    r = ctx.client.post(
        "/api/reply-cards",
        json={"kind": "secret", "summary": "conf happy secret card", "options": [],
              "linked_task": None},
        headers=_auth(ctx.agent.token),
    )
    assert r.status_code == 200, f"happy secret card failed: {r.status_code} {r.text}"
    return r.json()["id"]


def _happy_external_base_url(ctx: HCtx) -> None:
    r = ctx.client.put(
        "/api/external-base-url",
        json={"base_url": "https://studio.example.com"},
        headers=_auth(ctx.owner_token),
    )
    assert r.status_code == 200, f"happy base url failed: {r.status_code} {r.text}"


def _happy_ordinary_card(ctx: HCtx) -> str:
    """A card that may become external."""
    _happy_external_base_url(ctx)
    return _happy_card(ctx)


def _happy_external_card(
    ctx: HCtx, attachment_id: str = "", secret: bool = False
) -> tuple[str, str]:
    """An external card and the token of its link."""
    _happy_external_base_url(ctx)
    r = ctx.client.post(
        "/api/reply-cards",
        json={"kind": "secret" if secret else "decision",
              "summary": "conf happy external card",
              "options": [] if secret else [{"text": "yes"}, {"text": "no"}],
              "linked_task": None,
              "attachments": [{"id": attachment_id}] if attachment_id else [],
              "external": True, "external_waiting_for": "Mailed to Amy"},
        headers=_auth(ctx.agent.token),
    )
    assert r.status_code == 200, f"happy external card failed: {r.status_code} {r.text}"
    return r.json()["id"], r.json()["external_link"].removeprefix("https://studio.example.com/ask#")


def _happy_external_review(ctx: HCtx) -> str:
    """An external card whose answer waits for the owner."""
    card_id, token = _happy_external_card(ctx)
    r = ctx.client.post(f"/api/external-cards/{token}/answer", json={"option_idxs": [1]})
    assert r.status_code == 200, f"happy external answer failed: {r.status_code} {r.text}"
    ctx._external_answered_ts = r.json()["external_answer"]["answered_ts"]
    return card_id


def _happy_external_secret_review(ctx: HCtx) -> str:
    """An external secret card whose value waits for the owner."""
    card_id, token = _happy_external_card(ctx, secret=True)
    r = ctx.client.post(f"/api/external-cards/{token}/secret", json={"value": "dummy-aaaaaaaaaaaa"})
    assert r.status_code == 200, f"happy external secret failed: {r.status_code} {r.text}"
    return card_id


def _happy_external_confirmed(ctx: HCtx) -> str:
    card_id = _happy_external_review(ctx)
    r = ctx.client.post(
        f"/api/reply-cards/{card_id}/external-answer/confirm",
        json={"answered_ts": ctx._external_answered_ts}, headers=_auth(ctx.owner_token)
    )
    assert r.status_code == 200, f"happy confirmation failed: {r.status_code} {r.text}"
    return card_id


def _happy_external_attachment_path(ctx: HCtx) -> str:
    att_id = ctx.attachment()[0]
    return f"/api/external-cards/{_happy_external_card(ctx, att_id)[1]}/attachments/{att_id}"


def _happy_external_background_path(ctx: HCtx) -> str:
    """The first of the owner's own themes a link shows, with a picture."""
    owner = _auth(ctx.owner_token)
    r = ctx.client.put(
        "/api/themes/conf-external-look",
        json={"id": "conf-external-look", "name": "Conf external look",
              "colors": {"--color-bg": "#101418"},
              "backgrounds": {"canvas": "data:image/png;base64," + base64.b64encode(_PNG_BYTES).decode()}},
        headers=owner,
    )
    assert r.status_code == 200, f"happy theme failed: {r.status_code} {r.text}"
    r = ctx.client.patch(
        "/api/settings", json={"display_theme": "conf-external-look"}, headers=owner
    )
    assert r.status_code == 200, f"happy theme choice failed: {r.status_code} {r.text}"
    return f"/api/external-cards/{_happy_external_card(ctx)[1]}/backgrounds/0"


def _happy_answered_card(ctx: HCtx) -> str:
    card_id = _happy_card(ctx)
    r = ctx.client.post(
        f"/api/reply-cards/{card_id}/answer",
        json={"option_idxs": [0]},
        headers=_auth(ctx.owner_token),
    )
    assert r.status_code == 200, f"happy answer failed: {r.status_code} {r.text}"
    return card_id


def _seeded_reply_cards_path(ctx: HCtx) -> str:
    _happy_card(ctx)  # ensure at least one waiting card exists
    return "/api/reply-cards"


def _onboard_claim(ctx: HCtx) -> dict:
    """Onboard a scratch machine and return the onboard body — the claim rows
    redeem its one-time claim_code."""
    r = ctx.client.post(
        "/api/machines",
        json={"display_name": f"conf-happy-claim-{uuid.uuid4().hex[:8]}"},
        headers=_auth(ctx.owner_token),
    )
    assert r.status_code == 200, f"claim-seed onboard failed: {r.status_code} {r.text}"
    return r.json()


def _check_claim_token_authenticates(ctx: HCtx, r: httpx.Response) -> None:
    data = r.json()
    probe = ctx.client.get("/api/members", headers=_auth(data["token"]))
    assert probe.status_code == 200, "claimed machine token failed to authenticate"


def _happy_task(ctx: HCtx) -> str:
    """A fresh ad-hoc task the happy agent executes (the real initiator
    identity: agents create tasks)."""
    r = ctx.client.post(
        "/api/tasks",
        json={"title": "conf happy task",
              "executor_member_id": ctx.agent.member_id},
        headers=_auth(ctx.agent.token),
    )
    assert r.status_code == 200, f"happy task failed: {r.status_code} {r.text}"
    # T-91: create answers taskCreateResultDTO — the minted id, not the task.
    return r.json()["task_id"]


def _happy_task_two_steps(ctx: HCtx) -> tuple[str, list[str]]:
    """A fresh task with TWO planned PENDING steps; (task_id, [step ids]).

    Two rather than one because both callers need a plan that survives what
    they do to it: deleting the LAST remaining step is a 400 (a planned task
    cannot have zero steps), and a one-step reorder cannot express an order."""
    h = _auth(ctx.agent.token)
    task_id = _happy_task(ctx)
    r = ctx.client.post(
        f"/api/tasks/{task_id}/plan",
        json={"steps": [{"name": "conf happy a", "dod": "asserted"},
                        {"name": "conf happy b", "dod": "asserted"}]},
        headers=h,
    )
    assert r.status_code == 200, f"happy plan failed: {r.status_code} {r.text}"
    steps = ctx.client.get(f"/api/tasks/{task_id}", headers=h).json()["steps"]
    return task_id, [st["id"] for st in steps]


def _happy_delete_path(ctx: HCtx) -> str:
    """Aims at the FIRST of two pending steps, so the delete leaves a plan
    behind."""
    task_id, step_ids = _happy_task_two_steps(ctx)
    return f"/api/tasks/{task_id}/steps/{step_ids[0]}/delete"


def _happy_reorder_path(ctx: HCtx) -> str:
    """Stashes the REVERSED id list for the body lambda. Path is resolved
    before body, so the row can name the very steps it just created. Reversed
    rather than as-is: sending the existing order would pass on a handler that
    ignored the body."""
    task_id, step_ids = _happy_task_two_steps(ctx)
    ctx._reorder_step_ids[:] = list(reversed(step_ids))
    return f"/api/tasks/{task_id}/steps/reorder"


def _happy_task_step(ctx: HCtx) -> tuple[str, str]:
    """A fresh task with one planned PENDING step; (task_id, step_id).

    Task status is DERIVED from the steps (T-9ca5). The `gate=True` variant
    retired with the open_gate route (T-18): its only caller was that route's
    happy row, and a card is now opened through POST /api/reply-cards with an
    explicit linked_task, which has its own row and builds its own fixture."""
    h = _auth(ctx.agent.token)
    task_id = _happy_task(ctx)
    r = ctx.client.post(
        f"/api/tasks/{task_id}/plan",
        json={"steps": [{"name": "conf happy step", "dod": "asserted",
                         "is_gate": False}]},
        headers=h,
    )
    assert r.status_code == 200, f"happy plan failed: {r.status_code} {r.text}"
    # submit_plan answers with a bounded receipt (T-a98d); read the rows back.
    step_id = ctx.client.get(f"/api/tasks/{task_id}", headers=h).json()["steps"][0]["id"]
    return task_id, step_id


_HAPPY_STEP_NOTE = "conf happy single-step note — 做到哪、下一步接什麼"


def _happy_step_with_note(ctx: HCtx) -> str:
    """A fresh task+step whose note has been WRITTEN through the real write
    face, so the single-step read has something non-empty to prove it serves
    (T-66). Reading back a blank note would pass against a handler that never
    looked at the column."""
    task_id, step_id = _happy_task_step(ctx)
    r = ctx.client.post(
        f"/api/tasks/{task_id}/steps/{step_id}/note",
        json={"note": _HAPPY_STEP_NOTE},
        headers=_auth(ctx.agent.token),
    )
    assert r.status_code == 200, f"happy note seed failed: {r.status_code} {r.text}"
    return f"/api/tasks/{task_id}/steps/{step_id}"


def _happy_ready_task(ctx: HCtx) -> str:
    """A fresh task the happy agent executed down to its last step, so it sits
    in `ready_for_done` — open, and one mark_task_done from closed (T-182)."""
    h = _auth(ctx.agent.token)
    task_id = _happy_task(ctx)
    r = ctx.client.post(
        f"/api/tasks/{task_id}/plan",
        json={"steps": [{"name": "conf happy step", "dod": "asserted"}]},
        headers=h,
    )
    assert r.status_code == 200, f"happy plan failed: {r.status_code} {r.text}"
    # submit_plan answers with a bounded receipt (T-a98d); read the rows back.
    step_id = ctx.client.get(f"/api/tasks/{task_id}", headers=h).json()["steps"][0]["id"]
    for status in ("in_progress", "done"):
        r = ctx.client.post(
            f"/api/tasks/{task_id}/steps/{step_id}/status",
            json={"status": status}, headers=h,
        )
        assert r.status_code == 200, f"happy step {status} failed: {r.status_code} {r.text}"
    return task_id


def _happy_closed_task(ctx: HCtx) -> str:
    """A fresh DONE task the happy agent executed (close-out targets are
    terminal-only). Since T-182 that is TWO moves: finishing the plan derives
    `ready_for_done`, and mark_task_done is what closes it."""
    task_id = _happy_ready_task(ctx)
    r = ctx.client.post(
        f"/api/tasks/{task_id}/mark-done", headers=_auth(ctx.agent.token))
    assert r.status_code == 200, f"happy mark-done failed: {r.status_code} {r.text}"
    return task_id


def _happy_reassigning_task(ctx: HCtx) -> str:
    """A fresh task under the `reassigning` LOCK whose NEW executor is the happy
    agent — so the happy agent may CLAIM it (the claim endpoint is
    executor-guarded). Created executed by a fresh member, then the owner
    reassigns it (kind=staff) to the happy agent → lock=reassigning."""
    r = ctx.client.post(
        "/api/tasks",
        json={"title": "conf happy claim task",
              "executor_member_id": ctx.fresh_member()},
        headers=_auth(ctx.owner_token),
    )
    assert r.status_code == 200, f"happy claim-seed failed: {r.status_code} {r.text}"
    # T-91: create answers taskCreateResultDTO — the minted id, not the task.
    task_id = r.json()["task_id"]
    r = ctx.client.post(
        f"/api/tasks/{task_id}/reassign",
        json={"target": {"kind": "staff", "member_id": ctx.agent.member_id}},
        headers=_auth(ctx.owner_token),
    )
    assert r.status_code == 200, f"happy reassign failed: {r.status_code} {r.text}"
    assert r.json()["lock"] == "reassigning", r.text
    return task_id


# The artifact id the replace row was aimed at, stashed by its path builder so
# the row's check can assert the write ANSWERED with the same id — a replace
# that minted a new one would otherwise pass on shape alone.
_REPLACE_TARGET: dict[str, str] = {}


def _happy_replaceable_artifact(ctx: HCtx) -> tuple[str, str]:
    """A fresh task with one link artifact pinned; (task_id, artifact_id) — the
    replace target."""
    task_id, artifact_id = _happy_task_artifact(ctx)
    _REPLACE_TARGET["id"] = artifact_id
    return task_id, artifact_id


def _happy_replaced_artifact(ctx: HCtx) -> tuple[str, str]:
    """The same, already replaced once — so its version list has exactly one
    retained entry to list."""
    task_id, artifact_id = _happy_task_artifact(ctx)
    r = ctx.client.post(
        f"/api/tasks/{task_id}/artifact/{artifact_id}/replace",
        json={"url": "https://example.com/pr/2"},
        headers=_auth(ctx.agent.token),
    )
    assert r.status_code == 200, f"happy replace failed: {r.status_code} {r.text}"
    return task_id, artifact_id


# The blob the FILE version row was replaced away from, stashed by its path
# builder so the row's check can assert the version's url addresses THAT blob.
_REPLACED_FILE: dict[str, str] = {}


def _happy_replaced_file_artifact(ctx: HCtx) -> tuple[str, str]:
    """A FILE deliverable, already replaced once — the shape the version list
    actually holds (agent-written reports and logs), and the one whose wire the
    row's own `url` column cannot serve: it is empty for file/image, so a version
    projection that copied it left every retained report unreachable.

    Sent with a declared `application/octet-stream` under a .md name: the
    declaration is ignored and the extension types it `text/markdown`."""
    blobs = []
    for n in (1, 2):
        r = ctx.client.post(
            "/api/chat",
            json={
                "to": ctx.agent.member_id,
                "body": f"conf artifact report {n}",
                "attachments": [
                    {
                        "data_b64": base64.b64encode(
                            f"# conf report {n}\n".encode()
                        ).decode(),
                        "filename": "report.md",
                        "mime": "application/octet-stream",
                    }
                ],
            },
            headers=_auth(ctx.owner_token),
        )
        assert r.status_code == 200, f"happy report seed failed: {r.text}"
        blobs.append(r.json()["attachments"][0]["id"])

    task_id = _happy_task(ctx)
    r = ctx.client.post(
        f"/api/tasks/{task_id}/artifact",
        json={"kind": "file", "attachment_id": blobs[0], "name": "conf report"},
        headers=_auth(ctx.agent.token),
    )
    assert r.status_code == 200, f"happy file artifact failed: {r.text}"
    artifact_id = r.json()["artifact_id"]
    r = ctx.client.post(
        f"/api/tasks/{task_id}/artifact/{artifact_id}/replace",
        json={"attachment_id": blobs[1]},
        headers=_auth(ctx.agent.token),
    )
    assert r.status_code == 200, f"happy file replace failed: {r.text}"
    _REPLACED_FILE["attachment_id"] = blobs[0]

    # The link shape stays covered on the real wire even though the row now
    # checks a file: a link version's url is its TARGET, read out of its own
    # text/uri-list blob (T-92 — there is no `url` column on either artifact
    # table any more), which is the control that stops the file/image serve-path
    # rewrite from applying to every kind.
    link_task, link_art = _happy_replaced_artifact(ctx)
    r = ctx.client.get(
        f"/api/tasks/{link_task}/artifact/{link_art}/history",
        headers=_auth(ctx.agent.token),
    )
    assert r.status_code == 200, f"link history failed: {r.text}"
    link_versions = r.json()
    assert (
        len(link_versions) == 1
        and link_versions[0]["kind"] == "link"
        and link_versions[0]["url"] == "https://example.com/pr/1"
        and link_versions[0]["mime"] == ""
        and link_versions[0]["is_image"] is False
    ), (
        f"a link version serves its target url and, unlike the LIVE link row, "
        f"reports no mime: {link_versions}"
    )

    return task_id, artifact_id


def _happy_task_artifact(ctx: HCtx) -> tuple[str, str]:
    """A fresh task (the happy agent executes it) with one link artifact pinned;
    (task_id, artifact_id) — the un-pin (DELETE) target."""
    task_id = _happy_task(ctx)
    r = ctx.client.post(
        f"/api/tasks/{task_id}/artifact",
        json={"kind": "link", "url": "https://example.com/pr/1", "name": "conf PR"},
        headers=_auth(ctx.agent.token),
    )
    assert r.status_code == 200, f"happy artifact failed: {r.status_code} {r.text}"
    return task_id, r.json()["artifact_id"]


# The (task, artifact) the raw-body upload rows wrote, stashed by their path
# builders so each row's check can read the pin back off the artifact list —
# the receipt alone cannot show that the BYTES and the ROW landed together,
# which is the entire reason these one-call doors exist.
_UPLOAD_TARGET: dict[str, str] = {}


def _happy_upload_task(ctx: HCtx) -> str:
    """A fresh task for the add-side raw-body upload row, stashed for its
    check."""
    task_id = _happy_task(ctx)
    _UPLOAD_TARGET["task_id"] = task_id
    return task_id


def _happy_file_artifact(ctx: HCtx) -> tuple[str, str]:
    """A fresh task with one FILE deliverable pinned; (task_id, artifact_id) —
    the raw-body replace target, stashed for its check.

    A file and not a link: the upload replace route refuses a LINK artifact
    (400), because the kind cannot change across versions. The blob is seeded
    through the chat-attachment upload and bound with the JSON add verb, so the
    route under test is not its own fixture."""
    task_id = _happy_task(ctx)
    h = _auth(ctx.agent.token)
    up = ctx.client.post(
        "/api/chat/attachments?filename=report.md&mime=application/octet-stream",
        content=b"# conf happy report v1\n",
        headers=h,
    )
    assert up.status_code == 200, f"happy replace-upload blob failed: {up.text}"
    r = ctx.client.post(
        f"/api/tasks/{task_id}/artifact",
        json={"kind": "file", "attachment_id": up.json()["id"],
              "name": "conf report", "description": "the first cut"},
        headers=h,
    )
    assert r.status_code == 200, f"happy file artifact failed: {r.text}"
    artifact_id = r.json()["artifact_id"]
    _UPLOAD_TARGET["replace_task_id"] = task_id
    _UPLOAD_TARGET["replace_artifact_id"] = artifact_id
    return task_id, artifact_id


def _artifact_row(ctx: HCtx, task_id: str, artifact_id: str) -> dict:
    """The one artifact row a task carries, read through the only call that
    returns rows at all since T-92 (a task response is a COUNT)."""
    r = ctx.client.get(
        f"/api/tasks/{task_id}/artifacts", headers=_auth(ctx.agent.token)
    )
    assert r.status_code == 200, f"artifact read-back failed: {r.text}"
    rows = [a for a in r.json()["artifacts"] if a["id"] == artifact_id]
    assert len(rows) == 1, f"artifact {artifact_id} not in the set: {r.text}"
    return rows[0]


def _check_artifact_upload(ctx: HCtx, r: httpx.Response) -> None:
    """The receipt names a pinned artifact — and the BYTES went with it.

    A handler that stored the blob and forgot the row (or the reverse) is the
    exact failure this one-call door exists to make impossible, and neither a
    status nor the receipt's own shape can see it: the check reads the pin back
    and asserts the query's name/description landed on the row, that the kind
    was decided from the filename's extension (`file`, not a caller-declared
    field — the declared ?mime= is ignored), and that
    `url` addresses a real blob whose bytes come back."""
    data = r.json()
    assert data["artifact_count"] == 1 and data["artifact_id"], data
    row = _artifact_row(ctx, _UPLOAD_TARGET["task_id"], data["artifact_id"])
    assert row["kind"] == "file", row
    assert row["name"] == "conf upload", row
    assert row["description"] == "pinned in one call", row
    assert row["mime"] == "text/markdown", row
    assert row["version_count"] == 1, row
    assert row["url"].startswith("/api/chat/attachment/"), row
    blob = ctx.client.get(row["url"], headers=_auth(ctx.agent.token))
    assert blob.status_code == 200 and blob.content == b"# conf uploaded report\n", (
        f"the pinned row does not address the uploaded bytes: "
        f"{blob.status_code} {blob.content[:100]!r}"
    )


def _check_artifact_replace_upload(ctx: HCtx, r: httpx.Response) -> None:
    """The id stays put, the content moves — and an OMITTED ``?name=`` carries
    the pinned name forward rather than clearing or re-deriving it."""
    data = r.json()
    assert data["artifact_id"] == _UPLOAD_TARGET["replace_artifact_id"], data
    assert data["artifact_count"] == 1 and data["version_count"] == 2, data
    row = _artifact_row(
        ctx, _UPLOAD_TARGET["replace_task_id"], data["artifact_id"]
    )
    assert row["kind"] == "file", row
    assert row["name"] == "conf report", row
    assert row["description"] == "the first cut", row
    blob = ctx.client.get(row["url"], headers=_auth(ctx.agent.token))
    assert blob.status_code == 200 and blob.content == b"# conf happy report v2\n", (
        f"the live row still addresses the OLD bytes: "
        f"{blob.status_code} {blob.content[:100]!r}"
    )


def _happy_theme(ctx: HCtx) -> str:
    """A saved custom theme (owner-written); returns its id.

    Created through the real PUT rather than seeded, so the rows that READ a
    theme cannot pass against a fixture the product could not have produced."""
    theme_id = f"conf-happy-theme-{uuid.uuid4().hex[:8]}"
    r = ctx.client.put(
        f"/api/themes/{theme_id}",
        json={"id": theme_id, "name": "conf happy theme",
              "colors": {"--color-bg": "#101018"}},
        headers=_auth(ctx.owner_token),
    )
    assert r.status_code == 200, f"happy theme failed: {r.status_code} {r.text}"
    assert r.json()["created"] is True, f"a new theme must report created: {r.text}"
    return theme_id


def _happy_theme_file(ctx: HCtx) -> str:
    """An uploaded theme file; returns its attachment id."""
    theme_id = f"conf-happy-import-{uuid.uuid4().hex[:8]}"
    r = ctx.client.post(
        "/api/chat/attachments?filename=theme.json",
        content=json.dumps({"id": theme_id, "name": "conf happy import",
                            "colors": {"--color-bg": "#101018"}}).encode(),
        headers=_auth(ctx.owner_token),
    )
    assert r.status_code == 200, f"happy theme file failed: {r.status_code} {r.text}"
    return r.json()["id"]


def _happy_theme_for_put(ctx: HCtx) -> str:
    """The theme the PUT row replaces — created once and CACHED, because that
    row's path and its body have to name the SAME theme and are evaluated
    separately. Deliberately not shared with the other theme rows: DELETE
    consumes the theme it is given, and a shared one would make these rows
    order-dependent."""
    if ctx._put_theme_id is None:
        ctx._put_theme_id = _happy_theme(ctx)
    return ctx._put_theme_id


def _happy_theme_set_body(set_id: str) -> dict[str, Any]:
    return {
        "id": set_id,
        "name": {"zh": "conf 套組", "en": "conf set"},
        "day_parts": [
            {"start": "08:00", "theme": "office-light"},
            {"start": "20:00", "theme": "office"},
        ],
    }


def _happy_theme_set(ctx: HCtx) -> str:
    """A saved custom theme set (owner-written through the real PUT); returns its id."""
    set_id = f"conf-happy-set-{uuid.uuid4().hex[:8]}"
    r = ctx.client.put(
        f"/api/theme-sets/{set_id}",
        json=_happy_theme_set_body(set_id),
        headers=_auth(ctx.owner_token),
    )
    assert r.status_code == 200, f"happy theme set failed: {r.status_code} {r.text}"
    return set_id


def _happy_theme_set_for_put(ctx: HCtx) -> str:
    """An id no set carries yet, CACHED so the PUT row's path and body agree."""
    if ctx._put_theme_set_id is None:
        ctx._put_theme_set_id = f"conf-happy-new-set-{uuid.uuid4().hex[:8]}"
    return ctx._put_theme_set_id


def _happy_manual(ctx: HCtx) -> str:
    """A fresh task manual (owner-created); returns its type_key.

    Deliberately exercises the LEGACY explicit-type_key create path (T-fa76:
    deprecated but kept for old MCP callers) — the display_name backfill to
    the key is asserted here; the new display_name→minted-tm- flow is the
    happy POST row below."""
    type_key = f"conf-happy-type-{uuid.uuid4().hex[:8]}"
    r = ctx.client.post(
        "/api/task-manuals", json={"type_key": type_key},
        headers=_auth(ctx.owner_token),
    )
    assert r.status_code == 200, f"happy manual failed: {r.status_code} {r.text}"
    # T-91: the create answers taskManualReceiptDTO, which names the manual and
    # the documents THIS call wrote — and this call wrote neither, so the two
    # optional triples are absent (they are pointers precisely so that "not
    # written" is expressible and is not spelled 0). Key-set equality: merely
    # asserting type_key is present would stay green if the whole manual came
    # back, because a manual carries a type_key too.
    receipt = r.json()
    assert set(receipt) == {"type_key", "updated_ts", "is_default", "is_seed"}, receipt
    assert receipt["type_key"] == type_key, receipt
    # The backfill this helper exists to exercise is a stored property, so it
    # is asserted on the READ face — the write face no longer echoes it, and
    # deleting the assertion would silently retire the guarantee.
    g = ctx.client.get(
        f"/api/task-manuals/{type_key}", headers=_auth(ctx.owner_token)
    )
    assert g.status_code == 200, f"manual read-back failed: {g.status_code} {g.text}"
    assert g.json()["display_name"] == type_key, (
        f"legacy create must backfill display_name=type_key: {g.text}"
    )
    return type_key


def _seeded_tasks_path(ctx: HCtx) -> str:
    _happy_task(ctx)  # ensure at least one task exists
    return "/api/tasks"


def _seeded_task_count_path(ctx: HCtx) -> str:
    _happy_task(ctx)  # ensure at least one OPEN task exists
    return "/api/tasks/count"


def _happy_webhook(ctx: HCtx) -> tuple[str, str]:
    """A fresh webhook endpoint on the happy agent; (member_id, endpoint_id).
    The GET/PATCH/DELETE rows seed one so their faces act on a real endpoint."""
    endpoint_id = f"conf-hook-{uuid.uuid4().hex[:8]}"
    r = ctx.client.post(
        f"/api/members/{ctx.agent.member_id}/webhooks",
        json={"endpoint_id": endpoint_id, "purpose": "conf happy hook"},
        headers=_auth(ctx.owner_token),
    )
    assert r.status_code == 200, f"happy webhook seed failed: {r.status_code} {r.text}"
    return ctx.agent.member_id, endpoint_id


def _happy_webhook_requests_path(ctx: HCtx) -> str:
    """Seed a webhook AND one delivered /in call so the requests ring buffer
    has a row to serve; returns the debug-log path."""
    endpoint_id = f"conf-hook-{uuid.uuid4().hex[:8]}"
    r = ctx.client.post(
        f"/api/members/{ctx.agent.member_id}/webhooks",
        json={"endpoint_id": endpoint_id, "purpose": "conf requests hook"},
        headers=_auth(ctx.owner_token),
    )
    assert r.status_code == 200, f"requests-hook seed failed: {r.status_code} {r.text}"
    token = r.json()["token"]
    r = ctx.client.post(f"/in?t={token}", content=b"conf request-log seed")
    assert r.status_code == 200, f"/in seed failed: {r.status_code} {r.text}"
    return f"/api/members/{ctx.agent.member_id}/webhooks/{endpoint_id}/requests"


def _happy_scheduled_message(ctx: HCtx) -> tuple[str, str]:
    """A fresh scheduled message on the happy agent; (member_id, schedule_id).
    The GET/PATCH/DELETE rows seed one so their faces act on a real schedule."""
    r = ctx.client.post(
        f"/api/members/{ctx.agent.member_id}/scheduled-messages",
        json={
            "label": "conf happy schedule",
            "body": "conformance scheduled body",
            "cadence": "daily",
            "hour": 9,
            "minute": 0,
            "timezone": "Asia/Taipei",
        },
        headers=_auth(ctx.owner_token),
    )
    assert r.status_code == 200, f"happy schedule seed failed: {r.status_code} {r.text}"
    return ctx.agent.member_id, r.json()["id"]


def _happy_reminder(ctx: HCtx) -> str:
    r = ctx.client.post(
        "/api/reminders",
        json={"body": "conformance reminder", "remind_ts": 4102444800,
              "member_id": ctx.agent.member_id},
        headers=_auth(ctx.owner_token),
    )
    assert r.status_code == 200, f"happy reminder seed failed: {r.status_code} {r.text}"
    return r.json()["id"]


def _happy_reminders_path(ctx: HCtx) -> str:
    _happy_reminder(ctx)
    return f"/api/reminders?recipient_id={ctx.agent.member_id}"


def _happy_restorable_revision(ctx: HCtx) -> str:
    """A restore path pointing at a revision that REALLY EXISTS.

    Two writes to the global context leave the first one retained, so the row
    exercises the real success path (200 + the restored version's DTO) instead
    of a 404 dressed up as coverage. Owner identity throughout: replacing the
    global context is governance, and so is restoring it.
    """
    h = {"Authorization": f"Bearer {ctx.owner_token}"}
    for text in ("conformance happy history v1", "conformance happy history v2"):
        r = ctx.client.post("/api/global-context", json={"text": text}, headers=h)
        assert r.status_code == 200, f"history seed write failed: {r.status_code} {r.text}"
    r = ctx.client.get("/api/document-history/global_context/global", headers=h)
    assert r.status_code == 200, f"history read failed: {r.status_code} {r.text}"
    versions = r.json()
    assert versions, "two writes retained no version — nothing to restore"
    return f"/api/document-history/global_context/global/{versions[0]['id']}/restore"


def _happy_document_version(ctx) -> str:
    """The same retained revision, addressed for a READ of its body.

    It reuses _happy_restorable_revision's seeding so both rows face a version
    that really exists; the listing itself carries no text since T-1170, so the
    id has to come from the listing and the prose from this route.
    """
    restore_path = _happy_restorable_revision(ctx)
    return restore_path.removesuffix("/restore")


_RESET_INSIGHT_OVERLAY = "conformance happy insight overlay to be discarded"


def _reset_insight_path(ctx: HCtx) -> str:
    """Make the reset row SELF-SUFFICIENT: write a distinctive overlay first, so
    the assertions afterwards measure a MOVE rather than a no-op.

    Without this the row would silently depend on whether an earlier row had
    left `assistant` non-default — and a reset that did nothing at all would
    still answer 200 with a spec-shaped body. Same posture as
    _document_history_restore_path above, which seeds its own precondition
    instead of trusting row order.
    """
    h = {"Authorization": f"Bearer {ctx.owner_token}"}
    r = ctx.client.post(
        "/api/insight/assistant", json={"text": _RESET_INSIGHT_OVERLAY}, headers=h
    )
    assert r.status_code == 200, f"reset seed write failed: {r.status_code} {r.text}"
    assert r.json()["is_default"] is False, "seed write did not leave a custom doc"
    return "/api/insight/assistant/reset"


def _check_reset_insight(ctx: HCtx, r: httpx.Response) -> None:
    """The factory seed is back, and the custom doc is provably gone.

    🔴 Deliberately does NOT compare against the seed's TEXT. The suite is
    black-box and must not read seeds/insight_assistant.md; what it can state
    order-independently is that the served doc is no longer the overlay
    _reset_insight_path just wrote, that is_default flipped back to True, and
    that the doc is non-empty — the assistant is the one role that ships a seed,
    so an empty answer here would mean the fold stopped finding it.

    🔴 T-91 moved the ANCHOR of that claim. The reset answers
    insightReceiptDTO — sizes and a digest, no text — so "the seed came back"
    can no longer be read off the write response, and the old read-back
    compared GET's text against the write's echo, which means it went away
    with the echo. The claim is therefore stated on the GET itself below.
    The receipt is not merely dropped: its key set is pinned (a route that
    went back to echoing the document reddens here), and its size_chars and
    sha256 are reconciled against the bytes GET serves — which is what stops
    the receipt from describing some other document than the one now stored.
    """
    d = r.json()
    # Key-set equality, not presence: asserting only that is_default is there
    # would stay green if the whole insight document came back, because the
    # read face carries is_default too.
    assert set(d) == {
        "role_key", "is_default", "has_seed", "size_chars", "cap_chars", "sha256"
    }, d
    assert d["role_key"] == "assistant", d
    assert d["is_default"] is True, f"reset did not flip is_default: {d}"
    assert d["cap_chars"] >= d["size_chars"], d
    # The precondition for this very route, still true after it ran (T-6501):
    # has_seed is about what SHIPS, so a reset can never consume it.
    assert d["has_seed"] is True, d
    # The READ face carries the behavioural claim now.
    g = ctx.client.get(
        "/api/insight/assistant",
        headers={"Authorization": f"Bearer {ctx.owner_token}"},
    )
    assert g.status_code == 200, f"{g.status_code} {g.text}"
    served = g.json()
    assert served["is_default"] is True, g.text
    assert served["text"] != _RESET_INSIGHT_OVERLAY, (
        "reset left the custom doc in place")
    assert served["text"].strip(), (
        "reset served an EMPTY doc — the factory seed was not restored")
    # …and the receipt is about THAT document: same length, same bytes.
    assert d["size_chars"] == len(served["text"]), (d, len(served["text"]))
    assert d["sha256"] == hashlib.sha256(
        served["text"].encode("utf-8")
    ).hexdigest(), "the reset receipt's digest is not the doc GET now serves"


# ── the two editable boot-context blocks (T-791e) ────────────────────────────

_BOOT_DOC_EDIT = "# conformance edit — 系統互動 / 啟動步驟\n\nnot the factory text\n"

# T-3201 — a boot document has TWO halves on the read face (``read_only_head``
# and ``body``) and ONE on the write face (``body``). The marker that divides
# them on disk used to be spelled out here, because the protocol was "send the
# whole document back with its head verbatim" and a black-box client had to be
# able to build one. It is gone from this suite along with that protocol: the
# server hands over the half a write takes and joins the other one back on
# itself, so a client that knows what a marker is knows something the wire no
# longer asks it to know.


# 🔴 Which documents carry a read-only head is read from
# docs/design/shared-values.json (``boot_docs[].has_head``), not asserted as a
# universal: some boot documents have no head at all, and an "every document
# has a head" check goes red on documents that are entirely correct.
#
# That file is rendered from the server's boot-document registry by
# bin/gen-shared-values (``make drift-shared-values`` fails while it is stale).
# What this suite adds is the live half: the server really cuts a head out of
# exactly the documents its registry says carry one. Reading a repo file is not
# a black-box violation — the iron rule is about importing server
# IMPLEMENTATION modules, and this suite already reads spec/openapi.json and
# spec/sse-topics.json the same way.
_SHARED_VALUES_PATH = HERE.parent / "docs" / "design" / "shared-values.json"


def _load_boot_doc_table() -> dict[tuple[str, str], bool]:
    """address -> has_head. Missing, malformed or EMPTY is a hard failure at
    import: a guard that goes green because it could not read its file is a
    lie, and an empty list would go green by agreeing that nothing exists."""
    out: dict[tuple[str, str], bool] = {}
    docs = json.loads(_SHARED_VALUES_PATH.read_text(encoding="utf-8"))["boot_docs"]
    for doc in docs:
        if not isinstance(doc.get("has_head"), bool):
            raise AssertionError(
                f"{_SHARED_VALUES_PATH}: {doc.get('kind')!r} has_head is {doc.get('has_head')!r}, want a bool"
            )
        for key in doc["keys"]:
            out[(doc["kind"], key)] = doc["has_head"]
    if not out:
        raise AssertionError(f"{_SHARED_VALUES_PATH} lists no boot documents")
    return out


_BOOT_DOC_HAS_HEAD = _load_boot_doc_table()


def _check_head(d: dict, kind: str, key: str) -> None:
    """Both directions. A head that vanished is what happened this time; a head
    that APPEARS on a document the table says has none is the same silent drift
    seen from the other side — an agent starts reading a machine-written
    sentence nobody decided to send it."""
    addr = (kind, key)
    assert addr in _BOOT_DOC_HAS_HEAD, (
        f"{kind}/{key} is served but {_SHARED_VALUES_PATH} does not list it"
    )
    want = _BOOT_DOC_HAS_HEAD[addr]
    got = bool(d["read_only_head"])
    assert got == want, (
        f"{kind}/{key}: the server's registry says has_head={want}, this server serves "
        f"read_only_head={d['read_only_head']!r}"
    )
    if want:
        assert d["read_only_head"] in d["text"], d


def _boot_doc_body(ctx: HCtx) -> dict:
    """Body factory: the write face takes the editable half and nothing else."""
    return {"body": _BOOT_DOC_EDIT}


def _boot_doc_written(kind: str, key: str, path: str):
    """The edit landed verbatim and the block stopped reading as default.

    ``body`` is compared BYTE FOR BYTE against what was sent — that is the whole
    contract now, and it is a stronger statement than the old one: what a client
    sends is what a client reads back, with no half of the document it has to
    carry along and no rule about carrying it correctly. ``text`` is the whole
    stored document and is checked only for the properties the halves must have
    inside it — including whether there is a head at all, which is per
    document and read from ``has_head`` in docs/design/shared-values.json.

    🔴 T-91 moved where that comparison happens. The write answers
    bootDocumentReceiptDTO — an address, two sizes and a digest — so the
    byte-for-byte claim is made against the READ face below instead of against
    the write's echo. The receipt is still pinned, two ways: key-set equality
    (a route that went back to serving the document reddens here) and a
    reconciliation of its size_chars/sha256 against the bytes GET serves, so
    the receipt cannot describe a document other than the one now stored.
    """

    def check(ctx: HCtx, r: httpx.Response) -> None:
        d = r.json()
        assert set(d) == {
            "kind", "key", "is_default", "size_chars", "cap_chars", "sha256"
        }, d
        assert d["kind"] == kind and d["key"] == key, d
        assert d["is_default"] is False, d
        assert d["cap_chars"] >= d["size_chars"], d

        g = ctx.client.get(
            path, headers={"Authorization": f"Bearer {ctx.owner_token}"}
        )
        assert g.status_code == 200, f"{g.status_code} {g.text}"
        served = g.json()
        assert served["body"] == _BOOT_DOC_EDIT, served
        assert served["text"].endswith(_BOOT_DOC_EDIT), served
        _check_head(served, kind, key)
        assert served["is_default"] is False, served
        assert served["has_seed"] is True, served
        # The receipt is about THAT document.
        assert d["size_chars"] == len(served["text"]), (d, len(served["text"]))
        assert d["sha256"] == hashlib.sha256(
            served["text"].encode("utf-8")
        ).hexdigest(), "the write receipt's digest is not the doc GET serves"

    return check


def _boot_doc_reset(path: str):
    """Reset check: the factory text is back and the edit is provably gone.

    🔴 Deliberately does NOT compare against the seed's TEXT — the suite is
    black-box and must not read seeds/*.md. What it can state order-independently
    is that the answer is no longer the edit, that is_default flipped, and that
    the document is NOT EMPTY: these blocks are the ones every agent boots from,
    so an empty answer would mean the fold stopped finding the shipped seed.
    """

    def check(ctx: HCtx, r: httpx.Response) -> None:
        d = r.json()
        # T-91: the reset answers bootDocumentReceiptDTO. Key-set equality —
        # only asserting is_default is present would stay green if the whole
        # block came back, because the read face carries is_default too.
        assert set(d) == {
            "kind", "key", "is_default", "size_chars", "cap_chars", "sha256"
        }, d
        assert d["is_default"] is True, d
        assert d["cap_chars"] >= d["size_chars"], d
        g = ctx.client.get(path, headers={"Authorization": f"Bearer {ctx.owner_token}"})
        assert g.status_code == 200, f"{g.status_code} {g.text}"
        served = g.json()
        # 🔴 The two behavioural claims, now anchored on the served block
        # rather than on the write echo they used to read off.
        assert served["text"] != _BOOT_DOC_EDIT, "reset left the edit in place"
        assert served["text"].strip(), (
            "reset served an EMPTY block — the shipped seed was not restored")
        assert served["is_default"] is True, served
        assert served["has_seed"] is True, served
        # …and the receipt is about THAT block.
        assert d["size_chars"] == len(served["text"]), (d, len(served["text"]))
        assert d["sha256"] == hashlib.sha256(
            served["text"].encode("utf-8")
        ).hexdigest(), "the reset receipt's digest is not the block GET serves"

    return check


def _boot_doc_read(kind: str, key: str):
    def check(_ctx: HCtx, r: httpx.Response) -> None:
        d = r.json()
        assert d["kind"] == kind and d["key"] == key, d
        assert d["text"].strip(), "the block is empty — the shipped seed was not folded in"
        # T-3201 — the read face names both halves, and the pair has to describe
        # the document it came with: the half a write takes back is IN the
        # stored text and ends it, and the half nobody may write is in it too.
        # A client that gets this pair never has to know a marker exists.
        assert d["body"] and d["text"].endswith(d["body"]), d
        _check_head(d, kind, key)
        assert d["size_chars"] == len(d["text"]), d
        assert d["cap_chars"] >= d["size_chars"], d
        assert isinstance(d["is_default"], bool), d
        assert d["has_seed"] is True, d

    return check


# ── T-91 receipt guards ──────────────────────────────────────────────────────
# Forty-four write routes stopped echoing the object they wrote and started
# answering a bounded receipt. Every check below states the receipt's shape as
# KEY-SET EQUALITY: asserting only that
# the interesting fields are PRESENT would stay green if a route went back to
# serving the whole object, because the object carries those fields too. Where
# the old check made a BEHAVIOURAL claim off the echo, the claim is not deleted
# — it is re-anchored on the read face, or on the size/digest the receipt
# reports, so that nothing the suite used to guarantee is quietly given up.

# The nine task-driving writes share one shape: the task's CARD plus the two
# free-text fields reduced to a size and a digest.
# The three card transitions (answer / re-answer / expire) share one shape.
_CARD_RECEIPT_KEYS = {
    "id", "status", "answered_ts", "expired_ts", "answer", "task_id", "step_id",
}

# create_scheduled_message and update_scheduled_message share one shape.
# 🔴 Only ONE of the four custom sets is here: custom_months, the one the
# server RESOLVES. The other three come back exactly as they were sent, so
# echoing them would say nothing. "All four are always on the response" is
# therefore a READ-face convention now — pinned in test_scheduled_messages.py.
_SCHEDULE_RECEIPT_KEYS = {
    "id", "member_id", "label", "body_size_chars", "cadence", "custom_months",
    "day_of_month", "day_of_week", "status", "last_fired_slot",
    "last_fired_ts", "created_ts",
}

# update_role and reset_role share one shape.
_ROLE_DEF_RECEIPT_KEYS = {
    "key", "name", "is_default", "is_seed", "size_chars", "cap_chars", "sha256",
}

_TASK_WRITE_RECEIPT_KEYS = {
    "task_id", "title", "status", "executor_id", "executor_kind", "lock",
    "closed_ts", "duplicate_of", "deps", "progress_done", "progress_total",
    "artifact_count", "description_size_chars", "description_sha256",
}


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _chat_post_receipt(
    ctx: HCtx, r: httpx.Response, peer: str, *, expect_to: str
) -> dict:
    """Pin the post receipt's shape; answer the message from the READ face.

    POST /api/chat answers chatPostReceiptDTO: the server-minted id and
    timestamp, plus the attachment list the server resolved. The sentence the
    caller just sent does not ride home any more, so `from`/`to`/`body` are
    asserted on GET /api/chat instead of being dropped.

    Both routes answer the SAME four keys, `to` included — owner call at
    rc-f1c0fd3cf124 over a draft that split them apart. `to` is the caller's own
    input on /api/chat and the server's own resolution on the task route, and
    the owner's 2026-09-05 rule exempts ids from the no-echo rule in as many
    words, so one field with one meaning is correct on both doors. `expect_to`
    is REQUIRED so every caller states which member it expects rather than
    letting the assertion pass on whatever came back.

    `attachments` is asserted PRESENT and empty rather than allowed to vanish:
    a field that appears only sometimes forces every reader to tell "this post
    carried no files" apart from "this server does not report files", which are
    answers to two different questions.
    """
    d = r.json()
    assert set(d) == {"id", "ts", "to", "attachments"}, d
    assert d["to"] == expect_to, d
    assert d["attachments"] == [], d
    assert d["id"] and d["ts"] > 0, d
    msgs = ctx.client.get(
        f"/api/chat?with={peer}&limit=-1",
        headers={"Authorization": f"Bearer {ctx.owner_token}"},
    )
    assert msgs.status_code == 200, f"{msgs.status_code} {msgs.text}"
    posted = {m["id"]: m for m in msgs.json()["messages"]}.get(d["id"])
    assert posted, f"the posted message {d['id']} is not on the chat read face"
    return posted


def _check_chat_post(ctx: HCtx, r: httpx.Response) -> None:
    posted = _chat_post_receipt(
        ctx, r, ctx.agent.member_id, expect_to=ctx.agent.member_id
    )
    assert posted["from"] == "owner", posted
    assert posted["to"] == ctx.agent.member_id, posted
    assert posted["body"] == "happy ping", posted


def _check_task_message(ctx: HCtx, r: httpx.Response) -> None:
    # expect_to: this route resolves the recipient itself from the task id, so
    # its receipt reports it (owner ruling rc-f1c0fd3cf124). The same value is
    # asserted on the read face below — a handler that REPORTED one recipient
    # and DELIVERED to another passes neither line.
    posted = _chat_post_receipt(
        ctx, r, ctx.agent.member_id, expect_to=ctx.agent.member_id
    )
    assert posted["from"] == "owner", posted
    assert posted["to"] == ctx.agent.member_id, posted
    # The visible body is prefixed with the task's display number, so the
    # executor's message is self-identifying (owner 2026-07-14) — the sentence
    # sent is a SUFFIX of what was stored, not equal to it.
    assert posted["body"].endswith("conf happy task message"), posted
    # The task binding is what makes this route different from plain chat.
    assert posted["meta"]["task_id"], posted
    # task_no IS the id (T-5291), so the prefix is computable from the binding.
    # The prefix NAMES the kind (「[TaskID=…]」, owner 2026-09-08
    # rc-379631993586) — a bare 「[T-1]」 asks the reader to already know what
    # a T- means, and that reader is an AI member with no document teaching it.
    assert posted["body"].startswith(f"[TaskID={posted['meta']['task_id']}] "), posted


def _check_card_opened(ctx: HCtx, r: httpx.Response) -> None:
    """create answers replyCardCreateReceiptDTO — the two ids and the resolved
    attachment list, never the card. The card's opening state is asserted on
    GET /api/reply-cards/{id}, which is where a card has always been readable.
    `attachments` present-and-empty for the same reason as on the chat post."""
    d = r.json()
    assert set(d) == {"id", "chat_message_id", "created_ts", "attachments", "hold_note", "external_link"}, d
    assert d["attachments"] == [], d
    assert d["chat_message_id"], d
    g = ctx.client.get(
        f"/api/reply-cards/{d['id']}",
        headers={"Authorization": f"Bearer {ctx.owner_token}"},
    )
    assert g.status_code == 200, f"{g.status_code} {g.text}"
    card = g.json()
    assert card["status"] == "waiting", card
    assert card["answer"] is None, card
    assert card["answered_ts"] is None, card
    assert card["chat_message_id"] == d["chat_message_id"], (card, d)


def _check_global_context_written(ctx: HCtx, r: httpx.Response) -> None:
    d = r.json()
    assert set(d) == {"is_default", "size_chars", "sha256"}, d
    assert d["is_default"] is False, d
    g = ctx.client.get(
        "/api/global-context",
        headers={"Authorization": f"Bearer {ctx.owner_token}"},
    )
    assert g.status_code == 200, f"{g.status_code} {g.text}"
    served = g.json()
    assert served["text"] == "conformance happy user-custom block", served
    # The receipt describes THAT document — it is read back from the same fold.
    assert d["size_chars"] == len(served["text"]), (d, served["text"])
    assert d["sha256"] == _sha(served["text"]), d


def _check_global_context_reset(ctx: HCtx, r: httpx.Response) -> None:
    d = r.json()
    assert set(d) == {"is_default", "size_chars", "sha256"}, d
    assert d["is_default"] is True, d
    g = ctx.client.get(
        "/api/global-context",
        headers={"Authorization": f"Bearer {ctx.owner_token}"},
    )
    assert g.status_code == 200, f"{g.status_code} {g.text}"
    served = g.json()
    assert served["is_default"] is True, served
    assert d["size_chars"] == len(served["text"]), (d, served["text"])
    assert d["sha256"] == _sha(served["text"]), d


_HAPPY_INSIGHT_DOC = "conformance happy insight doc"


def _check_insight_written(ctx: HCtx, r: httpx.Response) -> None:
    d = r.json()
    assert set(d) == {
        "role_key", "is_default", "has_seed", "size_chars", "cap_chars", "sha256"
    }, d
    assert d["role_key"] == "assistant", d
    # The write flips is_default off. Since T-e1e3 a role MAY have a factory
    # seed behind it, so this flip is what distinguishes authored text from
    # shipped text — it is no longer interchangeable with "the doc is
    # non-empty".
    assert d["is_default"] is False, d
    # T-6501: has_seed asks whether seeds/insight_assistant.md SHIPS, which no
    # write in this suite can change, and it is the field the cockpit gates the
    # reset row on.
    assert d["has_seed"] is True, d
    assert d["size_chars"] == len(_HAPPY_INSIGHT_DOC), d
    assert d["sha256"] == _sha(_HAPPY_INSIGHT_DOC), d
    assert d["cap_chars"] >= d["size_chars"], d
    g = ctx.client.get(
        "/api/insight/assistant",
        headers={"Authorization": f"Bearer {ctx.owner_token}"},
    )
    assert g.status_code == 200, f"{g.status_code} {g.text}"
    assert g.json()["text"] == _HAPPY_INSIGHT_DOC, g.text


def _check_scheduled_created(ctx: HCtx, r: httpx.Response) -> None:
    """The create answers scheduledMessageReceiptDTO.

    🔴 The four custom sets are NOT all on this shape any more: only
    ``custom_months`` is, because it is the one the server RESOLVES; the other
    three come back exactly as they were sent. The "all four are always on the
    response" convention therefore now binds the READ face only — it is
    asserted there in test_scheduled_messages.py, not weakened away.

    🔴 The statements below are separate ``assert`` lines, not one ``and``
    chain. The old chain put ``timezone`` (which this receipt does not carry)
    in front of ``last_fired_slot``, so the last_fired_slot claim — that a new
    schedule does not fire the slot it was born after — was never reached and
    never ran. It is the whole reason this row has a check.
    """
    d = r.json()
    assert set(d) == {
        "id", "member_id", "label", "body_size_chars", "cadence",
        "custom_months", "day_of_month", "day_of_week", "status",
        "last_fired_slot", "last_fired_ts", "created_ts",
    }, d
    assert d["status"] == "enabled", d
    assert d["id"].startswith("sch-"), d
    assert d["member_id"] == ctx.agent.member_id, d
    assert d["label"] == "conf happy create", d
    assert d["body_size_chars"] == len("conformance scheduled create"), d
    # last_fired_slot is seeded at creation, which is the wire-visible form of
    # "a new schedule does not fire the slot it was born after". An empty
    # cursor here would mean the next tick delivers immediately. The suffix
    # also carries the hour and the zone the create was given, which is how
    # this row still pins a timezone the receipt no longer names as a field.
    assert d["last_fired_slot"].endswith("T09:00+08:00"), d
    # The zone itself is stored, so it is asserted where it is now readable.
    lst = ctx.client.get(
        f"/api/members/{ctx.agent.member_id}/scheduled-messages",
        headers={"Authorization": f"Bearer {ctx.owner_token}"},
    )
    assert lst.status_code == 200, f"{lst.status_code} {lst.text}"
    row = next((x for x in lst.json() if x["id"] == d["id"]), None)
    assert row is not None, lst.text
    assert row["timezone"] == "Asia/Taipei", row
    assert row["hour"] == 9 and row["minute"] == 0, row


# The note the "POST …/steps/{step_id}/note" row writes. Named because the
# check now has to state its length and its digest, and two copies of the same
# string in a check that compares them is not a check.
_HAPPY_STEP_NOTE_ROW = "conf happy note — 做到哪、下一步接什麼"


def _check_task_created(ctx: HCtx, r: httpx.Response) -> None:
    d = r.json()
    assert set(d) == {
        "task_id", "executor_kind", "executor_id", "deduped"
    }, d
    assert d["deduped"] is False, d
    # `task_no` is NOT in that set, and its absence is the assertion. TaskNo is
    # the identity function since T-5291, so the field repeated `task_id` byte
    # for byte; the sibling task writes had already dropped it for that reason
    # and the owner removed it here at rc-f1c0fd3cf124. Key-set EQUALITY is what
    # makes this a guard: adding it back turns this line red.
    # The executor pair is the placement the SERVER chose, which is why it rides
    # a write that echoes nothing else — see the read-face check below, which
    # proves the receipt reports the placement that was actually stored.
    assert d["executor_kind"] == "staff", d
    assert d["executor_id"] == ctx.agent.member_id, d
    # The task the create opened is asserted on the read face, because the
    # create no longer serves it: a route that minted an id and stored nothing,
    # or stored it against the wrong executor, cannot pass this.
    g = ctx.client.get(
        f"/api/tasks/{d['task_id']}",
        headers={"Authorization": f"Bearer {ctx.agent.token}"},
    )
    assert g.status_code == 200, f"{g.status_code} {g.text}"
    task = g.json()
    assert task["status"] == "not_started", task
    assert task["executor_id"] == ctx.agent.member_id, task
    assert task["task_no"] == task["id"] == d["task_id"], task


def _check_manual_minted(ctx: HCtx, r: httpx.Response) -> None:
    """T-fa76 mint path: the caller sends display_name only and the server
    mints the tm- key. The receipt names the manual and the documents THIS
    call wrote — it wrote neither, so both optional triples are absent."""
    d = r.json()
    assert set(d) == {"type_key", "updated_ts", "is_default", "is_seed"}, d
    assert (d["is_default"], d["is_seed"]) == (False, False), d
    assert d["type_key"].startswith("tm-"), d
    assert len(d["type_key"]) == len("tm-") + 12, d
    g = ctx.client.get(
        f"/api/task-manuals/{d['type_key']}",
        headers={"Authorization": f"Bearer {ctx.owner_token}"},
    )
    assert g.status_code == 200, f"{g.status_code} {g.text}"
    manual = g.json()
    assert manual["display_name"].startswith("conf 顯示名 "), manual
    assert manual["fields"] == [], manual
    assert manual["assignee"] == {}, manual


def _check_manual_edited(ctx: HCtx, r: httpx.Response) -> None:
    d = r.json()
    assert set(d) == {"type_key", "updated_ts", "is_default", "is_seed"}, d
    assert (d["is_default"], d["is_seed"]) == (False, False), d
    g = ctx.client.get(
        f"/api/task-manuals/{d['type_key']}",
        headers={"Authorization": f"Bearer {ctx.owner_token}"},
    )
    assert g.status_code == 200, f"{g.status_code} {g.text}"
    manual = g.json()
    assert manual["purpose"] == "conf happy purpose", manual
    assert manual["fields"][0]["is_key"] is True, manual



def _check_manual_reset(ctx: HCtx, r: httpx.Response) -> None:
    """A reset writes the SOP back, so the SOP triple rides the receipt."""
    d = r.json()
    assert set(d) == {"type_key", "updated_ts", "is_default", "is_seed",
                      "sop_md_chars", "sop_md_cap_chars", "sop_md_sha256"}, d
    assert (d["type_key"], d["is_default"], d["is_seed"]) == (
        "builtin-role-design", True, True), d
    g = ctx.client.get(
        "/api/task-manuals/builtin-role-design",
        headers={"Authorization": f"Bearer {ctx.owner_token}"},
    )
    assert g.status_code == 200, f"{g.status_code} {g.text}"
    manual = g.json()
    assert manual["is_default"] is True, manual
    assert len(manual["sop_md"]) == d["sop_md_chars"], manual
    assert manual["assignee"] == {"kind": "staff", "member_id": "mira"}, manual

# ── 傳承 (T-33) ──────────────────────────────────────────────────────────────
_HAPPY_LORE_TITLE = "conf happy lore title"
_HAPPY_LORE_BODY = "conf happy lore body"


def _happy_lore_entry(ctx: HCtx) -> str:
    """A fresh 傳承 entry under the scratch agent ITSELF; returns its id.

    🔴 THIS DOCSTRING USED TO SAY "under the scratch agent's OWN role ... hired
    with its own throwaway role_key", and that was never true of this file: the
    HCtx above is built with role_key="" (see _happy_ctx). Before T-33's third
    position the mismatch showed up as a plain 400 — 「you have no role」 — and
    the docstring is what made that look like a server bug rather than a wrong
    claim about the fixture.

    The writer's own boot document is the scope, and since the 2026-09-07 scope
    collapse (owner, card rc-a43100fd0486 [0]) that is ONE kind for every
    writer: `agent`, keyed by the member id. It used to depend on the writer — a
    roster row with a role_key filed under `role` — and that branch is gone. No
    task fixture is needed.
    """
    r = ctx.client.post(
        "/api/lore",
        json={"title": _HAPPY_LORE_TITLE, "body": _HAPPY_LORE_BODY, "lore_type": "owner_decision"},
        headers=_auth(ctx.agent.token),
    )
    assert r.status_code == 200, f"happy lore failed: {r.status_code} {r.text}"
    return r.json()["id"]


def _check_lore_written(ctx: HCtx, r: httpx.Response) -> None:
    # LoreEntryWriteReceiptDTO (T-33): the write answers a BOUNDED RECEIPT, not
    # the entry. `title`, `body`, `author_id`, `state`, `effective_ts` and
    # `updated_ts` are gone on purpose — they are what the caller just sent, or
    # constants on a fresh write. What is asserted here is what the SERVER
    # decided and the caller could not have known.
    d = r.json()
    assert d["id"].startswith("L-"), d
    assert d["seq"] >= 1, d
    # 🔴 `agent`, AND THIS IS NOW A STATEMENT ABOUT THE ROUTE, not about the
    # fixture. It used to be fixture-dependent: the scratch agent carries
    # role_key="" (_happy_ctx), and a writer WITH a role_key would have answered
    # `role`. The owner collapsed the scopes on 2026-09-07 (card
    # rc-a43100fd0486 [0]), so every writer — staff and outsource — files under
    # its own member id and there is no second arm left for a fixture to select.
    assert d["scope_kind"] == "agent", d
    assert d["scope_key"] == ctx.agent.member_id, d
    # It named no task, so there was nothing about where this landed that the
    # writer could not predict — the explanatory sentence must stay empty.
    assert d["scope_note"] == "", d
    assert d["created_ts"] > 0, d
    # 🔴 THE ECHO IS GONE, asserted as an ABSENCE. A server that went back to
    # answering the whole entry would still satisfy every line above, because
    # every key above is also on LoreEntryDTO.
    assert _HAPPY_LORE_BODY not in r.text, r.text
    assert "author_id" not in d, d


def _check_lore_bumped(_ctx: HCtx, r: httpx.Response) -> None:
    # LoreEntryStateReceiptDTO (T-33) — the same four keys as the state door.
    d = r.json()
    assert d["id"].startswith("L-"), d
    # 提到最新 moves effective_ts and touches nothing else about the state; the
    # entry it bumped was written active moments earlier by _happy_lore_entry.
    assert d["state"] == "active", d
    assert d["effective_ts"] > 0, d
    # updated_ts is stamped by THIS write, so it cannot be behind the bump it
    # is reporting.
    assert d["updated_ts"] >= d["effective_ts"], d
    assert _HAPPY_LORE_BODY not in r.text, r.text


def _check_lore_retired(_ctx: HCtx, r: httpx.Response) -> None:
    d = r.json()
    assert d["state"] == "retired", d
    # `retire_reason` is NOT on the governance receipt: it is what this very
    # request sent. That it was STORED (and cleared on the way back) is pinned
    # by TestSetLoreStateClearsTheReasonOnTheWayBack in the server unit tests,
    # which reads the row rather than the response.
    assert "retire_reason" not in d, d
    assert _HAPPY_LORE_BODY not in r.text, r.text


def _check_lore_list(_ctx: HCtx, r: httpx.Response) -> None:
    d = r.json()
    assert isinstance(d["entries"], list), d
    assert d["limit"] >= 1 and d["offset"] == 0, d
    # The budget fields. This row sends NO scope filter, so the answer must be
    # the honest empty one: a budget belongs to a scope, and a page spanning
    # several has no single one to report. Asserting the empty answer here is
    # what makes a server that reports SOME scope's cap for an unfiltered page
    # fail — a wrong cap greys the wrong entries, and wrong ones look exactly
    # like right ones.
    assert d["cap_chars"] == 0, d
    assert d["first_dropped_id"] == "", d
    assert d["used_chars"] == 0, d
    assert d["first_dropped_chars"] == 0, d
    # [] and never null: a client iterates it without a guard.
    assert d["budget_segments"] == [], d


_HAPPY_LORE_EDITED_TITLE = "conf happy lore edited"


def _check_lore_edited(ctx: HCtx, r: httpx.Response) -> None:
    # LoreEntryEditReceiptDTO: the id and the server's stamp, not the text sent.
    d = r.json()
    assert set(d) == {"id", "updated_ts"}, d
    assert d["id"].startswith("L-"), d
    g = ctx.client.get(
        "/api/lore",
        params={"entry_id": d["id"]},
        headers=_auth(ctx.owner_token),
    )
    assert g.status_code == 200, (g.status_code, g.text)
    (row,) = g.json()["entries"]
    assert row["title"] == _HAPPY_LORE_EDITED_TITLE, row
    assert row["body"] == _HAPPY_LORE_BODY, row
    assert row["lore_type"] == "owner_decision", row
    # An edit keeps the entry's place: effective_ts stays at the write.
    assert row["effective_ts"] == row["created_ts"], row
    assert row["state"] == "active", row
    assert row["scope_kind"] == "agent" and row["scope_key"] == ctx.agent.member_id, row
    assert row["updated_ts"] == d["updated_ts"] >= row["created_ts"], row


def _check_lore_budgets(ctx: HCtx, r: httpx.Response) -> None:
    targets = r.json()["targets"]
    keys = {"scope_kind", "scope_key", "cap_chars", "used_chars", "entry_count", "dropped_count"}
    assert all(set(t) == keys for t in targets), targets
    assert targets[0]["scope_kind"] == "everyone" and targets[0]["scope_key"] == "", targets
    assert any(
        t["scope_kind"] == "agent" and t["scope_key"] == ctx.agent.member_id for t in targets
    ), targets
    assert any(t["scope_kind"] == "manual" for t in targets), targets


def _check_lore_scope_moved(ctx: HCtx, r: httpx.Response) -> None:
    # LoreEntryScopeReceiptDTO (T-236). The entry was written by the scratch
    # agent with no task, so `everyone` keys to "" and nothing else moved.
    d = r.json()
    assert set(d) == {
        "id", "scope_kind", "scope_key", "state", "effective_ts", "updated_ts"
    }, d
    assert d["scope_kind"] == "everyone" and d["scope_key"] == "", d
    assert d["state"] == "active", d
    assert d["updated_ts"] >= d["effective_ts"] > 0, d
    # Read the row back: a receipt that says `everyone` over an unmoved row is
    # the failure a receipt-only check cannot see.
    g = ctx.client.get(
        "/api/lore",
        params={"entry_id": d["id"]},
        headers=_auth(ctx.owner_token),
    )
    assert g.status_code == 200, (g.status_code, g.text)
    (row,) = g.json()["entries"]
    assert row["scope_kind"] == "everyone" and row["scope_key"] == "", row
    assert row["title"] == _HAPPY_LORE_TITLE, row
    # Written by the scratch agent (a roster row) with no task: no manual option.
    assert row["task_type_key"] == "", row
    assert row["scope_options"] == ["agent", "everyone"], row


_HAPPY_SECRET_VALUE = "fake-value-conf-happy"


def _happy_secret(ctx: HCtx) -> str:
    r = ctx.client.post(
        "/api/secrets",
        json={"name": "conf happy secret", "value": _HAPPY_SECRET_VALUE,
              "note": "conformance"},
        headers=_auth(ctx.owner_token),
    )
    assert r.status_code == 200, (r.status_code, r.text)
    return r.json()["id"]


def _check_secret_without_value(_ctx: HCtx, r: httpx.Response) -> None:
    d = r.json()
    assert d["id"].startswith("sec-"), d
    assert "value" not in d, d
    assert _HAPPY_SECRET_VALUE not in r.text, r.text


def _check_secret_list_without_values(_ctx: HCtx, r: httpx.Response) -> None:
    for row in r.json()["secrets"]:
        assert "value" not in row, row
    assert _HAPPY_SECRET_VALUE not in r.text, r.text


def _happy_reveal_body(ctx: HCtx) -> dict[str, Any]:
    return {"ids": [_happy_secret(ctx)]}


def _check_secret_revealed(ctx: HCtx, r: httpx.Response) -> None:
    (row,) = r.json()["secrets"]
    assert row["value"] == _HAPPY_SECRET_VALUE, row
    listing = ctx.client.get("/api/secrets", headers=_auth(ctx.owner_token))
    assert listing.status_code == 200, (listing.status_code, listing.text)
    (listed,) = [s for s in listing.json()["secrets"] if s["id"] == row["id"]]
    assert isinstance(listed["last_accessed_ts"], (int, float)), listed

def _happy_shared_doc(ctx: HCtx, *, versions: int = 0) -> str:
    """A fresh link shared document made by the owner; ``versions`` replaces it
    that many times."""
    r = ctx.client.post(
        "/api/shared-docs",
        json={"kind": "link", "name": "conf happy doc", "url": "https://example.com/doc/0"},
        headers=_auth(ctx.owner_token),
    )
    assert r.status_code == 200, (r.status_code, r.text)
    doc_id = r.json()["id"]
    for n in range(versions):
        r = ctx.client.post(
            f"/api/shared-docs/{doc_id}/replace",
            json={"url": f"https://example.com/doc/{n + 1}"},
            headers=_auth(ctx.owner_token),
        )
        assert r.status_code == 200, (r.status_code, r.text)
    return doc_id


def _happy_shared_doc_restore_path(ctx: HCtx) -> str:
    doc_id = _happy_shared_doc(ctx, versions=1)
    r = ctx.client.get(f"/api/shared-docs/{doc_id}/versions", headers=_auth(ctx.owner_token))
    assert r.status_code == 200, (r.status_code, r.text)
    return f"/api/shared-docs/{doc_id}/versions/{r.json()['versions'][0]['id']}/restore"


def _check_shared_doc_deleted(ctx: HCtx, r: httpx.Response) -> None:
    doc_id = r.json()["id"]
    gone = ctx.client.get(f"/api/shared-docs/{doc_id}", headers=_auth(ctx.owner_token))
    assert gone.status_code == 404, (gone.status_code, gone.text)


HAPPY: dict[str, Happy] = {
    # ── public ───────────────────────────────────────────────────────────────
    "GET /api/health": Happy(identity="none"),
    "GET /api/version": Happy(identity="none", check=_check_version),
    "GET /health": Happy(identity="none"),
    "GET /version": Happy(identity="none", check=_check_version),
    "POST /api/login": Happy(
        identity="none",
        body=lambda _ctx: {"password": os.environ["OC_OWNER_PASSWORD"]},
        check=_check_login,
    ),
    # ── owner second factor (TOTP) ───────────────────────────────────────────
    # enroll is a REAL happy face: it mints an INERT pending secret (nothing is
    # armed until a code proves it), so it neither needs setup nor leaves the
    # shared credential changed.
    #
    # activate / disable are NOT in this table — their positive faces would ARM
    # a factor on the shared install, after which every later login fixture in
    # the run would need a TOTP code. The full ceremony is exercised instead by
    # test_mfa_full_ceremony below, which arms AND disarms inside one test so
    # the install is left exactly as it was found.
    "GET /api/auth/mfa": Happy(check=_check_mfa_state),
    "GET /api/auth/login-protection": Happy(check=_check_login_protection),
    # Turning the flag ON is the precondition for the enrol row below, and is
    # inert on its own — offering the factor arms nothing.
    "POST /api/auth/mfa/offer": Happy(
        body=lambda _ctx: {"offered": True}, check=_check_mfa_offer
    ),
    "GET /api/auth/passkeys": Happy(
        check=lambda _c, r: _expect(r, lambda d: isinstance(d["passkeys"], list)),
    ),
    "GET /api/auth/signing-keys": Happy(check=_check_signing_keys),
    "POST /api/auth/signing-keys/rotate": Happy(check=_check_signing_key_rotated),
    "POST /api/auth/signing-keys/{key_id}/remove": Happy(
        path=_happy_signing_key_remove_path,
        check=_check_signing_key_removed,
    ),
    "POST /api/auth/mfa/enroll": Happy(
        path=_happy_mfa_enroll_path, check=_check_mfa_enroll
    ),
    "GET /install.sh": Happy(
        identity="none",
        path="/install.sh?token=conf-happy-boot-token",
        nonjson="text/plain bootstrap script (lifecycle.md §5), not spec JSON",
        check=_check_install_sh,
    ),
    "GET /install-machine.sh": Happy(
        identity="none",
        nonjson="text/plain install script, not spec JSON",
        check=_check_install_machine_sh,
    ),
    "GET /api/warden/binary": Happy(
        identity="none",
        nonjson="binary artifact download, not spec JSON",
        check=_check_binary,
    ),
    "GET /api/agent/binary": Happy(
        identity="none",
        nonjson="binary artifact download, not spec JSON",
        check=_check_binary,
    ),
    # ── owner credential + settings (B3) ─────────────────────────────────────
    "GET /api/auth/status": Happy(
        identity="none",
        check=lambda _c, r: _expect(
            r,
            lambda d: d["password_set"] is True
            and d["display_language"] in ("", "zh", "en"),
        ),
    ),
    "GET /api/settings": Happy(
        check=lambda _c, r: _expect(
            r, lambda d: d["owner_token_ttl"] > 0 and d["agent_token_ttl"] > 0 and 40 <= d["handover_pct"] <= 90
        ),
    ),
    "GET /api/push/public-key": Happy(
        check=lambda _c, r: _expect(r, lambda d: bool(d["public_key"])),
    ),
    "POST /api/push/subscription": Happy(
        body={
            "endpoint": "https://push.example.test/conformance",
            "keys": {"p256dh": "conformance-p256dh", "auth": "conformance-auth"},
        },
        status=204,
        nonjson="204 subscription save has no response body",
        check=lambda _c, _r: None,
    ),
    "DELETE /api/push/subscription": Happy(
        body={"endpoint": "https://push.example.test/conformance"},
        status=204,
        nonjson="204 subscription deletion has no response body",
        check=lambda _c, _r: None,
    ),
    "PATCH /api/settings": Happy(
        # Patch to the defaults: exercises the write path without steering the
        # shared instance away from its expected knobs.
        body={
            "owner_token_ttl": 86400,
            "agent_token_ttl": 604800,
            "handover_pct": 50,
            "backup_interval_secs": 86400,
            "log_keep_days": 30,
        },
        check=lambda _c, r: _expect(
            r,
            lambda d: d["owner_token_ttl"] == 86400
            and d["agent_token_ttl"] == 604800
            and d["handover_pct"] == 50
            and d["backup_interval_secs"] == 86400
            and d["log_keep_days"] == 30,
        ),
    ),
    "GET /api/release/check": Happy(
        # $OC_RELEASE_SITE_BASE is pinned unroutable (run.sh), so the fresh
        # check deterministically answers the honest degraded verdict: 200
        # {"status":"unknown"} with current_version mirroring /api/version and
        # no fabricated latest tag/link. The reachable-GitHub verdicts are
        # pinned in the server unit tests (update_check_test.go).
        check=lambda _c, r: _expect(
            r,
            lambda d: d["status"] == "unknown"
            and d["current_version"]
            and d["latest_tag"] is None
            and d["release_url"] is None,
        ),
    ),
    # ── infra seams ──────────────────────────────────────────────────────────
    "POST /api/mint": Happy(
        body=lambda ctx: {"member_id": ctx.agent.member_id, "ttl_days": 1},
        check=_check_login,
    ),
    "POST /api/mcp": Happy(
        body={"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
        nonjson="JSON-RPC face (spec/mcp.md), not an OpenAPI response schema",
        check=_check_mcp_tools_list,
    ),
    # ── members ──────────────────────────────────────────────────────────────
    "GET /api/members": Happy(check=_check_member_list),
    "POST /api/members": Happy(
        # role_key is REQUIRED for a staff hire (a role-less staff member is a
        # refused state) and naming it is admin-gated — which this happy face
        # already is, since it runs as the owner.
        body=lambda ctx: {
            "name": f"conf-happy-hire-{uuid.uuid4().hex[:8]}",
            "role_key": ctx.fresh_role(),
        },
        # The minted id is the whole of the news on a hire, and the follow-up
        # read is what proves the row it names actually exists.
        check=_receipt_then_member(_LIFECYCLE_KEYS, lambda _c, d: d["id"]),
    ),
    "GET /api/members/{member_id}": Happy(
        path=lambda ctx: f"/api/members/{ctx.agent.member_id}",
        check=_check_member_read,
    ),
    "GET /api/members/{member_id}/boot-context": Happy(
        path=lambda ctx: f"/api/members/{ctx.agent.member_id}/boot-context",
        check=lambda _ctx, r: _expect(
            r,
            lambda d: set(d) == {"context"}
            and d["context"].endswith("\n")
            and "# Role: " in d["context"],
        ),
    ),
    "PATCH /api/members/{member_id}": Happy(
        path=lambda ctx: f"/api/members/{ctx.fresh_member()}",
        body={"name": "conf-happy-renamed"},
        check=_receipt_then_member(
            _LIFECYCLE_KEYS, lambda _c, d: d["name"] == "conf-happy-renamed"
        ),
    ),
    "PUT /api/members/{member_id}/avatar": Happy(
        path=lambda ctx: f"/api/members/{ctx.agent.member_id}/avatar"
        "?filename=conf-avatar.png&mime=image/png",
        body=_PNG_BYTES,
        check=lambda ctx, r: _expect(
            r,
            lambda d: d["member_id"] == ctx.agent.member_id
            and d["avatar_url"].startswith("/api/chat/attachment/ava-")
            and d["mime"] == "image/png"
            and d["filename"] == "conf-avatar.png",
        ),
    ),
    "DELETE /api/members/{member_id}/avatar": Happy(
        path=_seeded_avatar_delete_path,
        check=_check_avatar_delete,
    ),
    "PUT /api/owner/avatar": Happy(
        path=lambda _ctx: "/api/owner/avatar?filename=conf-owner.png&mime=image/png",
        body=_PNG_BYTES,
        check=_check_owner_avatar_put,
    ),
    "DELETE /api/owner/avatar": Happy(
        path=_seeded_owner_avatar_delete_path,
        check=_check_owner_avatar_delete,
    ),
    "POST /api/members/{member_id}/activate": Happy(
        path=lambda ctx: f"/api/members/{ctx.fresh_member()}/activate",
        body={},
        # activation_pending / last_op_reason are OMITTED when the start landed,
        # so the key set is a ceiling here, not an equality.
        check=_receipt_then_member(
            _ACTIVATE_KEYS, lambda _c, d: d["desired_state"] == "online"
        ),
    ),
    "POST /api/members/{member_id}/relocate": Happy(
        # placement-only 改機器: writes desired_machine_id, NEVER touches
        # desired_state (the activate contrast). The pin must name a REAL
        # machine — this file's own onboarded one. The check still pins BOTH —
        # the pin landed AND desired_state was NOT flipped online — but since
        # T-91 it makes that claim against the member READ rather than against
        # the relocate's own answer, which is now a three-field receipt.
        path=lambda ctx: f"/api/members/{ctx.fresh_member()}/relocate",
        body=lambda ctx: {"machine_id": ctx.machine_id},
        check=_receipt_then_member(
            _RELOCATE_KEYS,
            lambda ctx, d: d["desired_machine_id"] == ctx.machine_id
            and d.get("desired_state") != "online",
        ),
    ),
    "POST /api/members/{member_id}/deactivate": Happy(
        path=lambda ctx: f"/api/members/{ctx.fresh_member()}/deactivate",
        check=_receipt_then_member(
            _LIFECYCLE_KEYS, lambda _c, d: d["desired_state"] == "offline"
        ),
    ),
    "POST /api/members/{member_id}/force-stop": Happy(
        path=lambda ctx: f"/api/members/{ctx.fresh_member()}/force-stop",
        check=_receipt_then_member(_LIFECYCLE_KEYS),
    ),
    "POST /api/members/{member_id}/cost/reset": Happy(
        path=lambda ctx: f"/api/members/{ctx.fresh_member()}/cost/reset",
        check=_check_cost_reset_receipt,
    ),
    "POST /api/accounts/cost/reset": Happy(
        body={"account": "conf-happy-untouched-account"},
        check=_check_account_cost_reset_receipt,
    ),
    "DELETE /api/members/{member_id}": Happy(
        path=lambda ctx: f"/api/members/{ctx.fresh_member()}",
        check=_check_dismiss_receipt,
    ),
    # ── webhooks (M4) — a member's 回呼端點 config CRUD (admin_agent floor since
    # T-5336; the DTO carries the endpoint's plaintext inlet token) ───────────
    "GET /api/members/{member_id}/webhooks": Happy(
        path=lambda ctx: f"/api/members/{_happy_webhook(ctx)[0]}/webhooks",
        check=_nonempty_list,
    ),
    "POST /api/members/{member_id}/webhooks": Happy(
        path=lambda ctx: f"/api/members/{ctx.agent.member_id}/webhooks",
        body=lambda _ctx: {"endpoint_id": f"conf-hook-{uuid.uuid4().hex[:8]}",
                           "purpose": "conf happy create"},
        check=lambda _c, r: _expect(
            r,
            lambda d: d["status"] == "enabled"
            and d["token"]
            and d["endpoint_id"].startswith("conf-hook-"),
        ),
    ),
    "PATCH /api/members/{member_id}/webhooks/{endpoint_id}": Happy(
        path=lambda ctx: "/api/members/{}/webhooks/{}".format(*_happy_webhook(ctx)),
        body={"status": "disabled", "purpose": "conf happy patched"},
        check=lambda _c, r: _expect(
            r,
            lambda d: d["status"] == "disabled"
            and d["purpose"] == "conf happy patched",
        ),
    ),
    "DELETE /api/members/{member_id}/webhooks/{endpoint_id}": Happy(
        path=lambda ctx: "/api/members/{}/webhooks/{}".format(*_happy_webhook(ctx)),
        check=lambda _c, r: _expect(
            r, lambda d: d["endpoint_id"].startswith("conf-hook-")
        ),
    ),
    "GET /api/members/{member_id}/webhooks/{endpoint_id}/requests": Happy(
        path=_happy_webhook_requests_path,
        check=lambda _c, r: _expect(
            r,
            lambda d: len(d) == 1
            and d[0]["outcome"] == "delivered"
            and d[0]["body"] == "conf request-log seed"
            and d[0]["truncated"] is False,
        ),
    ),
    "GET /api/reminders": Happy(
        path=_happy_reminders_path,
        check=lambda _c, r: _expect(r, lambda d: len(d["reminders"]) >= 1),
    ),
    "POST /api/reminders": Happy(
        body=lambda ctx: {
            "body": "conformance reminder created", "remind_ts": 4102444800,
            "member_id": ctx.agent.member_id,
        },
        check=lambda _c, r: _expect(
            r,
            lambda d: d["body"] == "conformance reminder created"
            and d["remind_ts"] == 4102444800
            and d["task_id"] is None,
        ),
    ),
    "PATCH /api/reminders/{reminder_id}": Happy(
        path=lambda ctx: f"/api/reminders/{_happy_reminder(ctx)}",
        body={"remind_ts": 4102448400},
        check=lambda _c, r: _expect(
            r,
            lambda d: d["remind_ts"] == 4102448400
            and d["body"] == "conformance reminder",
        ),
    ),
    "DELETE /api/reminders/{reminder_id}": Happy(
        path=lambda ctx: f"/api/reminders/{_happy_reminder(ctx)}",
        check=lambda _c, r: _expect(
            r, lambda d: d == {"id": d["id"], "deleted": True}
        ),
    ),
    # ── scheduled messages (T-f059) — the clock-driven twin of the webhook
    # CRUD above; same admin_agent floor, no credential on the DTO ────────────
    "GET /api/members/{member_id}/scheduled-messages": Happy(
        path=lambda ctx: (
            f"/api/members/{_happy_scheduled_message(ctx)[0]}/scheduled-messages"
        ),
        check=_nonempty_list,
    ),
    "POST /api/members/{member_id}/scheduled-messages": Happy(
        path=lambda ctx: f"/api/members/{ctx.agent.member_id}/scheduled-messages",
        body=lambda _ctx: {
            "label": "conf happy create",
            "body": "conformance scheduled create",
            "cadence": "daily",
            "hour": 9,
            "minute": 0,
            "timezone": "Asia/Taipei",
        },
        check=_check_scheduled_created,
    ),
    "PATCH /api/members/{member_id}/scheduled-messages/{schedule_id}": Happy(
        path=lambda ctx: "/api/members/{}/scheduled-messages/{}".format(
            *_happy_scheduled_message(ctx)
        ),
        body={"status": "disabled", "label": "conf happy patched"},
        # T-91: the patch answers the same scheduledMessageReceiptDTO as the
        # create. Key-set equality: asserting only that `status` and `label`
        # are present would stay green if the whole schedule came back.
        check=lambda _c, r: _expect(
            r,
            lambda d: set(d) == _SCHEDULE_RECEIPT_KEYS
            and d["status"] == "disabled"
            and d["label"] == "conf happy patched",
        ),
    ),
    "DELETE /api/members/{member_id}/scheduled-messages/{schedule_id}": Happy(
        path=lambda ctx: "/api/members/{}/scheduled-messages/{}".format(
            *_happy_scheduled_message(ctx)
        ),
        # T-91: the delete answers scheduledMessageDeleteReceiptDTO — which
        # schedule, on whose row, and that it is gone. Key-set equality: `id`
        # alone would stay green if the deleted schedule came back whole.
        check=lambda _c, r: _expect(
            r,
            lambda d: set(d) == {"id", "member_id", "deleted"}
            and d["id"].startswith("sch-")
            and d["deleted"] is True,
        ),
    ),
    # T-8b0d: the SAME bounded wake snapshot as /api/resume-summary, for a
    # TARGET member (this file's own scratch agent) instead of the caller.
    # The check pins the control-others contract: identity in the body is
    # the TARGET's id, never the owner caller's — that is the whole point of
    # this row over the caller-locked "GET /api/resume-summary" one above.
    "GET /api/members/{member_id}/resume-summary": Happy(
        path=lambda ctx: f"/api/members/{ctx.agent.member_id}/resume-summary",
        check=lambda ctx, r: _expect(
            r,
            lambda d: d["identity"] == ctx.agent.member_id
            and isinstance(d.get("tasks"), list)
            and isinstance(d.get("overview"), dict),
        ),
    ),
    # ── webhook inlet (M4 §2) — PUBLIC, token-only (?t=); silent 200 for every
    # case so it never leaks endpoint existence. The anonymous face (no token)
    # is the lowest-friction happy probe; the accept/ignore delivery semantics
    # are pinned in the server unit tests (api_webhooks_test.go).
    "POST /in": Happy(
        identity="none",
        check=lambda _c, r: _expect(r, lambda d: d["status"] == "ok"),
    ),
    # ── self-report presence (identity from token — agent reports for ITSELF) ─
    "POST /api/self/waking": Happy(
        identity="agent",
        body={},
        # T-91: the four self-report faces answer selfReportReceiptDTO — who
        # reported and what the station now wants of it. Key-set equality:
        # asserting only that `id` is present would stay green if the whole
        # member came back, because a member carries an id too.
        check=lambda ctx, r: _expect(
            r,
            lambda d: set(d) == {
                "id", "desired_state", "refocus_op", "refocus_deadline"
            }
            and d["id"] == ctx.agent.member_id,
        ),
    ),
    "POST /api/self/stopping": Happy(
        identity="agent",
        body={},
        # T-91: the four self-report faces answer selfReportReceiptDTO — who
        # reported and what the station now wants of it. Key-set equality:
        # asserting only that `id` is present would stay green if the whole
        # member came back, because a member carries an id too.
        check=lambda ctx, r: _expect(
            r,
            lambda d: set(d) == {
                "id", "desired_state", "refocus_op", "refocus_deadline"
            }
            and d["id"] == ctx.agent.member_id,
        ),
    ),
    "POST /api/self/stopped": Happy(
        identity="agent",
        body={},
        # T-91: the four self-report faces answer selfReportReceiptDTO — who
        # reported and what the station now wants of it. Key-set equality:
        # asserting only that `id` is present would stay green if the whole
        # member came back, because a member carries an id too.
        #
        # 🔴 THIS FACE CARRIES ONE MORE KEY THAN THE OTHER THREE (T-102), and
        # that asymmetry is the point rather than an oversight: `stop_effect`
        # names which of report_stopped's four outcomes this call had, and the
        # other three faces are not stop reports, so they have no effect to
        # name and must NOT grow the key. Both halves are asserted — this entry
        # requires it present, the waking/stopping entries above require it
        # absent by their own key-set equality.
        #
        # The VALUE is checked against the CLOSED ENUM rather than one member of
        # it, deliberately, and the reason is a property of this suite: the agent
        # identity is a session-scoped fixture that earlier files in the run have
        # already driven through this same route, so WHICH cell this particular
        # call lands in is a function of collection order, not of the contract.
        # Pinning one value here would be pinning pytest's file ordering.
        #
        # What this suite is the authority for is the WIRE — the field is
        # present, on this face, and never carries a value outside the four. The
        # cell-by-cell mapping (which internal outcome yields which value) is
        # pinned where the state can actually be set up: the server unit tests in
        # stop_effect_receipt_t102_test.go drive all four arms and were checked
        # against mutants.
        check=lambda ctx, r: _expect(
            r,
            lambda d: set(d) == {
                "id", "desired_state", "refocus_op", "refocus_deadline",
                "stop_effect",
            }
            and d["id"] == ctx.agent.member_id
            and d["stop_effect"] in {
                "collected", "latched_for_collect", "recorded_only",
                "already_reported",
            },
        ),
    ),
    # ── chat ─────────────────────────────────────────────────────────────────
    "POST /api/chat": Happy(
        body=lambda ctx: {"to": ctx.agent.member_id, "body": "happy ping"},
        check=_check_chat_post,
    ),
    "GET /api/chat": Happy(
        path=_seeded_chat_path("/api/chat"), check=_nonempty_chat_page
    ),
    "GET /api/chat/attachment/{attachment_id}": Happy(
        path=lambda ctx: f"/api/chat/attachment/{ctx.attachment()[0]}",
        nonjson="raw attachment bytes, not spec JSON",
        check=_check_attachment_roundtrip,
    ),
    "GET /api/chat/attachments/{attachment_id}/share-link": Happy(
        path=lambda ctx: f"/api/chat/attachments/{ctx.attachment()[0]}/share-link",
        check=_check_share_link_shape,
    ),
    "GET /api/chat/attachments": Happy(
        path=_seeded_chat_path("/api/chat/attachments"), check=_nonempty_list
    ),
    "GET /api/diff": Happy(path=_diff_pair_path, check=_check_diff_pair),
    "GET /api/diff/share-link": Happy(
        path=lambda ctx: _diff_pair_path(ctx).replace("/api/diff?", "/api/diff/share-link?", 1),
        check=_check_diff_share_link,
    ),
    "POST /api/chat/attachments": Happy(
        identity="agent",
        path="/api/chat/attachments?filename=conf-upload.png",
        body=_PNG_BYTES,
        check=_check_upload_ref,
    ),
    # T-133: answers a bounded receipt instead of the READ surface. `advanced`
    # is the field that did not exist before — a stale report is a 200 that
    # changed nothing, and the echoed watermark looked identical either way.
    "POST /api/chat/mark-read": Happy(
        body=lambda ctx: {"peer": ctx.agent.member_id, "last_read_ts": 1.0},
        check=lambda ctx, r: _expect(
            r,
            lambda d: d["peer_id"] == ctx.agent.member_id
            and d["last_read_ts"] == 1.0
            and d["advanced"] is True
            and "reader_id" not in d,
        ),
    ),
    "GET /api/chat/reads": Happy(),
    "GET /api/chat/groups": Happy(
        check=lambda _c, r: _expect(r, lambda d: isinstance(d["groups"], list)),
    ),
    "GET /api/chat/suggested-replies": Happy(
        check=lambda _c, r: _expect(r, lambda d: isinstance(d["lists"], list)),
    ),
    "PUT /api/chat/suggested-replies/{member_id}": Happy(
        path="/api/chat/suggested-replies/mira",
        body={"replies": ["  conf happy  "]},
        check=lambda _c, r: _expect(
            r, lambda d: d == {"member_id": "mira", "replies": ["conf happy"]}),
    ),
    "PUT /api/chat/groups": Happy(
        body={"groups": [{"id": None, "tab": "staff", "name": "conf happy",
                          "member_ids": ["mira"], "task_type_keys": []}]},
        check=lambda _c, r: _expect(
            r,
            lambda d: len(d["groups"]) == 1
            and d["groups"][0]["id"].startswith("cg-")
            and {k: v for k, v in d["groups"][0].items() if k != "id"}
            == {"tab": "staff", "name": "conf happy", "member_ids": ["mira"],
                "task_type_keys": []},
        ),
    ),
    "DELETE /api/chat/{message_id}": Happy(
        path=_happy_chat_delete_path,
        check=lambda ctx, r: _expect(
            r,
            lambda d: d["from"] == "owner"
            and d["to"] == ctx.agent.member_id
            and d["body"] == "conf happy delete"
            and d["deleted_ts"] > 0
            and "deleted_ts" not in d["meta"],
        ),
    ),
    "GET /api/chat/unread-count": Happy(
        check=lambda _c, r: _expect(r, lambda d: isinstance(d["unread"], int)),
    ),
    # ── reply cards ──────────────────────────────────────────────────────────
    "POST /api/reply-cards": Happy(
        identity="agent",
        body={"kind": "action", "summary": "conf happy open card",
              "options": [{"text": "done, continue"}], "linked_task": None},
        check=_check_card_opened,
    ),
    "GET /api/reply-cards": Happy(
        path=_seeded_reply_cards_path, check=_nonempty_list
    ),
    "GET /api/reply-cards/count": Happy(
        check=lambda _c, r: _expect(r, lambda d: d["waiting"] >= 1),
    ),
    "GET /api/reply-cards/{card_id}": Happy(
        path=lambda ctx: f"/api/reply-cards/{_happy_card(ctx)}",
        check=lambda ctx, r: _expect(
            r, lambda d: d["from"] == ctx.agent.member_id
        ),
    ),
    "POST /api/reply-cards/{card_id}/answer": Happy(
        path=lambda ctx: f"/api/reply-cards/{_happy_card(ctx)}/answer",
        body={"option_idxs": [0]},
        # T-91: the three card TRANSITIONS answer replyCardReceiptDTO — the
        # state the card is now in, not the card. Key-set equality: asserting
        # only that `status` is present would stay green if the whole card came
        # back, because a card carries a status too.
        check=lambda _c, r: _expect(
            r,
            lambda d: set(d) == _CARD_RECEIPT_KEYS
            and d["status"] == "answered"
            and d["answer"]["option_idxs"] == [0]
            and d["answered_ts"],
        ),
    ),
    "PUT /api/reply-cards/{card_id}/answer": Happy(
        path=lambda ctx: f"/api/reply-cards/{_happy_answered_card(ctx)}/answer",
        body={"text": "conf happy revised"},
        check=lambda _c, r: _expect(
            r,
            lambda d: set(d) == _CARD_RECEIPT_KEYS
            and d["status"] == "answered"
            and d["answer"]["text"] == "conf happy revised"
            and d["answer"]["option_idxs"] is None,
        ),
    ),
    "POST /api/reply-cards/{card_id}/secret": Happy(
        path=lambda ctx: f"/api/reply-cards/{_happy_secret_card(ctx)}/secret",
        body={"value": "dummy-aaaaaaaaaaaa"},
        check=lambda _c, r: _expect(
            r,
            lambda d: set(d) == _CARD_RECEIPT_KEYS
            and d["status"] == "answered"
            and d["answered_ts"]
            and d["answer"]["text"] == ""
            and "dummy-aaaaaaaaaaaa" not in r.text,
        ),
    ),
    "POST /api/reply-cards/{card_id}/external": Happy(
        path=lambda ctx: f"/api/reply-cards/{_happy_ordinary_card(ctx)}/external",
        body={"waiting_for": "Mailed to Amy"},
        check=lambda _c, r: _expect(
            r,
            lambda d: set(d) == {"id", "link"}
            and d["link"].startswith("https://studio.example.com/ask#"),
        ),
    ),
    "PATCH /api/reply-cards/{card_id}/external": Happy(
        path=lambda ctx: f"/api/reply-cards/{_happy_external_card(ctx)[0]}/external",
        body={"waiting_for": "Mailed to Bo"},
        check=lambda _c, r: _expect(
            r,
            lambda d: set(d) == {"id", "link"}
            and d["link"].startswith("https://studio.example.com/ask#"),
        ),
    ),
    "DELETE /api/reply-cards/{card_id}/external": Happy(
        path=lambda ctx: f"/api/reply-cards/{_happy_external_card(ctx)[0]}/external",
        check=lambda _c, r: _expect(
            r, lambda d: set(d) == _CARD_RECEIPT_KEYS and d["status"] == "waiting"
        ),
    ),
    "DELETE /api/reply-cards/{card_id}/external-link": Happy(
        path=lambda ctx: f"/api/reply-cards/{_happy_external_confirmed(ctx)}/external-link",
        check=lambda _c, r: _expect(
            r, lambda d: set(d) == _CARD_RECEIPT_KEYS and d["status"] == "answered"
        ),
    ),
    "POST /api/reply-cards/{card_id}/external-answer/confirm": Happy(
        path=lambda ctx: f"/api/reply-cards/{_happy_external_review(ctx)}/external-answer/confirm",
        # Read after the path, which gives the card its answer.
        body=lambda ctx: {"answered_ts": ctx._external_answered_ts},
        check=lambda _c, r: _expect(
            r,
            lambda d: set(d) == _CARD_RECEIPT_KEYS
            and d["status"] == "answered"
            and d["answered_ts"]
            and d["answer"] is None,
        ),
    ),
    "POST /api/reply-cards/{card_id}/external-answer/secret/reveal": Happy(
        path=lambda ctx: f"/api/reply-cards/{_happy_external_secret_review(ctx)}/external-answer/secret/reveal",
        check=lambda _c, r: _expect(r, lambda d: d == {"value": "dummy-aaaaaaaaaaaa"}),
    ),
    "PUT /api/external-base-url": Happy(
        path="/api/external-base-url",
        body={"base_url": "https://studio.example.com"},
        check=lambda _c, r: _expect(r, lambda d: d == {"base_url": "https://studio.example.com"}),
    ),
    "GET /api/external-cards/{token}": Happy(
        identity="none",
        path=lambda ctx: f"/api/external-cards/{_happy_external_card(ctx)[1]}",
        check=lambda _c, r: _expect(
            r,
            lambda d: d["state"] == "open"
            and d["summary"] == "conf happy external card"
            and d["external_answer"] is None
            and d["look"]["custom_themes"] == []
            and "Amy" not in r.text,
        ),
    ),
    "GET /api/external-cards/{token}/attachments/{attachment_id}": Happy(
        identity="none",
        path=_happy_external_attachment_path,
        nonjson="attachment bytes, not spec JSON",
        check=_check_external_attachment,
    ),
    "GET /api/external-cards/{token}/backgrounds/{index}": Happy(
        identity="none",
        path=_happy_external_background_path,
        nonjson="image bytes, not spec JSON",
        check=_check_external_background,
    ),
    "POST /api/external-cards/{token}/answer": Happy(
        identity="none",
        path=lambda ctx: f"/api/external-cards/{_happy_external_card(ctx)[1]}/answer",
        body={"option_idxs": [1]},
        check=lambda _c, r: _expect(
            r, lambda d: d["state"] == "review" and d["external_answer"]["option_idxs"] == [1]
        ),
    ),
    "POST /api/external-cards/{token}/secret": Happy(
        identity="none",
        path=lambda ctx: f"/api/external-cards/{_happy_external_card(ctx, secret=True)[1]}/secret",
        body={"value": "dummy-aaaaaaaaaaaa"},
        check=lambda _c, r: _expect(
            r,
            lambda d: d["state"] == "review"
            and d["external_answer"]["secret_provided"] is True
            and "dummy" not in r.text,
        ),
    ),
    "PUT /api/reply-cards/{card_id}/snooze": Happy(
        path=lambda ctx: f"/api/reply-cards/{_happy_card(ctx)}/snooze",
        body={"snoozed_until_ts": None},
        check=lambda _c, r: _expect(
            r, lambda d: set(d) == {"id", "snoozed_until_ts"} and d["snoozed_until_ts"] is None
        ),
    ),
    "POST /api/reply-cards/{card_id}/expire": Happy(
        path=lambda ctx: f"/api/reply-cards/{_happy_card(ctx)}/expire",
        check=lambda _c, r: _expect(
            r,
            lambda d: set(d) == _CARD_RECEIPT_KEYS
            and d["status"] == "expired"
            and d["expired_ts"]
            and d["answer"] is None
            and d["answered_ts"] is None,
        ),
    ),
    # ── telemetry / monitoring ───────────────────────────────────────────────
    # T-133: the answer is a bounded receipt, not the gauge echoed back. The
    # assertion moved onto what the receipt is FOR — the attribution the body
    # cannot carry (this route takes no agent_id; the gauge is filed under the
    # verified sub) and the server's own stamp.
    "POST /api/agent/context": Happy(
        identity="agent",
        body={"context_pct": 42},
        check=lambda ctx, r: _expect(
            r,
            lambda d: d["agent_id"] == ctx.agent.member_id
            and isinstance(d["ts"], (int, float))
            and d["ts"] > 0
            and "context_pct" not in d,
        ),
    ),
    "POST /api/agent/activity": Happy(
        identity="agent",
        body={
            "busy": True,
            "busy_since": 1000,
            "subagents": [{"id": "a-1", "name": "Explore", "started_ts": 1001}],
            "waits": [
                {"kind": "schedule", "description": "check CI", "next_ts": 2000, "recurring": True}
            ],
        },
        check=lambda ctx, r: _expect(
            r,
            lambda d: set(d) == {"agent_id", "ts"}
            and d["agent_id"] == ctx.agent.member_id
            and isinstance(d["ts"], (int, float))
            and d["ts"] > 0,
        ),
    ),
    # T-133: same reshape as the context gauge above. The old answer echoed the
    # whole merged entry (17 fields); the receipt keeps the attribution the
    # server DECIDED — machine comes from the token claim first — plus its stamp.
    "POST /api/monitoring/telemetry": Happy(
        identity="agent",
        body={"rate_limits": {"primary_used_pct": 1}},
        check=lambda ctx, r: _expect(
            r,
            lambda d: d["agent_id"] == ctx.agent.member_id
            and isinstance(d["ts"], (int, float))
            and d["ts"] > 0
            and "rate_limits" not in d,
        ),
    ),
    "GET /api/monitoring": Happy(),
    # T-da06. The conformance server is a fresh workdir: no SCHEDULED backup has
    # landed, so the honest answer is `unknown`. Asserting membership of the
    # closed vocabulary would be tautological (the server can emit nothing else)
    # — the assertion that carries weight is that a studio with no retreat point
    # does NOT read healthy, which is the entire defect this ticket removed.
    "GET /api/backup-health": Happy(
        check=lambda _c, r: _expect(
            r,
            lambda d: d["status"] == "unknown"
            and d["stale_after_secs"] == 172800,
        ),
    ),
    # ── display-name overlays ────────────────────────────────────────────────
    "PATCH /api/accounts/{account_id}": Happy(
        path="/api/accounts/conf-happy-account",
        body={"display_name": "Conf Happy Account"},
        check=lambda _c, r: _expect(
            r, lambda d: d["display_name"] == "Conf Happy Account"
        ),
    ),
    "PATCH /api/machines/{machine_id}": Happy(
        path=lambda ctx: f"/api/machines/{ctx.machine_id}",
        body={"display_name": "Conf Happy Machine"},
        check=lambda _c, r: _expect(
            r, lambda d: d["display_name"] == "Conf Happy Machine"
        ),
    ),
    # ── machines ─────────────────────────────────────────────────────────────
    "GET /api/machines": Happy(check=_nonempty_list),
    "POST /api/machines": Happy(
        body=lambda _ctx: {
            "display_name": f"conf-happy-machine-{uuid.uuid4().hex[:8]}"
        },
        check=lambda _c, r: _expect(
            r,
            lambda d: d["machine_id"]
            and d["claim_code"]
            and d["claim_expires_in"] == 600
            and f"/install.sh?code={d['claim_code']}" in d["boot_command"]
            and d["token"] not in d["boot_command"],
        ),
    ),
    # The one number a warden polls to decide when to replace its own
    # credential. The check is an EQUALITY against the settings face rather than
    # a range: both are the same org setting, and this endpoint's only job is to
    # carry it across the wire, so a value that merely looks plausible (any
    # number in the accepted band does) would pass a range check while the fleet
    # renewed on a stale copy.
    "GET /api/machines/credential-policy": Happy(
        check=_check_credential_policy_matches_settings
    ),
    "GET /api/machines/{machine_id}/boot-command": Happy(
        path=lambda ctx: f"/api/machines/{ctx.machine_id}/boot-command",
        check=lambda _c, r: _expect(
            r,
            lambda d: d["claim_code"]
            and d["claim_expires_in"] == 600
            and f"/install.sh?code={d['claim_code']}" in d["boot_command"]
            and d["token"] not in d["boot_command"],
        ),
    ),
    "POST /api/machines/claim": Happy(
        identity="none",
        body=lambda ctx: {"code": _onboard_claim(ctx)["claim_code"]},
        check=_check_claim_token_authenticates,
    ),
    # The RFC 8032 test-vector Ed25519 public key (a published constant).
    "POST /api/channel/browser-key": Happy(
        body={
            "public_key": "MCowBQYDK2VwAyEA11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=",
            "label": "conformance",
        },
        check=lambda _c, r: _expect(
            r,
            lambda d: d["status"] == "active"
            and d["key_id"].startswith("ck-")
            and d["server_fingerprint"]
            == hashlib.sha256(base64.b64decode(d["server_public_key"])).hexdigest(),
        ),
    ),
    "POST /api/channel/migration/ask-assistant": Happy(
        check=lambda _c, r: _expect(
            r, lambda d: d["outcome"] in ("sent", "already_sent", "not_needed")
        ),
    ),
    "POST /api/machines/{member_id}/uninstall": Happy(
        path=lambda ctx: f"/api/machines/{ctx.machine_id}/uninstall",
    ),
    "POST /api/machines/{member_id}/upgrade": Happy(
        # The scratch machine's warden is OFFLINE → nothing to command:
        # honest dispatched=false, no durable write (fire-and-forget verb).
        path=lambda ctx: f"/api/machines/{ctx.machine_id}/upgrade",
        check=lambda ctx, r: _expect(
            r,
            lambda d: d["member_id"] == ctx.machine_id
            and d["machine_id"] == ctx.machine_id
            and d["dispatched"] is False,
        ),
    ),
    "DELETE /api/machines/{member_id}": Happy(
        path=lambda ctx: f"/api/machines/{ctx.fresh_machine()}",
    ),
    # ── global context / roles / bootstrap ───────────────────────────────────
    # ── document history (T-7d33) ───────────────────────────────────────────
    "GET /api/document-history/{kind}/{key}": Happy(
        path="/api/document-history/global_context/global",
    ),
    "GET /api/document-history/{kind}/{key}/seed": Happy(
        path="/api/document-history/global_context/global/seed",
        # The user-custom block's default IS the empty document, and the reader
        # that compares against it needs the field NAME present (an absent key
        # and an empty string are different documents to a diff).
        check=lambda _c, r: _expect(
            r,
            lambda d: d["kind"] == "global_context"
            and d["key"] == "global"
            and d["content"]["text"] == ""
            and d["content"]["tombstoned"] == "true",
        ),
    ),
    # The BODY of one named revision (T-1170). It reuses the same seeded
    # revision the restore row aims at, so the row exercises a version that
    # REALLY EXISTS rather than a 404 dressed up as coverage — and it asserts
    # the text, which is the whole point of the route: the listing above no
    # longer carries any.
    "GET /api/document-history/{kind}/{key}/{id}": Happy(
        path=_happy_document_version,
        check=lambda _c, r: _expect(
            r,
            lambda d: d["kind"] == "global_context"
            and d["key"] == "global"
            and d["content"]["text"] == "conformance happy history v1",
        ),
    ),
    "POST /api/document-history/{kind}/{key}/{id}/restore": Happy(
        path=_happy_restorable_revision,
        check=lambda _c, r: _expect(r, lambda d: d["id"] and d["content"]),
    ),
    "GET /api/global-context": Happy(),
    "POST /api/global-context": Happy(
        body={"text": "conformance happy user-custom block"},
        check=_check_global_context_written,
    ),
    "POST /api/global-context/reset": Happy(
        check=_check_global_context_reset,
    ),
    # ── the boot context's other two blocks, editable since T-791e ───────────
    # The reset rows run against a block the replace rows may or may not have
    # edited first: reset is idempotent and replace is a whole document, so
    # neither row depends on the other's order.
    "GET /api/system-interaction": Happy(
        check=lambda _c, r: _boot_doc_read("system_interaction", "global")(_c, r)
    ),
    "POST /api/system-interaction": Happy(
        body=_boot_doc_body, check=_boot_doc_written(
            "system_interaction", "global", "/api/system-interaction"
        )
    ),
    "POST /api/system-interaction/reset": Happy(
        check=_boot_doc_reset("/api/system-interaction")
    ),
    "GET /api/boot-sequence/{runtime_key}": Happy(
        path="/api/boot-sequence/claude",
        check=lambda _c, r: _boot_doc_read("boot_sequence", "claude")(_c, r),
    ),
    "POST /api/boot-sequence/{runtime_key}": Happy(
        path="/api/boot-sequence/codex",
        body=_boot_doc_body,
        check=_boot_doc_written(
            "boot_sequence", "codex", "/api/boot-sequence/codex"
        ),
    ),
    "POST /api/boot-sequence/{runtime_key}/reset": Happy(
        path="/api/boot-sequence/codex/reset",
        check=_boot_doc_reset("/api/boot-sequence/codex"),
    ),
    # ── 〈停止〉, the fourth owner-editable global document (T-c9c0) ──────────
    # A singleton keyed `global`, so it takes the system-interaction shape
    # rather than the boot-sequence one: no runtime on the path.
    "GET /api/offboard": Happy(
        check=lambda _c, r: _boot_doc_read("offboard", "global")(_c, r)
    ),
    "POST /api/offboard": Happy(
        body=_boot_doc_body, check=_boot_doc_written("offboard", "global", "/api/offboard")
    ),
    "POST /api/offboard/reset": Happy(check=_boot_doc_reset("/api/offboard")),
    # ── the GENERIC face of all of the above, plus the six event procedures
    # that never got named routes (T-3201) ───────────────────────────────────
    # The write rows aim at accelerated_stop because it is the STOP-side document
    # with a read-only head, so one row exercises both halves of the split.
    "GET /api/boot-docs/{kind}/{key}": Happy(
        path="/api/boot-docs/task_closeout/global",
        check=lambda _c, r: _boot_doc_read("task_closeout", "global")(_c, r),
    ),
    "POST /api/boot-docs/{kind}/{key}": Happy(
        path="/api/boot-docs/accelerated_stop/global",
        body=_boot_doc_body,
        check=_boot_doc_written(
            "accelerated_stop", "global",
            "/api/boot-docs/accelerated_stop/global",
        ),
    ),
    "POST /api/boot-docs/{kind}/{key}/reset": Happy(
        path="/api/boot-docs/accelerated_stop/global/reset",
        check=_boot_doc_reset("/api/boot-docs/accelerated_stop/global"),
    ),
    "GET /api/roles": Happy(check=_nonempty_list),
    "GET /api/doc-sizes": Happy(
        # Size-only overview: every capped document reports its own size and
        # its OWN segment's cap, and NO document text rides along (no
        # definition_md / text / sop_md anywhere in the payload).
        check=lambda _c, r: _expect(
            r,
            lambda d: isinstance(d.get("roles"), list)
            and isinstance(d.get("task_manuals"), list)
            and d["roles"]
            and all(
                isinstance(row.get(seg), dict)
                and isinstance(row[seg].get("size_chars"), int)
                and isinstance(row[seg].get("cap_chars"), int)
                for row in d["roles"]
                for seg in ("duty", "insight")
            )
            and all(
                isinstance(row.get(seg), dict)
                and isinstance(row[seg].get("size_chars"), int)
                and isinstance(row[seg].get("cap_chars"), int)
                for row in d["task_manuals"]
                for seg in ("sop",)
            )
            # Exact key sets, so a document body cannot ride along under any
            # name — an absence check naming the fields we happen to know about
            # would go green on a payload that renamed them.
            and set(d) == {"roles", "task_manuals"}
            and all(
                set(row) == {"role_key", "duty", "insight"}
                and set(row[seg]) == {"size_chars", "cap_chars"}
                for row in d["roles"]
                for seg in ("duty", "insight")
            )
            and all(
                set(row) == {"type_key", "sop"}
                and set(row[seg]) == {"size_chars", "cap_chars"}
                for row in d["task_manuals"]
                for seg in ("sop",)
            ),
        ),
    ),
    "POST /api/roles": Happy(
        body=lambda _ctx: {"name": f"Conf Happy Role {uuid.uuid4().hex[:8]}"},
        # T-91: creating a role also hires its member, so the receipt names
        # BOTH minted identities — the two things the caller cannot compute.
        # Key-set equality: asserting only that role_key is present would stay
        # green if the whole role object came back.
        check=lambda _c, r: _expect(
            r,
            lambda d: set(d) == {"role_key", "member_id", "member_name"}
            and d["role_key"]
            and d["member_id"]
            and d["member_name"],
        ),
    ),
    "GET /api/roles/{role}": Happy(
        path="/api/roles/assistant",
        check=lambda _c, r: _expect(r, lambda d: d["key"] == "assistant"),
    ),
    "POST /api/roles/{role}": Happy(
        path=lambda ctx: f"/api/roles/{ctx.fresh_role()}",
        body={"name": "Conf Happy Renamed"},
        # T-91: update_role and reset_role share roleDefReceiptDTO. Key-set
        # equality: `name` alone would stay green if the whole role came back.
        check=lambda _c, r: _expect(
            r,
            lambda d: set(d) == _ROLE_DEF_RECEIPT_KEYS
            and d["name"] == "Conf Happy Renamed"
            and d["cap_chars"] >= d["size_chars"],
        ),
    ),
    "POST /api/roles/{role}/reset": Happy(
        path="/api/roles/assistant/reset",
        check=lambda _c, r: _expect(
            r,
            lambda d: set(d) == _ROLE_DEF_RECEIPT_KEYS
            and d["key"] == "assistant"
            # The reset is the way back to the SHIPPED definition, so the flag
            # that says "this is the shipped one" is the point of the verb.
            and d["is_default"] is True,
        ),
    ),
    "DELETE /api/roles/{role}": Happy(
        path=lambda ctx: f"/api/roles/{ctx.fresh_role()}",
    ),
    # ── insight (T-3809) ─────────────────────────────────────────────────────
    # The role journal's second block. Its key is the BARE role_key.
    "GET /api/insight/{role_key}": Happy(
        path="/api/insight/assistant",
        # ⚠️ This row deliberately does NOT assert the empty doc, and the reason
        # is worth keeping. The first version asserted text == "" and
        # is_default is True — "an untouched insight doc reads as genuinely
        # empty", which is the one observable this ticket ships. It failed on
        # the first live run: test_auth_matrix drives the SAME server earlier in
        # the session and its write cells had already put content in
        # assistant's doc. Any "this doc has never been written" assertion is
        # unsound in a suite that shares one server across files — the property
        # is real, but this is not the layer that can see it. It belongs to a
        # server unit test and to the cockpit's mock.
        #
        # What IS order-independent is the size/cap contract:
        # size_chars must be the CHARACTER count of the served text — Python's
        # len() over a str counts code points, exactly as the server counts
        # runes — and the cap must be at or above it. A server that reported
        # UTF-16 units, or bytes, or a stale cap, would still return 200 here.
        check=lambda _c, r: _expect(
            r,
            lambda d: isinstance(d["text"], str)
            and d["size_chars"] == len(d["text"])
            and d["cap_chars"] >= d["size_chars"]
            and d["role_key"] == "assistant"
            # T-6501. has_seed is order-independent in a way `text` is not: it
            # asks whether seeds/insight_assistant.md SHIPS, which no write in
            # this suite can change. It is also the field the cockpit gates the
            # reset row on, so a server that never set it (false) would silently
            # remove the only path back to the factory doc.
            and d["has_seed"] is True,
        ),
    ),
    "POST /api/insight/{role_key}": Happy(
        path="/api/insight/assistant",
        body={"text": _HAPPY_INSIGHT_DOC},
        check=_check_insight_written,
    ),
    "POST /api/insight/{role_key}/patch": Happy(
        # An APPEND edit (empty `old`) always lands regardless of the doc's
        # current content, so this row does not depend on what the replace row
        # above left behind. The receipt carries size_chars / cap_chars / sha256
        # verification anchors instead of the full text, and `size` (unitless)
        # must stay absent.
        path="/api/insight/assistant/patch",
        body={"edits": [{"old": "", "new": "conformance happy insight patch"}]},
        check=lambda _c, r: _expect(
            r,
            lambda d: d["applied_edits"] == 1
            and d["size_chars"] > 0
            and d["cap_chars"] >= d["size_chars"]
            and "size" not in d
            and len(d["sha256"]) == 64
            and d["is_default"] is False,
        ),
    ),
    "POST /api/insight/{role_key}/reset": Happy(
        # T-6501. The way back to the PER-ROLE factory seed — reset_role's
        # counterpart on the Insight block. The path callable writes its own
        # precondition (see _reset_insight_path): a reset that restored nothing
        # would answer 200 with a spec-shaped body, so the row has to know what
        # the document looked like BEFORE it ran.
        path=_reset_insight_path,
        check=_check_reset_insight,
    ),
    "GET /api/resume-summary": Happy(
        check=lambda _c, r: _expect(
            r, lambda d: isinstance(d.get("tasks"), list)
        ),
    ),
    "GET /api/resume-summary-size": Happy(
        # Size-only PEEK: the overview counts/sizes + a derived
        # estimated_total_chars, and NO content keys (no chat/tasks bodies).
        check=lambda _c, r: _expect(
            r,
            lambda d: isinstance(d.get("overview"), dict)
            and isinstance(d["overview"].get("chat_chars"), int)
            and isinstance(d.get("estimated_total_chars"), int)
            and "chat" not in d
            and "tasks" not in d,
        ),
    ),
    "POST /api/bootstrap": Happy(body={}, check=_check_bootstrap_role_only),
    # ── tasks (M3) ───────────────────────────────────────────────────────────
    "GET /api/tasks": Happy(path=_seeded_tasks_path, check=_nonempty_list),
    "POST /api/tasks": Happy(
        identity="agent",
        body=lambda ctx: {"title": "conf happy create",
                          "executor_member_id": ctx.agent.member_id},
        # T-91: create answers taskCreateResultDTO. On a FRESH create the
        # title and status are absent — the caller sent the one and this
        # handler stamps the other unconditionally, so neither is news (owner
        # ruling 2026-09-05). Key-set equality is what pins that absence:
        # asserting only that task_id is present would stay green if the whole
        # task rode home beside it again.
        check=_check_task_created,
    ),
    "GET /api/tasks/count": Happy(
        path=_seeded_task_count_path,
        check=lambda _c, r: _expect(r, lambda d: d["open"] >= 1),
    ),
    "GET /api/tasks/{task_id}": Happy(
        path=lambda ctx: f"/api/tasks/{_happy_task(ctx)}",
        check=lambda _c, r: _expect(r, lambda d: d["closed_ts"] is None),
    ),
    "POST /api/tasks/{task_id}/mark-terminated": Happy(
        path=lambda ctx: f"/api/tasks/{_happy_task(ctx)}/mark-terminated",
        # T-91: the nine task-driving writes answer taskWriteReceiptDTO. Key-set
        # equality in every one of them: asserting only that `status` is present
        # would stay green if the route went back to serving the whole task.
        check=lambda _c, r: _expect(
            r,
            lambda d: set(d) == _TASK_WRITE_RECEIPT_KEYS
            and d["status"] == "terminated"
            and d["closed_ts"],
        ),
    ),
    "POST /api/tasks/{task_id}/priority": Happy(
        path=lambda ctx: f"/api/tasks/{_happy_task(ctx)}/priority",
        body={"priority": "frozen"},
        check=lambda _c, r: _expect(
            r, lambda d: d["priority"] == "frozen" and d["frozen_by"] == "owner"
        ),
    ),
    "POST /api/tasks/{task_id}/due": Happy(
        path=lambda ctx: f"/api/tasks/{_happy_task(ctx)}/due",
        body={"due_ts": 1790000000, "due_soon_lead_minutes": 3},
        check=lambda _c, r: _expect(
            r,
            lambda d: d
            == {"task_id": d["task_id"], "due_ts": 1790000000, "due_soon_lead_minutes": 3},
        ),
    ),
    "POST /api/tasks/{task_id}/message": Happy(
        path=lambda ctx: f"/api/tasks/{_happy_task(ctx)}/message",
        body={"body": "conf happy task message"},
        check=_check_task_message,
    ),
    "POST /api/tasks/{task_id}/reassign": Happy(
        # T-35e0: reassign to outsource lands the task UNASSIGNED (発包 → an
        # unassigned outsource task); the scheduler mints the successor later
        # under the global cap, so no worker is bound at reassign time. The
        # task enters the reassigning handover hold with executor_id="".
        path=lambda ctx: f"/api/tasks/{_happy_task(ctx)}/reassign",
        body={"target": {"kind": "outsource", "model": "sonnet",
                         "effort": "low"}},
        # reassigning is a LOCK now (T-9ca5), not a status; status stays DERIVED
        # (the fresh task has no steps → not_started).
        check=lambda _c, r: _expect(
            r,
            lambda d: set(d) == _TASK_WRITE_RECEIPT_KEYS
            and d["lock"] == "reassigning"
            and d["executor_kind"] == "outsource"
            and d["executor_id"] == "",
        ),
    ),
    "POST /api/tasks/{task_id}/plan": Happy(
        identity="agent",
        path=lambda ctx: f"/api/tasks/{_happy_task(ctx)}/plan",
        body={"steps": [{"name": "one", "dod": "d1"},
                        {"name": "two", "dod": "d2", "is_gate": True}]},
        check=lambda _c, r: _expect(
            r,
            lambda d: d["steps_total"] == 2
            and d["progress_total"] == 2
            and d["progress_done"] == 0,
        ),
    ),
    "POST /api/tasks/{task_id}/claim": Happy(
        # T-9ca5 claim (takeover): the NEW executor takes over a reassigned task,
        # clearing the reassigning lock. The task is reassigned TO the happy
        # agent (executor-guarded), so the happy agent claims it → lock cleared.
        identity="agent",
        path=lambda ctx: f"/api/tasks/{_happy_reassigning_task(ctx)}/claim",
        check=lambda _c, r: _expect(
            r, lambda d: set(d) == _TASK_WRITE_RECEIPT_KEYS and d["lock"] == ""
        ),
    ),
    "POST /api/tasks/{task_id}": Happy(
        # T-646a: the executor corrects its own task's title AND description in
        # ONE call — the case its two predecessors could not express, and the
        # reason this route exists. Aimed at the same CLOSED task as the two
        # rows below and for the same reason: a terminal task stays correctable,
        # and a 200 on a card whose artifact set is frozen is the wire statement
        # of that. Since T-91 only `title` rides home; the description is
        # reported as a size and a digest.
        #
        # The check reads BOTH fields back rather than only asserting 200 — a
        # route that accepted the body and wrote nothing, or wrote one field and
        # dropped the other, would pass a status check. It also re-asserts the
        # task is still done and still closed, so a text write that quietly
        # disturbed the terminal state could not pass either.
        identity="agent",
        path=lambda ctx: f"/api/tasks/{_happy_closed_task(ctx)}",
        body={"title": "one call", "description": "both fields"},
        # T-91 note: `description` no longer rides home (a description can be
        # arbitrarily long). The size and the DIGEST take its place, and they
        # are stronger than presence: a handler that wrote NOTHING, or wrote
        # the title into the description, cannot pass.
        #
        # 🔴 BE EXACT ABOUT THE LIMIT — an earlier version of this note claimed
        # a TRUNCATION could not pass either, and that is false. MEASURED: make
        # the store persist a different string (the value plus one trailing
        # space) and this row, and the whole suite, stay GREEN at rc=0. The
        # handler assigns the sent value onto the in-memory task and the digest
        # is taken from THAT, so it never travelled through the store and back.
        # What this pins is "the handler answered for the text you sent", not
        # "the store holds it unchanged". See taskWriteReceiptDTO's comment.
        # `title` is short and stayed on the receipt.
        check=lambda _c, r: _expect(
            r,
            lambda d: set(d) == _TASK_WRITE_RECEIPT_KEYS
            and d["title"] == "one call"
            and d["description_size_chars"] == len("both fields")
            and d["description_sha256"] == _sha("both fields")
            and d["status"] == "done"
            and d["closed_ts"] is not None,
        ),
    ),
    "POST /api/tasks/{task_id}/description": Happy(
        # T-e271: the executor corrects its own task's wording. Aimed at a
        # CLOSED (done) task deliberately — owner ruling 2 says a terminal task
        # stays correctable, and a 200 on a task whose artifact set is frozen
        # is the wire statement of that. Since T-91 the new text does NOT ride
        # back; the check pins its size and digest rather than only asserting
        # 200, so a route that accepted the body and wrote nothing cannot
        # pass.
        identity="agent",
        path=lambda ctx: f"/api/tasks/{_happy_closed_task(ctx)}/description",
        body={"description": "corrected wording"},
        check=lambda _c, r: _expect(
            r,
            lambda d: set(d) == _TASK_WRITE_RECEIPT_KEYS
            # The text is gone from the wire; the size and digest of exactly
            # what was sent take its place, and a route that accepted the body
            # and wrote nothing still cannot pass. It does NOT catch a store
            # that persists something different — see the twin row above for
            # the measurement.
            and d["description_size_chars"] == len("corrected wording")
            and d["description_sha256"] == _sha("corrected wording")
            and d["status"] == "done"
            and d["closed_ts"] is not None,
        ),
    ),
    "POST /api/tasks/{task_id}/title": Happy(
        # T-2ebe: the executor corrects its own task's title. Aimed at the same
        # CLOSED task as its description twin above and for the same reason — a
        # terminal task stays correctable, and a 200 that echoes the new title on
        # a card whose artifact set is frozen is the wire statement of that. The
        # check reads the title back rather than only asserting 200: a route that
        # accepted the body and wrote nothing would pass a status check. It also
        # re-asserts the task is still done and still closed, so a title write
        # that quietly disturbed the task's terminal state could not pass either.
        identity="agent",
        path=lambda ctx: f"/api/tasks/{_happy_closed_task(ctx)}/title",
        body={"title": "corrected title"},
        check=lambda _c, r: _expect(
            r,
            lambda d: set(d) == _TASK_WRITE_RECEIPT_KEYS
            and d["title"] == "corrected title"
            and d["status"] == "done"
            and d["closed_ts"] is not None,
        ),
    ),
    "POST /api/tasks/{task_id}/mark-done": Happy(
        # T-182: the EXECUTOR closes its own task out of ready_for_done. Not the
        # owner — that identity is a 403 here and uses force-done below.
        identity="agent",
        path=lambda ctx: f"/api/tasks/{_happy_ready_task(ctx)}/mark-done",
        check=lambda _c, r: _expect(
            r,
            lambda d: set(d) == _TASK_WRITE_RECEIPT_KEYS
            and d["status"] == "done"
            and d["closed_ts"] is not None,
        ),
    ),
    "POST /api/tasks/{task_id}/force-done": Happy(
        # T-182: owner/admin only, and it forces the PRECONDITION — the subject
        # here is a plain open task that never finished a step.
        path=lambda ctx: f"/api/tasks/{_happy_task(ctx)}/force-done",
        body={"reason": "conf happy forced close"},
        check=lambda _c, r: _expect(
            r,
            lambda d: set(d) == _TASK_WRITE_RECEIPT_KEYS
            and d["status"] == "done"
            and d["closed_ts"] is not None,
        ),
    ),
    "POST /api/tasks/{task_id}/mark-duplicated": Happy(
        # T-02c9: mark a fresh task a duplicate of a fresh original — the
        # subject is executed by the happy agent, so the executor guard passes.
        identity="agent",
        path=lambda ctx: f"/api/tasks/{_happy_task(ctx)}/mark-duplicated",
        body=lambda ctx: {"duplicate_of": _happy_task(ctx)},
        check=lambda _c, r: _expect(
            r,
            lambda d: set(d) == _TASK_WRITE_RECEIPT_KEYS
            and d["status"] == "duplicated"
            and bool(d["duplicate_of"])
            and d["closed_ts"] is not None,
        ),
    ),
    "POST /api/tasks/{task_id}/steps": Happy(
        # T-228 insert. Appended onto a task with no plan yet — the shape that
        # needs no second fixture. The check reads the rows BACK rather than
        # trusting the receipt: a handler that answered 200 and wrote nothing
        # would pass a counts-only check.
        identity="agent",
        path=lambda ctx: f"/api/tasks/{_happy_task(ctx)}/steps",
        body={"name": "conf happy inserted", "dod": "asserted"},
        check=lambda ctx, r: _check_happy_step_inserted(ctx, r),
    ),
    "POST /api/tasks/{task_id}/steps/{step_id}/delete": Happy(
        # T-228 delete. Drops the FIRST of two pending steps: aimed at a
        # one-step plan the route would answer 400 (a planned task cannot have
        # zero steps) rather than the success face this row is here to read.
        # The check reads the rows back — the step must be GONE, and the one
        # beside it untouched, not merely counted away.
        identity="agent",
        path=_happy_delete_path,
        check=lambda ctx, r: _check_happy_step_deleted(ctx, r),
    ),
    "POST /api/tasks/{task_id}/steps/reorder": Happy(
        # T-228 reorder. The body names the two steps the path just created, in
        # reverse. The check reads the stored order back and compares it to what
        # was sent — the receipt carries counts only, and counts do not move
        # when a reorder does nothing.
        identity="agent",
        path=_happy_reorder_path,
        body=lambda ctx: {"step_ids": list(ctx._reorder_step_ids)},
        check=lambda ctx, r: _check_happy_steps_reordered(ctx, r),
    ),
    "POST /api/tasks/{task_id}/steps/{step_id}/status": Happy(
        identity="agent",
        path=lambda ctx: "/api/tasks/{}/steps/{}/status".format(
            *_happy_task_step(ctx)),
        body={"status": "in_progress"},
        check=lambda _c, r: _expect(
            r, lambda d: d["step_status"] == "in_progress"
            and d["task_status"] == "in_progress"
            and d["progress_done"] == 0 and d["progress_total"] == 1
        ),
    ),
    "POST /api/tasks/{task_id}/steps/{step_id}/note": Happy(
        # T-cc3e. Written against a PENDING step on purpose: _happy_task_step
        # always leaves the step pending, and the note being writable
        # with no status report first is the ticket's whole claim (waiting_reason
        # is the one bound to a status; this one is not).
        #
        # T-91: the note no longer rides home. Its size and DIGEST do, which is
        # what still stops a handler that 200s without storing anything — and
        # it is a note-length-independent statement, which the echo was not.
        identity="agent",
        path=lambda ctx: "/api/tasks/{}/steps/{}/note".format(
            *_happy_task_step(ctx)),
        body={"note": _HAPPY_STEP_NOTE_ROW},
        check=lambda _c, r: _expect(
            r,
            lambda d: set(d) == {
                "task_id", "step_id", "step_status",
                "size_chars", "cap_chars", "sha256",
            }
            and d["size_chars"] == len(_HAPPY_STEP_NOTE_ROW)
            and d["sha256"] == _sha(_HAPPY_STEP_NOTE_ROW)
            and d["cap_chars"] >= d["size_chars"]
            and d["step_status"] == "pending"
            and bool(d["task_id"]) and bool(d["step_id"]),
        ),
    ),
    "POST /api/tasks/{task_id}/steps/{step_id}/note/patch": Happy(
        # T-1667. Appends onto a step whose note is still empty (each Happy row
        # gets its own scratch task/step), so the check reads BOTH halves of the
        # receipt: applied_edits proves the engine ran, and the DIGEST proves
        # what landed — a handler that 200s without storing cannot pass. T-91
        # replaced the echoed note with that digest; it is the same statement
        # about the same bytes, made in a bounded number of them.
        identity="agent",
        path=lambda ctx: "/api/tasks/{}/steps/{}/note/patch".format(
            *_happy_task_step(ctx)),
        body={"edits": [{"old": "", "new": "conf happy note patch"}]},
        check=lambda _c, r: _expect(
            r,
            lambda d: set(d) == {
                "task_id", "step_id", "step_status", "applied_edits",
                "size_chars", "cap_chars", "sha256",
            }
            and d["applied_edits"] == 1
            and d["sha256"] == _sha("conf happy note patch")
            and d["size_chars"] == len("conf happy note patch"),
        ),
    ),
    "GET /api/tasks/{task_id}/steps/{step_id}": Happy(
        # T-66: the single-step read. The check is on the VALUE that came back,
        # not on the shape: a note is written through the real write face first
        # and this row asserts the same text comes out, plus the self-declared
        # detail_level="full" that tells a caller this response is the whole
        # step. A handler that answered the summary projection (no note) or
        # forgot the marker cannot pass.
        identity="agent",
        path=_happy_step_with_note,
        check=lambda _c, r: _expect(
            r,
            lambda d: d["detail_level"] == "full"
            and d["note"] == _HAPPY_STEP_NOTE
            and d["note_size_chars"] == len(_HAPPY_STEP_NOTE)
            and d["note_cap_chars"] > 0,
        ),
    ),
    "POST /api/tasks/{task_id}/deps": Happy(
        identity="agent",
        path=lambda ctx: f"/api/tasks/{_happy_task(ctx)}/deps",
        body=lambda ctx: {"blocked_by": [_happy_task(ctx)]},
        check=lambda _c, r: _expect(
            r,
            lambda d: set(d) == _TASK_WRITE_RECEIPT_KEYS and len(d["deps"]) == 1
        ),
    ),
    "POST /api/tasks/{task_id}/artifact": Happy(
        # T-3dc5: the executing agent pins a deliverable. A link artifact needs
        # no upload, so it is the lowest-friction happy body; the response is a
        # bounded receipt naming the pinned artifact and the resulting count.
        identity="agent",
        path=lambda ctx: f"/api/tasks/{_happy_task(ctx)}/artifact",
        body={"kind": "link", "url": "https://example.com/pr/1", "name": "conf PR"},
        check=lambda _c, r: _expect(
            r, lambda d: d["artifact_id"] != "" and d["artifact_count"] == 1
        ),
    ),
    "POST /api/tasks/{task_id}/artifacts/upload": Happy(
        # T-92: the ONE-CALL door for bytes on disk — the raw request body IS
        # the deliverable, and the store-and-pin happen in the same
        # transaction. The executing agent is the lowest-friction identity, the
        # same as the JSON add door beside it.
        #
        # The row body is BYTES (the harness sends it as `content=`, never
        # `json=`); everything the JSON door carries in its body rides in the
        # query string here. The response is the ordinary add receipt, so the
        # spec schema check is the same one — what the receipt CANNOT show is
        # that the blob and the row landed together, which is what the check
        # reads back.
        identity="agent",
        path=lambda ctx: (
            f"/api/tasks/{_happy_upload_task(ctx)}/artifacts/upload"
            "?name=conf%20upload&description=pinned%20in%20one%20call"
            "&filename=report.md&mime=application/octet-stream"
        ),
        body=b"# conf uploaded report\n",
        check=_check_artifact_upload,
    ),
    "POST /api/tasks/{task_id}/artifact/{artifact_id}/replace/upload": Happy(
        # T-92: the raw-body twin of replace — new bytes, SAME artifact id. The
        # seed is a FILE deliverable because this door refuses a link (the kind
        # is immutable across versions), and `?name=`/`?description=` are left
        # off on purpose: omitted means CARRIED FORWARD, and a replacement that
        # cleared them or re-derived the name from the new filename would pass
        # a status check and fail in the read-back.
        identity="agent",
        path=lambda ctx: (
            "/api/tasks/{}/artifact/{}/replace/upload"
            "?filename=report-v2.md&mime=application/octet-stream".format(
                *_happy_file_artifact(ctx))
        ),
        body=b"# conf happy report v2\n",
        check=_check_artifact_replace_upload,
    ),
    "DELETE /api/tasks/{task_id}/artifact/{artifact_id}": Happy(
        # T-3dc5 (owner ruling 2026-07-18): the executing agent un-pins its own
        # task's artifact — the lowest-friction identity now that remove shares
        # add's agent+executor model. The response is a bounded receipt naming
        # the artifact that went and the count that is left.
        identity="agent",
        path=lambda ctx: "/api/tasks/{}/artifact/{}".format(
            *_happy_task_artifact(ctx)),
        check=lambda _c, r: _expect(r, lambda d: d["artifact_count"] == 0),
    ),
    "GET /api/tasks/{task_id}/artifacts": Happy(
        # T-66, reshaped by T-92: the full-artifact read, and now the ONLY call
        # that returns an artifact row at all — a task response carries
        # `artifact_count` and nothing else. The check is on the VALUES that
        # came back, not on the shape: the artifact is pinned through the real
        # write face first and this row asserts the same url/name/kind come
        # out, plus the self-declared artifacts_detail_level="full" that tells a
        # caller this response is the whole row. That marker has had no
        # opposite since the task-side index went, and it is kept so a reader
        # holding this payload need not know which server version produced it.
        identity="agent",
        path=lambda ctx: "/api/tasks/{}/artifacts".format(
            *_happy_task_artifact(ctx)),
        check=lambda _c, r: _expect(
            r,
            lambda d: d["artifacts_detail_level"] == "full"
            and len(d["artifacts"]) == 1
            and d["artifacts"][0]["kind"] == "link"
            and d["artifacts"][0]["url"] == "https://example.com/pr/1"
            and d["artifacts"][0]["name"] == "conf PR"
            and d["artifacts"][0]["created_ts"] > 0,
        ),
    ),
    "POST /api/tasks/{task_id}/artifact/{artifact_id}/replace": Happy(
        # T-60: the executing agent swaps a pinned deliverable's content while
        # its id stays put. The check reads the id back out of the receipt and
        # compares it with the one the fixture pinned — a replace that minted a
        # new artifact (remove+add under another name) would pass a status check
        # and fail here, which is the whole reason the verb exists.
        identity="agent",
        path=lambda ctx: "/api/tasks/{}/artifact/{}/replace".format(
            *_happy_replaceable_artifact(ctx)),
        body={"url": "https://example.com/pr/2", "name": "conf PR v2"},
        check=lambda _c, r: _expect(
            r,
            lambda d: d["artifact_id"] == _REPLACE_TARGET["id"]
            and d["artifact_count"] == 1
            and d["version_count"] == 2,
        ),
    ),
    "GET /api/tasks/{task_id}/artifact/{artifact_id}/history": Happy(
        # T-60: the version list of an artifact that has just been replaced —
        # exactly one retained version, carrying what the live row held before.
        #
        # The seed is a FILE deliverable on purpose. A link version's url used
        # to be the row's own `url` column and passed on a projection that
        # copied the row; a file's did NOT — that column was empty for
        # file/image, and the reachable address is the retained blob's serve
        # path. (T-92's 00086 has since dropped the column outright, so both
        # kinds are computed now.) Running this row against a link therefore
        # proved nothing about the class this journal mostly holds, and every
        # retained report read as gone on the real wire.
        identity="agent",
        path=lambda ctx: "/api/tasks/{}/artifact/{}/history".format(
            *_happy_replaced_file_artifact(ctx)),
        check=lambda _c, r: _expect(
            r,
            lambda d: len(d) == 1
            and d[0]["kind"] == "file"
            and d[0]["url"]
            == f"/api/chat/attachment/{_REPLACED_FILE['attachment_id']}"
            and d[0]["attachment_id"] == _REPLACED_FILE["attachment_id"]
            and d[0]["mime"] == "text/markdown"
            and d[0]["is_image"] is False
            and d[0]["filename"] == "report.md",
        ),
    ),
    # ── task manuals (M3) ────────────────────────────────────────────────────
    "GET /api/task-manual-suggested-replies": Happy(
        check=lambda _c, r: _expect(r, lambda d: isinstance(d["lists"], list)),
    ),
    "PUT /api/task-manual-suggested-replies/{type_key}": Happy(
        path="/api/task-manual-suggested-replies/builtin-role-design",
        body={"replies": ["  conf happy  "]},
        check=lambda _c, r: _expect(
            r, lambda d: d == {"type_key": "builtin-role-design", "replies": ["conf happy"]}),
    ),
    "GET /api/task-manuals": Happy(),
    "POST /api/task-manuals": Happy(
        # agent floor (owner ruling 2026-07-13): agents author task types.
        # T-fa76 system-key flow: the caller passes display_name only; the
        # server mints the tm- type_key and returns it (the caller addresses
        # later calls by it). The legacy explicit-type_key path stays pinned
        # via _happy_manual above.
        identity="agent",
        body=lambda _ctx: {"display_name": f"conf 顯示名 {uuid.uuid4().hex[:8]}"},
        check=_check_manual_minted,
    ),
    "GET /api/task-manuals/{type_key}": Happy(
        path=lambda ctx: f"/api/task-manuals/{_happy_manual(ctx)}",
    ),
    # ── custom themes (T-83ef) — themes left /api/settings and got their own
    # resource; "change one theme" is now one request instead of re-sending
    # every theme with every embedded image.
    "GET /api/themes": Happy(
        path=lambda ctx: (_happy_theme(ctx), "/api/themes")[1],
        # The list carries id and name ONLY. Asserting the ABSENCE is the point:
        # a list of whole bundles would satisfy any "id and name are present"
        # check, and serving whole bundles is exactly what this resource exists
        # not to do (owner ruling 2026-08-18).
        check=lambda _c, r: _expect(
            r, lambda d: len(d) >= 1 and set(d[0]) == {"id", "name"}
        ),
    ),
    "POST /api/themes/import": Happy(
        body=lambda ctx: {"attachment_id": _happy_theme_file(ctx)},
        check=lambda _c, r: _expect(r, lambda d: d["created"] is True),
    ),
    "GET /api/themes/{theme_id}": Happy(
        path=lambda ctx: f"/api/themes/{_happy_theme(ctx)}",
        check=lambda _c, r: _expect(r, lambda d: d["colors"]["--color-bg"] == "#101018"),
    ),
    "PUT /api/themes/{theme_id}": Happy(
        path=lambda ctx: f"/api/themes/{_happy_theme_for_put(ctx)}",
        body=lambda ctx: {
            "id": _happy_theme_for_put(ctx), "name": "conf happy rename",
            "colors": {"--color-bg": "#202028"},
        },
        # created is False: the row already exists, so this is the REPLACE face.
        check=lambda _c, r: _expect(r, lambda d: d["created"] is False),
    ),
    "DELETE /api/themes/{theme_id}": Happy(
        path=lambda ctx: f"/api/themes/{_happy_theme(ctx)}",
        check=lambda _c, r: _expect(
            r, lambda d: d["deleted"] is True and d["display_theme_reset"] is False
        ),
    ),
    "GET /api/theme-sets": Happy(
        path=lambda ctx: (_happy_theme_set(ctx), "/api/theme-sets")[1],
        check=lambda _c, r: _expect(
            r,
            lambda d: d[0]["builtin"] is True
            and any(row["builtin"] is False for row in d),
        ),
    ),
    "PUT /api/theme-sets/{set_id}": Happy(
        path=lambda ctx: f"/api/theme-sets/{_happy_theme_set_for_put(ctx)}",
        body=lambda ctx: _happy_theme_set_body(_happy_theme_set_for_put(ctx)),
        check=lambda _c, r: _expect(
            r, lambda d: d["created"] is True and d["set"]["builtin"] is False
        ),
    ),
    "DELETE /api/theme-sets/{set_id}": Happy(
        path=lambda ctx: f"/api/theme-sets/{_happy_theme_set(ctx)}",
        check=lambda _c, r: _expect(r, lambda d: d["deleted"] is True),
    ),
    "POST /api/task-manuals/{type_key}": Happy(
        # agent floor (owner ruling 2026-07-13): content fields are
        # agent-editable (assignee is governance: owner/admin agent since
        # T-6020 — see test_tasks.py).
        identity="agent",
        path=lambda ctx: f"/api/task-manuals/{_happy_manual(ctx)}",
        body={"purpose": "conf happy purpose",
              "fields": [{"name": "pr", "required": True, "is_key": True}]},
        check=_check_manual_edited,
    ),
    "DELETE /api/task-manuals/{type_key}": Happy(
        path=lambda ctx: f"/api/task-manuals/{_happy_manual(ctx)}",
        check=lambda _c, r: _expect(r, lambda d: d["deleted"] is True),
    ),
    "POST /api/task-manuals/{type_key}/reset": Happy(
        # admin_agent floor; only a built-in manual has anything to reset to.
        path="/api/task-manuals/builtin-role-design/reset",
        check=_check_manual_reset,
    ),
    "POST /api/task-manuals/{type_key}/sop/patch": Happy(
        identity="agent",
        path=lambda ctx: f"/api/task-manuals/{_happy_manual(ctx)}/sop/patch",
        body={"edits": [{"old": "", "new": "conf happy sop patch"}]},
        check=lambda _c, r: _expect(r, lambda d: d["applied_edits"] == 1),
    ),
    # ── product guide (docs/guide embed) ────────────────────────────────────
    "GET /api/docs": Happy(
        # machine floor — docs/guide/why.md always lists (T-68f1: the repo
        # README no longer ships as slug "readme").
        check=lambda _c, r: _expect(
            r, lambda d: any(row["slug"] == "why" for row in d)
        ),
    ),
    # ── 傳承 (T-33) ─────────────────────────────────────────────────────────
    "POST /api/lore": Happy(
        identity="agent",
        body={"title": _HAPPY_LORE_TITLE, "body": _HAPPY_LORE_BODY, "lore_type": "owner_decision"},
        check=_check_lore_written,
    ),
    "GET /api/lore": Happy(identity="agent", check=_check_lore_list),
    "POST /api/lore/{entry_id}/state": Happy(
        identity="agent",
        path=lambda ctx: f"/api/lore/{_happy_lore_entry(ctx)}/state",
        body={"state": "retired", "retire_reason": "conf happy retire reason"},
        check=_check_lore_retired,
    ),
    "POST /api/lore/{entry_id}/bump": Happy(
        identity="agent",
        path=lambda ctx: f"/api/lore/{_happy_lore_entry(ctx)}/bump",
        check=_check_lore_bumped,
    ),
    "GET /api/lore/budgets": Happy(identity="agent", check=_check_lore_budgets),
    "POST /api/lore/cleanup/ask-assistant": Happy(
        path=lambda ctx: _happy_lore_entry(ctx) and "/api/lore/cleanup/ask-assistant",
        check=lambda _c, r: _expect(r, lambda d: d["outcome"] in ("sent", "already_sent")),
    ),
    "PATCH /api/lore/{entry_id}": Happy(
        identity="agent",
        path=lambda ctx: f"/api/lore/{_happy_lore_entry(ctx)}",
        body={"title": _HAPPY_LORE_EDITED_TITLE},
        check=_check_lore_edited,
    ),
    "POST /api/lore/{entry_id}/scope": Happy(
        path=lambda ctx: f"/api/lore/{_happy_lore_entry(ctx)}/scope",
        body={"scope_kind": "everyone"},
        check=_check_lore_scope_moved,
    ),
    "GET /api/docs/{slug}": Happy(
        path="/api/docs/why",
        check=lambda _c, r: _expect(
            r,
            lambda d: d["slug"] == "why" and len(d["markdown_md"]) > 0,
        ),
    ),
    # ── 收藏 shared docs ────────────────────────────────────────────────────
    "GET /api/shared-docs": Happy(
        identity="agent",
        check=lambda _c, r: _expect(r, lambda d: isinstance(d["docs"], list)),
    ),
    "POST /api/shared-docs": Happy(
        identity="agent",
        body={"kind": "link", "name": "conf happy doc", "url": "https://example.com/doc"},
        check=lambda _c, r: _expect(
            r, lambda d: d["id"].startswith("sd-") and d["version_count"] == 1
        ),
    ),
    "GET /api/shared-docs/{doc_id}": Happy(
        identity="agent",
        path=lambda ctx: f"/api/shared-docs/{_happy_shared_doc(ctx)}",
        check=lambda _c, r: _expect(
            r,
            lambda d: d["kind"] == "link" and d["text"] == "https://example.com/doc/0"
            and d["text_omitted"] is None,
        ),
    ),
    "POST /api/shared-docs/{doc_id}/replace": Happy(
        identity="agent",
        path=lambda ctx: f"/api/shared-docs/{_happy_shared_doc(ctx)}/replace",
        body={"url": "https://example.com/doc/next"},
        check=lambda _c, r: _expect(r, lambda d: d["version_count"] == 2),
    ),
    "GET /api/shared-docs/{doc_id}/versions": Happy(
        identity="agent",
        path=lambda ctx: f"/api/shared-docs/{_happy_shared_doc(ctx, versions=1)}/versions",
        check=lambda _c, r: _expect(
            r,
            lambda d: [v["url"] for v in d["versions"]] == ["https://example.com/doc/0"],
        ),
    ),
    "POST /api/shared-docs/{doc_id}/versions/{version_id}/restore": Happy(
        identity="agent",
        path=_happy_shared_doc_restore_path,
        check=lambda _c, r: _expect(r, lambda d: d["version_count"] == 2),
    ),
    "DELETE /api/shared-docs/{doc_id}": Happy(
        path=lambda ctx: f"/api/shared-docs/{_happy_shared_doc(ctx)}",
        check=_check_shared_doc_deleted,
    ),
    # ── secrets ─────────────────────────────────────────────────────────────
    "GET /api/secrets": Happy(check=_check_secret_list_without_values),
    "POST /api/secrets": Happy(
        body={"name": "conf happy secret", "value": _HAPPY_SECRET_VALUE},
        check=_check_secret_without_value,
    ),
    "PATCH /api/secrets/{secret_id}": Happy(
        path=lambda ctx: f"/api/secrets/{_happy_secret(ctx)}",
        body={"note": "edited by conformance"},
        check=_check_secret_without_value,
    ),
    "DELETE /api/secrets/{secret_id}": Happy(
        path=lambda ctx: f"/api/secrets/{_happy_secret(ctx)}",
        check=_check_secret_without_value,
    ),
    "GET /api/self/secrets": Happy(
        identity="agent", check=_check_secret_list_without_values
    ),
    "POST /api/self/secrets/reveal": Happy(
        identity="agent", body=_happy_reveal_body, check=_check_secret_revealed
    ),
}

# Manifest rows deliberately NOT happy-tested (reason required — the coverage
# tooth enforces the union).
_RUNTIME_LOGIN_SKIP = (
    "the positive face needs a LIVE warden SSE connection on the target machine"
    " (an offline warden is the honest 409 with nothing relayed), and the "
    "warden report needs a login that only that live path creates; this file "
    "has no SSE warden. The whole relay — start, the "
    "login_start/login_code/login_cancel frames on the warden's own stream, the"
    " warden report, read-back, the partial-code 422, cancel and the sticky "
    "terminal state — is driven end to end in "
    "test_sse.py::test_runtime_login_relay_flow; the authz faces are in the "
    "auth matrix, and the memory-only, expiry and own-machine-only semantics in"
    " the server unit tests (runtime_login_behavior_test.go)."
)

_RUNTIME_UPGRADE_SKIP = (
    "the positive face needs a LIVE warden SSE connection on the target machine"
    " (an offline warden is the honest 409 with nothing relayed), and the "
    "warden report needs an upgrade that only that live path creates; this file "
    "has no SSE warden. Start, the runtime_upgrade frame on the warden's own "
    "stream, the repeat start, the warden reports, read-back, the other "
    "machine's 404 and the sticky terminal state are driven end to end in "
    "test_sse.py::test_runtime_upgrade_relay_flow; the authz faces are in the "
    "auth matrix, and the memory-only, expiry and own-machine-only semantics in"
    " the server unit tests (runtime_upgrade_behavior_test.go)."
)

_MCP_FLOW_SKIP = (
    "each step needs what the one before returned, so the whole flow is one "
    "test: test_mcp_endpoint.py::test_connect_send_and_disconnect."
)

SKIPPED_HAPPY: dict[str, str] = {
    "POST /mcp": _MCP_FLOW_SKIP,
    "GET /.well-known/oauth-protected-resource/mcp": _MCP_FLOW_SKIP,
    "GET /.well-known/oauth-authorization-server/oauth": _MCP_FLOW_SKIP,
    "POST /oauth/register": _MCP_FLOW_SKIP,
    "POST /oauth/token": _MCP_FLOW_SKIP,
    "POST /api/mcp-consents": _MCP_FLOW_SKIP,
    "GET /api/mcp-connections": _MCP_FLOW_SKIP,
    "PATCH /api/mcp-connections/{connection_id}": _MCP_FLOW_SKIP,
    "DELETE /api/mcp-connections/{connection_id}": _MCP_FLOW_SKIP,
    "GET /mcp/file/{token}": (
        "the positive face needs a link from a connected AI tool; it is driven "
        "over HTTP in test_mcp_endpoint.py::test_connect_send_and_disconnect."
    ),
    "GET /api/binaries/signature": (
        "the positive face needs a server built with a list signed by the release "
        "key, which only the release job is given. The 404 of a server built "
        "without one is pinned in test_binaries_signature_without_a_signed_list "
        "below; the 200 bytes in the server unit tests (api_machines_test.go)."
    ),
    "POST /api/auth/activate": (
        "the positive face needs an UNSET password + the serve-log claim token; "
        "the harness seeds the password before serve, so no claim token exists. "
        "The already-set 409 is pinned in test_activate_after_set_conflicts "
        "below; the full first-run flow is pinned in the server unit tests "
        "(api_settings_test.go)."
    ),
    "POST /api/auth/login-link": (
        "the positive face needs a link minted on the station host by "
        "`ocserverd login-link`, a local CLI a black-box client cannot run; the "
        "anonymous bogus-code 401 is pinned in the auth matrix, and redeem, "
        "single use, expiry, the off switch and the TOTP ruling in the server "
        "unit tests (api_auth_test.go)."
    ),
    "POST /api/auth/change-password": (
        "the positive face rotates the shared owner credential AND revokes the "
        "session-scoped owner token fixture (password_changed_at iat cut) — it "
        "would poison every later test. The wrong-current 401 face is pinned in "
        "the auth matrix; the full change/revocation semantics in the server "
        "unit tests (api_settings_test.go)."
    ),
    "POST /api/auth/mfa/activate": (
        "the positive face ARMS the owner's second factor on the shared install, "
        "after which every later login fixture in the run would need a TOTP code. "
        "Exercised end-to-end by test_mfa_full_ceremony below, which arms and "
        "then disarms inside one test so the install is left as found; the 409 "
        "and 401 faces are pinned in the auth matrix."
    ),
    "POST /api/auth/passkeys/register/begin": (
        "the positive face needs a domain or localhost Host, and the table sends "
        "the harness's 127.0.0.1; pinned with a localhost Host in "
        "test_passkey_begin_answers_options_on_localhost below."
    ),
    "POST /api/auth/passkey-login/begin": (
        "same Host constraint as register/begin; pinned in "
        "test_passkey_begin_answers_options_on_localhost below."
    ),
    "POST /api/auth/passkeys/register/finish": (
        "the positive face needs a WebAuthn authenticator's signed attestation, "
        "which this stdlib-only client cannot produce; the registration ceremony "
        "is pinned in the server unit tests with a software authenticator "
        "(api_auth_passkey_test.go)."
    ),
    "POST /api/auth/passkey-login/finish": (
        "the positive face needs a registered passkey and its signed assertion; "
        "pinned in the server unit tests with a software authenticator "
        "(api_auth_passkey_test.go). The bogus-ceremony 401 is in the auth matrix."
    ),
    "DELETE /api/auth/passkeys/{passkey_id}": (
        "the positive face needs a registered passkey (see register/finish); "
        "pinned in the server unit tests (api_auth_passkey_test.go). The unknown-id "
        "404 is in the auth matrix."
    ),
    "POST /api/auth/mfa/disable": (
        "the positive face needs an ARMED factor (see above) plus a live code. "
        "Exercised by test_mfa_full_ceremony below; its nothing-armed 409 face is "
        "pinned in the auth matrix."
    ),
    "GET /api/events": (
        "SSE stream, not a JSON response — behaviour contract lives in "
        "spec/sse.md; the auth matrix probes its status face."
    ),
    "POST /api/members/{member_id}/refocus": (
        "online-only: the happy face needs a live SSE member (out of black-box "
        "batch scope); its offline 409 is pinned in test_error_envelope.py."
    ),
    "POST /api/self/refocus": (
        "restart_self: the happy face needs a live SSE session with a stamped "
        "boot_ts (online-only + minimum-liveness floor, out of black-box batch "
        "scope); its offline 409 is pinned in the auth matrix, and the online "
        "200 stamp + 429 liveness refusal in the server unit tests "
        "(api_members_restartself_test.go)."
    ),
    "POST /api/machines/renew-credential": (
        "the positive face needs a WARDEN identity: the endpoint names no target "
        "and mints for the caller's own verified sub, so owner/agent — the only "
        "identities this file has — get the 403 refusal, not the renewal. The "
        "warden 200, the machine_id it reports and the 403 for every non-machine "
        "principal are pinned in the auth matrix (which does have that identity), "
        "and the credential's usability plus the removed-machine refusal in the "
        "server unit tests (api_machines_renew_tfc53_test.go)."
    ),
    "POST /api/machines/channel-key": (
        "the positive face needs a WARDEN identity (owner/agent get the 403); the "
        "warden 200 is pinned in the auth matrix, and first-wins, the 409 + conflict "
        "mark for a second or removed key, and the idempotent re-registration in the "
        "server unit tests (channel_keys_test.go)."
    ),
    "GET /api/channel/status": (
        "covered by the auth matrix (admin_agent and owner 200) and its body by "
        "the server unit tests (channel_enforce_test.go)."
    ),
    "POST /api/channel/enforce": (
        "the positive face must arrive THROUGH the encrypted channel and revokes "
        "every credential the harness holds; pinned in channel_enforce_test.go."
    ),
    "POST /api/channel/join/start": (
        "OPAQUE messages made from the password by a client library; pinned in "
        "channel_join_test.go."
    ),
    "POST /api/channel/join/finish": (
        "needs a live OPAQUE session from join/start; pinned in channel_join_test.go."
    ),
    "POST /api/machines/channel-join": (
        "redeemed only inside a join connection of the encrypted channel "
        "(WebSocket carrying TLS 1.3, ALPN officraft-join/1), which httpx cannot "
        "open; the positive face and its refusals are pinned in "
        "api_machine_join_test.go."
    ),
    "POST /api/channel/join/passkey/start": (
        "answered only inside a join connection of the encrypted channel "
        "(WebSocket carrying TLS 1.3, ALPN officraft-join/1), which httpx cannot "
        "open; the positive face and its refusals are pinned in "
        "channel_join_passkey_test.go."
    ),
    "POST /api/channel/join/passkey/finish": (
        "needs a join connection and a WebAuthn assertion over the start answer's "
        "challenge; pinned in channel_join_passkey_test.go."
    ),
    "POST /api/machines/install-command": (
        "its 200 face is the auth matrix owner cell; the command text, the "
        "hashes and the join it authorises are pinned in api_machine_join_test.go."
    ),
    "POST /api/channel/machine-credential": (
        "issued only through the encrypted channel (WebSocket carrying TLS 1.3 "
        "with a registered machine key), which httpx cannot open; the positive "
        "face and the direct/browser/revoked/conflict refusals are pinned in the "
        "server unit tests (channel_credentials_test.go)."
    ),
    "POST /api/channel/member-credential": (
        "issued only through the encrypted channel, which httpx cannot open; the "
        "positive face and the not-on-this-machine refusal are pinned in the "
        "server unit tests (channel_credentials_test.go)."
    ),
    "GET /api/channel": (
        "WebSocket upgrade carrying TLS 1.3, not an HTTP JSON face; its plain-GET "
        "426 is pinned in the auth matrix public table and the channel behaviour "
        "in the server unit tests (channel_gateway_test.go)."
    ),
    # Runtime login: one reason for all five rows.
    "POST /api/machines/{machine_id}/runtime-login": _RUNTIME_LOGIN_SKIP,
    "GET /api/machines/{machine_id}/runtime-login/{login_id}": _RUNTIME_LOGIN_SKIP,
    "POST /api/machines/{machine_id}/runtime-login/{login_id}/code": _RUNTIME_LOGIN_SKIP,
    "POST /api/machines/{machine_id}/runtime-login/{login_id}/cancel": _RUNTIME_LOGIN_SKIP,
    "POST /api/monitoring/runtime-login": _RUNTIME_LOGIN_SKIP,
    # Runtime upgrade: one reason for all three rows.
    "POST /api/machines/{machine_id}/disk-cleanup/ask-assistant": (
        "the positive face needs a machine that is online on the event stream and "
        "has reported its disk usage; this file has no SSE warden. The message, "
        "the repeat press and each refusal are pinned in the server tests "
        "(disk_cleanup_ask_test.go); the offline 409 and the authz faces are in "
        "the auth matrix."
    ),
    "POST /api/machines/{machine_id}/runtime-upgrade": _RUNTIME_UPGRADE_SKIP,
    "GET /api/machines/{machine_id}/runtime-upgrade/{upgrade_id}": _RUNTIME_UPGRADE_SKIP,
    "POST /api/monitoring/runtime-upgrade": _RUNTIME_UPGRADE_SKIP,
    "POST /api/machines/{machine_id}/bootstrap-here": (
        "positive face runs `ocwarden install` on the HOST under test — a side "
        "effect the black-box harness must not trigger (matrix DEGRADED row)."
    ),
    "POST /api/machines/{machine_id}/teardown-here": (
        "no positive face EXISTS any more (T-42a0): the route refuses every "
        "target — the server-local machine because retiring it revokes "
        "credentials fleet-wide, any other machine because the verb carries no "
        "machine selector and cannot reach it. Both 409s and the ordering "
        "(unknown id still resolves to 404 first) are pinned in the server unit "
        "tests (api_machines_teardown_target_t42a0_test.go); the authz faces are "
        "fully asserted in the matrix."
    ),
    "POST /api/theme/fetch": (
        "the positive face needs an EXTERNAL http origin serving a valid theme "
        "bundle — the black-box harness is deliberately hermetic (same reason "
        "$OC_RELEASE_SITE_BASE is pinned unroutable), and standing a second "
        "server up for one row would trade that away. The format 422 is pinned "
        "in the auth matrix; the fetch-and-import path end to end, the timeout "
        "and size ceilings, and the theme-shape validation are pinned in the "
        "server unit tests (api_theme_fetch_t29c7_test.go) against a real "
        "httptest origin."
    ),
    "POST /api/update/upgrade": (
        "the positive face needs a reachable GitHub release site holding a "
        "newer published release — the harness pins $OC_RELEASE_SITE_BASE "
        "unroutable on purpose (hermeticity). The no-newer-known 409 is pinned "
        "in the auth matrix owner cell and test_upgrade_no_newer_conflicts "
        "below; the precondition and execution semantics (pin → download → "
        "verify against the release's signed list → swap → restart, failures 502 with "
        "the old binary untouched) in the server unit tests "
        "(update_check_test.go / upgrade_test.go)."
    ),
    "GET /api/outsource-workers/{id}/boot-context": (
        "T-ba6b initial-prompt preview: the positive face needs a LIVE worker "
        "row + its bound task, mintable only by the Phase 2 assignment scheduler "
        "(no black-box mint path — the common member GET is covered separately). "
        "The below-owner-403 / owner-404 faces are pinned in the auth "
        "matrix; the re-assembled boot-context fold (no codename, task or "
        "identity, never a token, unknown-worker 404) in the server unit tests "
        "(api_outsource_behavior_test.go, TestGetWorkerBootContext / "
        "TestGetWorkerBootContext_UnknownWorker404)."
    ),
    "POST /api/members/{member_id}/accelerated-stop": (
        "T-ed79 owner 加速停止 (the middle rung): every face of it needs a member "
        "with a LIVE SSE session AND an already-open wind-down — the endpoint 409s "
        "without both, and this black-box suite can mint neither. The 409s "
        "(no session / nothing winding down / a forced epoch), the re-stamped "
        "anchor, the refocus_op=accelerated_stop write and the deadline the tick "
        "then collects on are pinned in the server unit tests "
        "(accelerated_stop_endpoint_ted79_test.go)."
    ),
    "GET /api/docs/assets/{name}": (
        "probed with a missing asset name (404 across identities) in the auth "
        "matrix — a positive face would couple this suite to O-46's exact image "
        "filenames under docs/guide/assets. The serve + content-type round-trip "
        "is pinned decoupled in the server unit tests (api_docs_test.go, "
        "TestReadDocAssetFromServesBytesWithContentType)."
    ),
}


def _expect(r: httpx.Response, predicate: Callable[[Any], Any]) -> None:
    data = r.json()
    assert predicate(data), f"semantic check failed on: {json.dumps(data)[:500]}"


def _check_happy_step_inserted(ctx: HCtx, r: httpx.Response) -> None:
    data = r.json()
    assert data["steps_total"] == 1 and data["progress_total"] == 1, data
    assert data["progress_done"] == 0 and data["step_id"], data
    steps = ctx.client.get(
        f"/api/tasks/{data['task_id']}", headers=_auth(ctx.agent.token)
    ).json()["steps"]
    assert [s["id"] for s in steps] == [data["step_id"]], steps
    # The whole stored row, not just the two easiest fields: a handler that
    # dropped the dod or opened the row as a gate would pass a name-and-status
    # check. Everything the request did not name comes back at its zero value.
    assert steps[0]["name"] == "conf happy inserted", steps
    assert steps[0]["dod"] == "asserted", steps
    assert steps[0]["status"] == "pending", steps
    assert steps[0]["is_gate"] is False, steps
    assert steps[0]["parallel_group"] == "", steps
    assert steps[0]["reply_card_id"] == "", steps
    assert steps[0]["reply_card_status"] == "", steps
    assert steps[0]["waiting_reason"] == "", steps
    assert steps[0]["order_idx"] == 0, steps


def _check_happy_step_deleted(ctx: HCtx, r: httpx.Response) -> None:
    data = r.json()
    assert data["steps_total"] == 1 and data["progress_total"] == 1, data
    assert data["progress_done"] == 0, data
    steps = ctx.client.get(
        f"/api/tasks/{data['task_id']}", headers=_auth(ctx.agent.token)
    ).json()["steps"]
    assert [s["name"] for s in steps] == ["conf happy b"], steps
    assert steps[0]["status"] == "pending", steps


def _check_happy_steps_reordered(ctx: HCtx, r: httpx.Response) -> None:
    data = r.json()
    assert data["steps_total"] == 2 and data["progress_total"] == 2, data
    steps = ctx.client.get(
        f"/api/tasks/{data['task_id']}", headers=_auth(ctx.agent.token)
    ).json()["steps"]
    assert [s["id"] for s in steps] == list(ctx._reorder_step_ids), steps
    assert [s["name"] for s in steps] == ["conf happy b", "conf happy a"], steps


# ── plumbing ─────────────────────────────────────────────────────────────────

_MANIFEST: list[dict[str, str]] = json.loads(
    (HERE / "routes_manifest.json").read_text(encoding="utf-8")
)
_MANIFEST_KEYS = [f"{r['method']} {r['path']}" for r in _MANIFEST]


def _response_schema(method: str, template: str, status: int) -> Any:
    op = SPEC["paths"][template][method.lower()]
    resp = op["responses"][str(status)]
    return resp.get("content", {}).get("application/json", {}).get("schema")


_PARAMS = [
    pytest.param(key, id=key.replace(" ", ":"))
    for key in _MANIFEST_KEYS
    if key in HAPPY
]


@pytest.mark.parametrize("route_key", _PARAMS)
def test_rest_happy(hctx: HCtx, route_key: str) -> None:
    method, template = route_key.split(" ", 1)
    row = HAPPY[route_key]
    path = row.path(hctx) if callable(row.path) else (row.path or template)
    assert "{" not in path, f"unresolved path template for {route_key}: {path}"

    body = row.body(hctx) if callable(row.body) else row.body
    kwargs: dict[str, Any] = {"headers": _auth(hctx.token(row.identity))}
    if isinstance(body, (bytes, bytearray)):
        kwargs["content"] = bytes(body)  # raw octet-stream rows (upload)
    elif body is not None:
        kwargs["json"] = body
    r = hctx.client.request(method, path, **kwargs)

    assert r.status_code == row.status, (
        f"{route_key} happy face: expected {row.status}, "
        f"got {r.status_code} {r.text[:300]}"
    )

    if row.nonjson:
        assert row.check is not None, f"{route_key}: nonjson row needs a check"
    else:
        schema = _response_schema(method, template, row.status)
        assert schema is not None and schema != {}, (
            f"{route_key}: spec declares no JSON schema — mark the row nonjson "
            "with a reason instead of silently skipping shape validation"
        )
        problems = violations(r.json(), schema, SPEC)
        assert not problems, (
            f"{route_key}: response does not conform to spec/openapi.json:\n  "
            + "\n  ".join(problems)
        )

    if row.check is not None:
        row.check(hctx, r)


# ── extra semantic pin the table cannot express (two-faced bootstrap) ────────


def test_bootstrap_with_member_mints_token(hctx: HCtx) -> None:
    """lifecycle.md §2.3: bootstrap WITH member_id (a warden spawn) returns a
    freshly minted member JWT — non-null, and it must actually authenticate."""
    member_id = hctx.fresh_member()
    r = hctx.client.post(
        "/api/bootstrap",
        json={"member_id": member_id},
        headers=_auth(hctx.owner_token),
    )
    assert r.status_code == 200, r.text
    token = r.json()["token"]
    assert isinstance(token, str) and token, "spawn bootstrap must mint a token"
    probe = hctx.client.get("/api/members", headers=_auth(token))
    assert probe.status_code == 200, "minted bootstrap token failed to authenticate"


def test_update_task_status_route_is_gone(hctx: HCtx) -> None:
    """T-8449: the retired task-level status report route is REMOVED from the
    wire — the executor's report lands on no handler at all (404), and the task
    never mutates. (The step-level report route stays — the derivation input.)"""
    task_id = _happy_task(hctx)
    h = _auth(hctx.agent.token)
    r = hctx.client.post(
        f"/api/tasks/{task_id}/status", json={"status": "in_progress"}, headers=h)
    assert r.status_code == 404, (
        f"POST /api/tasks/{{id}}/status must be gone (404), got "
        f"{r.status_code} {r.text[:200]}")
    # Nothing mutated — the task is still not_started.
    got = hctx.client.get(f"/api/tasks/{task_id}", headers=_auth(hctx.owner_token))
    assert got.status_code == 200 and got.json()["status"] == "not_started", got.text


def test_claim_code_is_single_use(hctx: HCtx) -> None:
    """A claim code redeems exactly once: onboard → claim 200 (token bound to
    the onboarded machine) → the SAME code again is a flat 401."""
    ob = _onboard_claim(hctx)
    r = hctx.client.post("/api/machines/claim", json={"code": ob["claim_code"]})
    assert r.status_code == 200, r.text
    data = r.json()
    assert data["machine_id"] == ob["machine_id"], data
    again = hctx.client.post("/api/machines/claim", json={"code": ob["claim_code"]})
    assert again.status_code == 401, (
        f"a spent claim code must 401, got {again.status_code} {again.text[:200]}"
    )


def test_install_sh_code_variant_claims_before_download(hctx: HCtx) -> None:
    """install.sh?code= serves the claim-code variant: a HEAD probe of the
    warden binary route runs FIRST (a server answering 404 or 503 must not burn
    the one-time code), then the code is templated into a POST /api/machines/claim
    exchange that runs BEFORE the binary download, and sed joins the tool
    precheck. The legacy ?token= variant is pinned untouched by the
    GET /install.sh happy row."""
    r = hctx.client.get("/install.sh?code=conf-happy-claim-code")
    assert r.status_code == 200, r.text
    assert r.headers.get("content-type", "").startswith("text/plain"), r.headers
    body = r.text
    assert '"code":"conf-happy-claim-code"' in body, "code not templated into the claim body"
    assert "for tool in tmux curl sed; do" in body, "sed missing from the precheck"
    url_at = body.find('WARDEN_URL="')
    probe_at = body.find("curl -sI ")
    claim_at = body.find("/api/machines/claim")
    # the double quote skips the '# Usage: curl -fsSL ...' comment line
    download_at = body.find('curl -fsSL "')
    assert 0 <= url_at < probe_at < claim_at, "the binary probe must precede the claim exchange"
    assert claim_at < download_at, "the claim exchange must precede the binary download"
    assert "/api/warden/binary?os=$OC_OS&arch=$OC_ARCH" in body[url_at:probe_at], (
        "the probed and downloaded warden must be the one for this machine's platform"
    )
    assert '"$WARDEN_URL"' in body[probe_at:claim_at], "the probe must hit the platform's binary route"
    assert body[download_at:].startswith('curl -fsSL "$WARDEN_URL"'), "the download must fetch the probed URL"


# ELF e_machine values and the Mach-O arm64 header, as each platform's
# executable begins.
_PLATFORM_HEADERS = {
    ("linux", "amd64"): lambda b: b[:4] == b"\x7fELF" and b[18:20] == b"\x3e\x00",
    ("linux", "arm64"): lambda b: b[:4] == b"\x7fELF" and b[18:20] == b"\xb7\x00",
    ("darwin", "arm64"): lambda b: b[:8] == b"\xcf\xfa\xed\xfe\x0c\x00\x00\x01",
}


def test_binaries_signature_without_a_signed_list(hctx: HCtx) -> None:
    """A server built from source has no signed list of its member programs. The
    404 must not be cached: every machine would refuse the next programs."""
    r = hctx.client.get("/api/binaries/signature")
    assert r.status_code == 404, r.text[:200]
    assert r.headers["cache-control"] == "no-store"
    assert r.json() == {
        "error": {
            "code": "not_found",
            "message": "this server was built without a signed list of its member programs",
        }
    }, r.text


def test_binary_downloads_serve_the_requested_platform(hctx: HCtx) -> None:
    """os/arch pick which platform's build the binary routes stream; without
    them the server's own platform is served, and a platform the server does
    not carry is a 404 in the unified error envelope."""
    for route, binary in (("/api/warden/binary", "ocwarden"), ("/api/agent/binary", "ocagent")):
        bodies = []
        for (goos, goarch), is_platform in _PLATFORM_HEADERS.items():
            r = hctx.client.get(f"{route}?os={goos}&arch={goarch}")
            assert r.status_code == 200, f"{route} {goos}/{goarch}: {r.status_code} {r.text[:200]}"
            assert is_platform(r.content), f"{route} {goos}/{goarch} served another platform's executable"
            bodies.append(r.content)
        plain = hctx.client.get(route)
        assert plain.status_code == 200, plain.text[:200]
        assert plain.content in bodies, f"{route} without os/arch served none of the carried platforms"
        missing = hctx.client.get(f"{route}?os=windows&arch=amd64")
        assert missing.status_code == 404, missing.text[:200]
        assert missing.json() == {
            "error": {"code": "not_found", "message": f"this server carries no {binary} binary for windows/amd64"}
        }, missing.text


# ── machine placement: an explicit machine id, or nothing ────────────────────


def _desired_machine(hctx: HCtx, member_id: str) -> str:
    r = hctx.client.get(f"/api/members/{member_id}", headers=_auth(hctx.owner_token))
    assert r.status_code == 200, r.text
    return r.json()["desired_machine_id"]


def test_relocate_requires_a_machine_that_resolves(hctx: HCtx) -> None:
    """Placement is an EXPLICIT decision: relocate takes a real machine id, and
    since the owner ruling of 2026-07-27 it takes NOTHING ELSE. Every other
    non-blank value — the retired "auto" spelling included — is the same honest
    404 a typo'd id has always been, so a member can never be pinned to a
    destination dispatch cannot reach; and "" is no longer the unpin it used to
    be (that made the pin-destroying form the one you got by forgetting a
    field), it is a 400 that leaves the pin exactly where it was."""
    member_id = hctx.fresh_member()
    h = _auth(hctx.owner_token)
    before = _desired_machine(hctx, member_id)
    for bad in ("auto", "warden-nope"):
        r = hctx.client.post(
            f"/api/members/{member_id}/relocate", json={"machine_id": bad}, headers=h)
        assert r.status_code == 404, f"{bad!r}: {r.status_code} {r.text[:200]}"
        assert _desired_machine(hctx, member_id) == before, (
            f"a refused relocate must leave the pin untouched ({bad!r})")
    # Sentinel: a REAL machine still lands, so the refusals above are the rule
    # and not a broken fixture.
    r = hctx.client.post(
        f"/api/members/{member_id}/relocate",
        json={"machine_id": hctx.machine_id}, headers=h)
    assert r.status_code == 200, r.text
    # T-91: the relocate answers a receipt, so the sentinel reads the pin back
    # through the same helper the refusals above use — one way of asking, one
    # thing being asked, instead of the write's own echo for the positive case
    # and a re-read for the negative ones.
    assert _desired_machine(hctx, member_id) == hctx.machine_id, (
        "a relocate that answered 200 did not land the pin")
    # "" is a semantic refusal (400) and the pin survives; an ABSENT key is the
    # missing-required-field face (422). Both leave the machine just pinned.
    for body, want in (({"machine_id": ""}, 400), ({}, 422)):
        r = hctx.client.post(
            f"/api/members/{member_id}/relocate", json=body, headers=h)
        assert r.status_code == want, f"{body!r}: {r.status_code} {r.text[:200]}"
        assert _desired_machine(hctx, member_id) == hctx.machine_id, (
            f"a refused relocate must leave the pin untouched ({body!r})")


def test_activate_requires_a_machine_that_resolves(hctx: HCtx) -> None:
    """activate's machine bind is held to the SAME rule as relocate: a non-blank
    machine_id must resolve. It matters most here because activate flips
    desired_state online in the same call — a refused bind must leave BOTH the
    pin and the desired_state untouched, never a member that wants to be online
    on a machine that does not exist."""
    member_id = hctx.fresh_member()
    h = _auth(hctx.owner_token)
    before = hctx.client.get(f"/api/members/{member_id}", headers=h).json()
    for bad in ("auto", "warden-nope"):
        r = hctx.client.post(
            f"/api/members/{member_id}/activate", json={"machine_id": bad}, headers=h)
        assert r.status_code == 404, f"{bad!r}: {r.status_code} {r.text[:200]}"
        got = hctx.client.get(f"/api/members/{member_id}", headers=h).json()
        assert got["desired_machine_id"] == before["desired_machine_id"], (
            f"a refused activate must leave the pin untouched ({bad!r})")
        assert got["desired_state"] != "online", (
            f"a refused activate must not wake the member ({bad!r})")
    # Sentinel: a REAL machine activates and pins in one call.
    r = hctx.client.post(
        f"/api/members/{member_id}/activate",
        json={"machine_id": hctx.machine_id}, headers=h)
    assert r.status_code == 200, r.text
    # T-91: the activate answers a receipt, so both halves of the sentinel are
    # read back off the member row — the same face the refusals above are
    # checked through, instead of the write's own echo for this one case.
    landed = hctx.client.get(f"/api/members/{member_id}", headers=h).json()
    assert landed["desired_machine_id"] == hctx.machine_id, landed
    assert landed["desired_state"] == "online", landed


def test_outsource_worker_relocate_requires_a_machine_that_resolves(
    hctx: HCtx,
) -> None:
    """The worker FACE of the member rule. T-197 folded the worker-namespaced
    relocate route away, so an ``ow-`` id now travels the SAME
    ``/api/members/{id}/relocate`` door as a staff id — and this pins that the
    fold did not reorder the two resolves behind it: the machine is still
    resolved BEFORE the row. No black-box path mints a worker, so the positive
    face is DEGRADED to "the machine resolve passed and the ROW is what 404s" —
    distinguishable because a refused machine names the machine in the error
    message, while a resolved one names the missing member."""
    h = _auth(hctx.owner_token)
    for bad in ("auto", "warden-nope"):
        r = hctx.client.post(
            "/api/members/ow-nope/relocate",
            json={"machine_id": bad}, headers=h)
        assert r.status_code == 404, f"{bad!r}: {r.status_code} {r.text[:200]}"
        assert f"machine '{bad}' not found" in r.text, r.text
    r = hctx.client.post(
        "/api/members/ow-nope/relocate",
        json={"machine_id": hctx.machine_id}, headers=h)
    assert r.status_code == 404, r.text
    assert "machine" not in r.json()["error"]["message"], (
        "a resolvable machine must let the request reach the worker resolve")


# ── share-sig semantics (the ?sig= third auth path on the blob GET) ─────────


def _share_url(hctx: HCtx, att_id: str) -> str:
    r = hctx.client.get(
        f"/api/chat/attachments/{att_id}/share-link",
        headers=_auth(hctx.owner_token),
    )
    assert r.status_code == 200, r.text
    return r.json()["url"]


def _second_attachment(hctx: HCtx) -> str:
    """Seed a SECOND attachment (distinct from ctx.attachment()) so the
    single-file-grant face has a foreign blob to aim the sig at."""
    r = hctx.client.post(
        "/api/chat",
        json={
            "to": hctx.agent.member_id,
            "body": "share-sig foreign blob seed",
            "attachments": [
                {"data_b64": _PNG_B64, "filename": "conf2.png", "mime": "image/png"}
            ],
        },
        headers=_auth(hctx.owner_token),
    )
    assert r.status_code == 200, r.text
    return r.json()["attachments"][0]["id"]


def test_share_sig_serves_blob_without_credentials(hctx: HCtx) -> None:
    """A share link works BARE — no Authorization header, no ?token= — and
    returns the exact stored bytes."""
    att_id, payload = hctx.attachment()
    r = hctx.client.get(_share_url(hctx, att_id))
    assert r.status_code == 200, r.text
    assert r.content == payload, "share-sig fetch did not round-trip the bytes"


def test_share_sig_rejects_tampered_sig(hctx: HCtx) -> None:
    att_id, _ = hctx.attachment()
    url = _share_url(hctx, att_id)
    good_sig = url.split("sig=", 1)[1]
    bad_sig = good_sig[:-1] + ("A" if good_sig[-1] != "A" else "B")
    r = hctx.client.get(f"/api/chat/attachment/{att_id}?sig={bad_sig}")
    assert r.status_code == 401, f"tampered sig must 401, got {r.status_code}"
    assert hctx.client.get(f"/api/chat/attachment/{att_id}?sig=").status_code == 401


def test_share_sig_grants_exactly_one_attachment(hctx: HCtx) -> None:
    """The sig is an HMAC over ONE attachment id: replaying it against any
    other blob id is a 401 — a leaked link never widens into a second file."""
    att_id, _ = hctx.attachment()
    other_id = _second_attachment(hctx)
    assert other_id != att_id
    sig = _share_url(hctx, att_id).split("sig=", 1)[1]
    r = hctx.client.get(f"/api/chat/attachment/{other_id}?sig={sig}")
    assert r.status_code == 401, f"foreign-blob sig must 401, got {r.status_code}"


def test_share_sig_ignored_on_other_routes(hctx: HCtx) -> None:
    """?sig= is a credential ONLY on the blob GET: every other gated route
    stays 401 deny-by-default (the sig never becomes a general token)."""
    att_id, _ = hctx.attachment()
    sig = _share_url(hctx, att_id).split("sig=", 1)[1]
    for path in (
        f"/api/chat/attachments/{att_id}/share-link?sig={sig}",
        f"/api/chat?sig={sig}",
        f"/api/members?sig={sig}",
    ):
        r = hctx.client.get(path)
        assert r.status_code == 401, f"{path}: expected 401, got {r.status_code}"


def test_share_sig_never_shadows_a_bad_bearer(hctx: HCtx) -> None:
    """Precedence pin: a PRESENT bearer credential (header or ?token=) is
    verified as a token and a bad one stays 401 — it never falls through to a
    valid ?sig= riding the same request."""
    att_id, _ = hctx.attachment()
    sig = _share_url(hctx, att_id).split("sig=", 1)[1]
    r = hctx.client.get(
        f"/api/chat/attachment/{att_id}?sig={sig}",
        headers={"Authorization": "Bearer not-a-jwt"},
    )
    assert r.status_code == 401, f"bad bearer + good sig must 401, got {r.status_code}"
    r = hctx.client.get(f"/api/chat/attachment/{att_id}?token=not-a-jwt&sig={sig}")
    assert r.status_code == 401, f"bad ?token= + good sig must 401, got {r.status_code}"


# ── owner second factor: the whole ceremony, over the real wire ──────────────


def test_mfa_full_ceremony(hctx: HCtx) -> None:
    """enroll → activate → login-with-code → replay refused → disable.

    🔴 SELF-CLEANING BY CONSTRUCTION. This test ARMS the owner's second factor
    on the shared install, so it MUST disarm it again — while it is armed, every
    /api/login in the run needs a code. The disable is therefore not an
    afterthought assertion but the thing that keeps the rest of the suite
    honest, and the finally block guarantees it runs even when an assertion
    above it fails. That is also why the positive activate/disable faces are not
    ordinary HAPPY rows: a table row cannot guarantee its own cleanup.

    The codes are computed independently from RFC 6238 (see _totp_code) — this
    is the suite's proof that an ordinary authenticator app interoperates.

    ⚠️ THE SHARED FAILURE BUDGET THIS DOCSTRING USED TO WARN ABOUT NO LONGER
    EXISTS, and the warning is kept in negative form because it is exactly the
    kind of thing someone re-derives from an old memory. There is no attempt
    counter, no free allowance and no backoff any more (T-19 §0): the brake is a
    concurrency cap plus, on the PUBLIC seams only, a fixed per-refusal wait. So
    a refusal here no longer costs a later step anything, and the `finally`
    disable can no longer throttle ITSELF into a 429 — which two earlier versions
    of this test managed to do, leaving the factor ARMED and cascading into every
    later login fixture in the run.

    What a refusal DOES still cost is wall-clock, and only on the two public
    seams: a failed /api/login here waits out the server's refusal floor before
    answering. The mfa activate/disable refusals below are owner-gated and take
    no floor at all, so they are as fast as they ever were.
    """
    owner = _auth(hctx.owner_token)
    password = os.environ["OC_OWNER_PASSWORD"]

    # 🔴 THE STEP BUDGET. Codes are single-use (the server advances a replay
    # floor past every step it accepts) and only the current step ±1 is ever
    # accepted — three slots, and this ceremony consumes exactly three:
    #
    #   activate → step-1     login → step+0     disable → step+1
    #
    # They MUST be strictly increasing (each must clear the floor the previous
    # one left) and all three must stay inside the window, which is why the run
    # aligns to a fresh step first. This is real product behaviour, not a test
    # trick: an owner who logs in and immediately disables MFA must also wait
    # for their authenticator to roll over to a code they have not spent.
    _totp_align_to_step_start()

    # The ship-dark flag gates SET-UP, and its default is OFF — an install that
    # never opts in is untouched by this feature, so enrol would answer 403
    # without this. Offering it arms nothing.
    r = hctx.client.post("/api/auth/mfa/offer", json={"offered": True}, headers=owner)
    assert r.status_code == 200, f"offer: {r.status_code} {r.text}"
    assert r.json()["offered"] is True, r.json()
    assert r.json()["enrolled"] is False, "offering the feature must not arm anything"

    # ── enroll: an INERT pending secret ──────────────────────────────────────
    r = hctx.client.post("/api/auth/mfa/enroll", headers=owner)
    assert r.status_code == 200, f"{r.status_code} {r.text}"
    enrolled = r.json()
    secret = enrolled["secret"]
    assert enrolled["enrolled"] is False, "enroll must not arm the factor"

    # Nothing is armed yet, so the public probe must still say so and a
    # password-only login must still work.
    probe = hctx.client.get("/api/auth/status").json()
    assert probe["mfa_required"] is False, probe
    assert (
        hctx.client.post("/api/login", json={"password": password}).status_code == 200
    ), "a pending (unproven) secret must not gate login"

    # 🔴 The owner token alone must NOT be able to arm a factor. A stolen token
    # could otherwise enrol a secret the attacker controls and activate it,
    # leaving the real owner locked out until someone runs `ocserverd
    # mfa-disable` on the host — strictly worse than the pre-MFA baseline.
    r = hctx.client.post(
        "/api/auth/mfa/activate",
        json={"password": "conf-definitely-wrong", "code": _totp_code(secret, step_offset=-1)},
        headers=owner,
    )
    assert r.status_code == 401, f"activate with a wrong password: {r.status_code} {r.text}"
    assert (
        hctx.client.get("/api/auth/status").json()["mfa_required"] is False
    ), "a factor was armed WITHOUT the password"

    armed = False
    try:
        # ── activate: prove a code, arming the factor ────────────────────────
        activation_code = _totp_code(secret, step_offset=-1)
        r = hctx.client.post(
            "/api/auth/mfa/activate",
            json={"password": password, "code": activation_code},
            headers=owner,
        )
        assert r.status_code == 200, f"activate: {r.status_code} {r.text}"
        armed = True
        assert r.json()["enrolled"] is True
        # The ACTIVE secret must never be echoed back — otherwise a stolen owner
        # token could read out the enrolment and clone the factor.
        assert r.json()["secret"] is None, r.json()
        assert r.json()["otpauth_uri"] is None, r.json()

        # The public probe now tells the login wall to render a code field.
        assert hctx.client.get("/api/auth/status").json()["mfa_required"] is True

        # ── login now REQUIRES the code ─────────────────────────────────────
        assert (
            hctx.client.post("/api/login", json={"password": password}).status_code
            == 401
        ), "password alone must not log in while a factor is armed"

        # The next slot up: activation SPENT step-1, so the code that armed the
        # factor cannot also open a session.
        login_code = _totp_code(secret, step_offset=0)
        r = hctx.client.post(
            "/api/login", json={"password": password, "code": login_code}
        )
        assert r.status_code == 200, f"two-factor login: {r.status_code} {r.text}"
        assert r.json()["token"], r.json()

        # ── the flag is a ROLLOUT switch, not a bypass ───────────────────────
        # Withdraw the feature while the factor is ARMED. Login must still demand
        # the code: if this ever stops holding, anyone holding a stolen owner
        # token could simply turn the feature off and walk past the second factor
        # that exists to stop exactly that.
        r = hctx.client.post("/api/auth/mfa/offer", json={"offered": False}, headers=owner)
        assert r.status_code == 200, f"withdraw: {r.status_code} {r.text}"
        assert r.json()["enrolled"] is True, "withdrawing the feature disarmed the factor"
        assert (
            hctx.client.get("/api/auth/status").json()["mfa_required"] is True
        ), "mfa_required went false while a factor is armed — the wall would hide the code field"
        assert (
            hctx.client.post("/api/login", json={"password": password}).status_code == 401
        ), "password alone logged in while the feature was withdrawn — the flag is a bypass"
        hctx.client.post("/api/auth/mfa/offer", json={"offered": True}, headers=owner)

        # ── the replay guard: that same code must not work twice ─────────────
        r = hctx.client.post(
            "/api/login", json={"password": password, "code": login_code}
        )
        assert r.status_code == 401, (
            f"a REPLAYED code logged in again ({r.status_code}) — the single-use "
            "floor is not holding"
        )

        # A wrong password with a right code is refused the same way, and the
        # refusal must not disclose WHICH half failed.
        # A failed login does NOT spend the step (the password is checked first
        # and short-circuits), so borrowing the disable slot here is safe.
        wrong_pwd = hctx.client.post(
            "/api/login",
            json={
                "password": "conf-definitely-wrong",
                "code": _totp_code(secret, step_offset=1),
            },
        )
        wrong_code = hctx.client.post(
            "/api/login", json={"password": password, "code": "000000"}
        )
        assert wrong_pwd.status_code == wrong_code.status_code == 401
        assert wrong_pwd.json() == wrong_code.json(), (
            "the refusal distinguishes a wrong password from a wrong code, which "
            f"confirms a correct password: {wrong_pwd.json()} vs {wrong_code.json()}"
        )
    finally:
        if armed:
            # Disarm with BOTH factors, using the LAST unspent slot in the
            # window (+1). Still no retry loop: a loop over offsets outside the
            # ±1 window can only fail, so it would burn the remaining window for
            # nothing. (It used to be worse than pointless — each failure spent
            # from a shared credential budget, which is how an earlier version of
            # this test throttled ITSELF into a 429 instead of disarming. That
            # budget is gone; the loop is still wrong.)
            r = hctx.client.post(
                "/api/auth/mfa/disable",
                json={"password": password, "code": _totp_code(secret, step_offset=1)},
                headers=owner,
            )
            assert r.status_code == 200, f"disable: {r.status_code} {r.text}"
            assert r.json()["enrolled"] is False
            # The install must be left EXACTLY as found, or every later login
            # fixture in this run breaks.
            assert hctx.client.get("/api/auth/status").json()["mfa_required"] is False
            assert (
                hctx.client.post(
                    "/api/login", json={"password": password}
                ).status_code
                == 200
            ), "password-only login must work again after the factor is removed"


# ── coverage teeth ───────────────────────────────────────────────────────────


def test_passkey_begin_answers_options_on_localhost(hctx: HCtx) -> None:
    """Both ceremonies begin on a localhost Host with spec-shaped options bound
    to `localhost`, and refuse the IP-address host with a 400. Nothing is stored
    by a begin, so the shared install is left as found."""
    port = hctx.client.base_url.port
    localhost = {"Host": f"localhost:{port}"}

    r = hctx.client.post(
        "/api/auth/passkeys/register/begin",
        headers={**_auth(hctx.owner_token), **localhost},
        json={"current_password": os.environ["OC_OWNER_PASSWORD"]},
    )
    assert r.status_code == 200, r.text[:300]
    problems = violations(r.json(), _response_schema("POST", "/api/auth/passkeys/register/begin", 200), SPEC)
    assert not problems, problems
    options = r.json()["options"]
    assert options["rp"]["id"] == "localhost", options
    assert options["authenticatorSelection"]["userVerification"] == "required", options
    assert options["authenticatorSelection"]["residentKey"] == "required", options

    r = hctx.client.post("/api/auth/passkey-login/begin", headers=localhost)
    assert r.status_code == 200, r.text[:300]
    problems = violations(r.json(), _response_schema("POST", "/api/auth/passkey-login/begin", 200), SPEC)
    assert not problems, problems
    assert r.json()["options"]["rpId"] == "localhost", r.json()
    assert r.json()["expires_in"] == 300, r.json()

    r = hctx.client.post("/api/auth/passkey-login/begin")
    assert r.status_code == 400, r.text[:300]
    assert "localhost" in r.json()["error"]["message"], r.json()

    r = hctx.client.get("/api/auth/status", headers=localhost)
    assert r.json()["passkey_login_available"] is True, r.json()
    r = hctx.client.get("/api/auth/status")
    assert r.json()["passkey_login_available"] is False, r.json()


def test_activate_after_set_conflicts(hctx: HCtx) -> None:
    """Once a password is set, activate is a flat 409 — the claim token is
    never consulted (no oracle for guessing it) and the credential is
    untouched."""
    r = hctx.client.post(
        "/api/auth/activate",
        json={
            "password": "conf-stomp-password",
            "claim_token": "conf-any-token",
            "display_language": "en",
        },
    )
    assert r.status_code == 409, f"{r.status_code} {r.text}"
    login = hctx.client.post(
        "/api/login", json={"password": os.environ["OC_OWNER_PASSWORD"]}
    )
    assert login.status_code == 200, "the credential must be untouched"


def test_upgrade_no_newer_conflicts(hctx: HCtx) -> None:
    """With GitHub unreachable (the harness pins $OC_RELEASE_SITE_BASE at an
    unroutable loopback) no newer release is ever known, so the owner's
    explicit upgrade trigger is an honest 409 — never a fabricated upgrade."""
    r = hctx.client.post(
        "/api/update/upgrade", headers=_auth(hctx.owner_token)
    )
    assert r.status_code == 409, f"{r.status_code} {r.text}"
    body = r.json()
    assert body["error"]["code"] == "conflict", body


def test_settings_updater_server_fields_retired(hctx: HCtx) -> None:
    """The updater-server pair (updater_url + updater_invite_code) left the
    wire with the ocupdaterd teardown (t-dc68 — updates come from GitHub
    Releases now): reads carry NEITHER field, and a PATCH writing the retired
    keys is rejected as an unknown-field validation error."""
    h = _auth(hctx.owner_token)
    r = hctx.client.get("/api/settings", headers=h)
    assert r.status_code == 200, f"{r.status_code} {r.text}"
    body = r.json()
    assert "updater_url" not in body, body
    assert "updater_invite_code" not in body, body
    assert "updater_invite_code_set" not in body, body

    r = hctx.client.patch(
        "/api/settings",
        json={
            "updater_url": "http://127.0.0.1:59999/",
            "updater_invite_code": "conf-retired-invite-code",
        },
        headers=h,
    )
    assert r.status_code == 422, f"{r.status_code} {r.text}"
    body = r.json()
    assert body["error"]["code"] == "validation_error", body
    assert "conf-retired-invite-code" not in r.text, "retired secret echoed"


def test_settings_updater_channel_toggles_roundtrip(hctx: HCtx) -> None:
    """The two software-update toggles (updater_receive_beta + updater_auto_update):
    both false on this harness (its password is seeded with the CLI, not the
    first-run claim that turns auto-update on), PATCH flips each independently
    (partial semantics), reads reflect the live value. The test restores both
    OFF so the shared instance never runs with auto-update armed."""
    h = _auth(hctx.owner_token)
    r = hctx.client.get("/api/settings", headers=h)
    assert r.status_code == 200, f"{r.status_code} {r.text}"
    body = r.json()
    assert body["updater_receive_beta"] is False, body
    assert body["updater_auto_update"] is False, body
    try:
        r = hctx.client.patch(
            "/api/settings", json={"updater_receive_beta": True}, headers=h
        )
        assert r.status_code == 200, f"{r.status_code} {r.text}"
        body = r.json()
        assert body["updater_receive_beta"] is True, body
        assert body["updater_auto_update"] is False, body  # untouched (PATCH)

        r = hctx.client.patch(
            "/api/settings", json={"updater_auto_update": True}, headers=h
        )
        assert r.status_code == 200, f"{r.status_code} {r.text}"
        body = r.json()
        assert body["updater_receive_beta"] is True, body
        assert body["updater_auto_update"] is True, body

        r = hctx.client.get("/api/settings", headers=h)
        assert r.status_code == 200
        body = r.json()
        assert body["updater_receive_beta"] is True, body
        assert body["updater_auto_update"] is True, body
    finally:
        r = hctx.client.patch(
            "/api/settings",
            json={"updater_receive_beta": False, "updater_auto_update": False},
            headers=h,
        )
        assert r.status_code == 200, f"restore failed: {r.status_code} {r.text}"
        body = r.json()
        assert body["updater_receive_beta"] is False, body
        assert body["updater_auto_update"] is False, body


def test_developer_mode_off_locks_boot_documents_but_not_the_owners_additions(
    hctx: HCtx, admin_agent: AgentIdentity
) -> None:
    """Developer mode off: every boot-document write face (replace, reset,
    restoring a retained version) is a 409 for the owner and an admin agent
    alike, the read face says so in ``developer_mode_required``, and the
    owner's additions (global context) stay writable. An admin agent may flip
    the setting itself. The test leaves developer mode on, as the session
    fixture set it, and the documents it touched at their shipped text."""
    owner = _auth(hctx.owner_token)
    admin = _auth(admin_agent.token)
    doc = "/api/boot-docs/task_ready_for_done/global"
    locked = (
        "the ready-for-done notice is locked while developer mode is off — "
        "turn on developer mode in system settings first; nothing was written"
    )
    for body in ("v1 conformance", "v2 conformance"):
        r = hctx.client.post(doc, json={"body": body}, headers=owner)
        assert r.status_code == 200, f"{r.status_code} {r.text}"
    r = hctx.client.get("/api/document-history/task_ready_for_done/global", headers=owner)
    assert r.status_code == 200, f"{r.status_code} {r.text}"
    versions = r.json()
    assert versions, "two edits retained no revision"
    restore = f"/api/document-history/task_ready_for_done/global/{versions[0]['id']}/restore"
    g = hctx.client.get("/api/global-context", headers=owner)
    assert g.status_code == 200, f"{g.status_code} {g.text}"
    additions = g.json()
    try:
        r = hctx.client.patch("/api/settings", json={"developer_mode": False}, headers=admin)
        assert r.status_code == 200, f"{r.status_code} {r.text}"
        assert r.json()["developer_mode"] is False, r.json()

        r = hctx.client.get(doc, headers=owner)
        assert r.status_code == 200, f"{r.status_code} {r.text}"
        assert r.json()["developer_mode_required"] is True, r.json()
        assert r.json()["body"] == "v2 conformance", r.json()

        for who in (owner, admin):
            for method_path, payload in (
                (doc, {"body": "refused"}),
                (doc + "/reset", None),
                (restore, None),
            ):
                r = hctx.client.post(method_path, json=payload, headers=who)
                assert r.status_code == 409, f"{method_path}: {r.status_code} {r.text}"
                assert r.json() == {"error": {"code": "conflict", "message": locked}}, r.json()
        r = hctx.client.get(doc, headers=owner)
        assert r.json()["body"] == "v2 conformance", "a refused write changed the document"

        r = hctx.client.post(
            "/api/global-context", json={"text": "conformance additions"}, headers=owner
        )
        assert r.status_code == 200, f"{r.status_code} {r.text}"
    finally:
        if additions["is_default"]:
            r = hctx.client.post("/api/global-context/reset", headers=owner)
        else:
            r = hctx.client.post(
                "/api/global-context", json={"text": additions["text"]}, headers=owner
            )
        assert r.status_code == 200, f"restore additions: {r.status_code} {r.text}"
        r = hctx.client.patch("/api/settings", json={"developer_mode": True}, headers=owner)
        assert r.status_code == 200, f"restore developer mode: {r.status_code} {r.text}"
        r = hctx.client.get(doc, headers=owner)
        assert r.json()["developer_mode_required"] is False, r.json()
        r = hctx.client.post(doc + "/reset", headers=owner)
        assert r.status_code == 200, f"reset: {r.status_code} {r.text}"


def test_theme_background_and_mode_round_trip(hctx: HCtx) -> None:
    """The outer-canvas image and its lay-down mode are wire fields (T-081b), so
    the server — not just the client validator — decides what is admissible and
    what comes back. A legal image + mode round-trips durably; the mode
    vocabulary is closed; and a mode naming a zone that carries no image is a
    422 that writes nothing (a mode alone paints nothing, so it is a mistake
    worth naming rather than ignoring).

    T-83ef moved the transport, not the claims: themes left /api/settings, so
    this exercises PUT/GET /api/themes/{id}. One shape genuinely changed — the
    write no longer echoes the bundle back (it answers a receipt, because a
    bundle carries its images), so what the write stored is checked by reading
    it, which was the durability assertion here anyway."""
    h = _auth(hctx.owner_token)
    png = (
        "data:image/png;base64,"
        "iVBORw0KGgoAAAABAAAAAQ=="  # PNG magic + filler; the gate checks magic+size
    )
    bundle = {
        "id": "conf-canvas",
        "name": "Conformance canvas",
        "colors": {"--color-bg": "#101018"},
        "backgrounds": {"canvas": png},
        "backgroundModes": {"canvas": "cover"},
    }
    try:
        r = hctx.client.put("/api/themes/conf-canvas", json=bundle, headers=h)
        assert r.status_code == 200, f"{r.status_code} {r.text}"
        assert r.json()["created"] is True, r.text

        # Durable across a re-read — an omitted passthrough would empty it here.
        r = hctx.client.get("/api/themes/conf-canvas", headers=h)
        assert r.status_code == 200, f"{r.status_code} {r.text}"
        b = r.json()
        assert b["backgrounds"] == {"canvas": png}, b
        assert b["backgroundModes"] == {"canvas": "cover"}, b

        # The mode vocabulary is CLOSED — and unlike an unknown wording code,
        # this one is not lenient: the whole bundle is refused.
        for bad in ({"canvas": "contain"}, {"topbar": "tile"}):
            r = hctx.client.put(
                "/api/themes/conf-bad-mode",
                json={
                    "id": "conf-bad-mode",
                    "name": "Bad",
                    "colors": {"--color-bg": "#101018"},
                    "backgrounds": {"canvas": png},
                    "backgroundModes": bad,
                },
                headers=h,
            )
            assert r.status_code == 422, f"{bad}: {r.status_code} {r.text}"
            assert r.json()["error"]["code"] == "validation_error", r.text

        # A mode with no image behind it is refused too.
        r = hctx.client.put(
            "/api/themes/conf-lone-mode",
            json={
                "id": "conf-lone-mode",
                "name": "Lone",
                "colors": {"--color-bg": "#101018"},
                "backgroundModes": {"canvas": "sides"},
            },
            headers=h,
        )
        assert r.status_code == 422, f"{r.status_code} {r.text}"

        # …and none of the refusals stored anything: the refused ids have no row,
        # and the good one is untouched. (The old version asserted this by
        # listing settings' whole array; the id list is where that fact lives
        # now, and it is checked for the refused ids by NAME rather than by
        # counting, so an unrelated theme left by another row cannot mask it.)
        r = hctx.client.get("/api/themes", headers=h)
        assert r.status_code == 200, f"{r.status_code} {r.text}"
        ids = [b["id"] for b in r.json()]
        assert "conf-canvas" in ids, ids
        assert "conf-bad-mode" not in ids, ids
        assert "conf-lone-mode" not in ids, ids
    finally:
        r = hctx.client.delete("/api/themes/conf-canvas", headers=h)
        assert r.status_code in (200, 404), f"restore failed: {r.status_code} {r.text}"


def test_theme_unknown_wording_code_is_dropped_not_rejected(hctx: HCtx) -> None:
    """A theme bundle has ONE lenient rule inside an otherwise all-or-nothing
    validator: a `wording` code outside the message-key whitelist does not 422
    the bundle — it is dropped and the request succeeds, so an already-imported
    theme pack stays usable when the whitelist shrinks (T-081b). Everything else
    in the overlay stays strict, and the surviving codes are durable.

    T-83ef moved the transport only. The write used to echo the pruned overlay
    back; it now answers a receipt, so the prune is observed where it was always
    the more valuable claim — in what was STORED."""
    h = _auth(hctx.owner_token)
    try:
        r = hctx.client.put(
            "/api/themes/conf-wording",
            json={
                "id": "conf-wording",
                "name": "Conformance wording",
                "colors": {"--color-bg": "#101018"},
                "wording": {
                    "zh": {
                        "nav.tasks": "待辦",
                        "profile.themeOffice": "精靈村",
                        "not.a.real.key": "x",
                    }
                },
            },
            headers=h,
        )
        assert r.status_code == 200, f"{r.status_code} {r.text}"

        # Durable: a re-read carries only the surviving code.
        r = hctx.client.get("/api/themes/conf-wording", headers=h)
        assert r.status_code == 200, f"{r.status_code} {r.text}"
        zh = r.json()["wording"]["zh"]
        assert zh == {"nav.tasks": "待辦"}, zh

        # The leniency is scoped to the CODE. A language outside {zh,en} is
        # still a 422 and still writes nothing.
        r = hctx.client.put(
            "/api/themes/conf-bad-lang",
            json={
                "id": "conf-bad-lang",
                "name": "Bad",
                "colors": {"--color-bg": "#101018"},
                "wording": {"xian": {"nav.tasks": "仙"}},
            },
            headers=h,
        )
        assert r.status_code == 422, f"{r.status_code} {r.text}"
        assert r.json()["error"]["code"] == "validation_error", r.text
        r = hctx.client.get("/api/themes/conf-bad-lang", headers=h)
        assert r.status_code == 404, f"a refused write must store nothing: {r.text}"
    finally:
        r = hctx.client.delete("/api/themes/conf-wording", headers=h)
        assert r.status_code in (200, 404), f"restore failed: {r.status_code} {r.text}"


def test_upload_then_ref_post_roundtrip(hctx: HCtx) -> None:
    """The send-side seam end to end: upload raw bytes → post_chat with the
    light {id} ref → the message stamps the STORED blob's mime/filename (a
    filename/mime alongside the ref is ignored) → the blob serves back
    byte-exact. No base64 ever rides the message body. A .zip is outside the
    extension table, so the declared application/zip is ignored and the blob
    is application/octet-stream."""
    payload = b"PK\x03\x04 conformance zip payload " * 64
    up = hctx.client.post(
        "/api/chat/attachments?filename=conf-ref.zip&mime=application/zip",
        content=payload,
        headers=_auth(hctx.agent.token),
    )
    assert up.status_code == 200, up.text
    ref = up.json()
    assert ref["mime"] == "application/octet-stream" and ref["filename"] == "conf-ref.zip"

    posted = hctx.client.post(
        "/api/chat",
        json={"to": "owner", "attachments": [
            {"id": ref["id"], "filename": "spoof.txt", "mime": "text/plain"},
        ]},
        headers=_auth(hctx.agent.token),
    )
    assert posted.status_code == 200, posted.text
    atts = posted.json()["attachments"]
    assert len(atts) == 1 and atts[0]["id"] == ref["id"], atts
    assert atts[0]["mime"] == "application/octet-stream", "stored blob must beat the ref's mime"
    assert atts[0]["filename"] == "conf-ref.zip", "stored blob must beat the ref's filename"

    served = hctx.client.get(
        f"/api/chat/attachment/{ref['id']}", headers=_auth(hctx.agent.token)
    )
    assert served.status_code == 200 and served.content == payload

    # Multi-reference: the same blob rides a second message untouched.
    again = hctx.client.post(
        "/api/chat",
        json={"to": "owner", "attachments": [{"id": ref["id"]}]},
        headers=_auth(hctx.agent.token),
    )
    assert again.status_code == 200, again.text


def test_chat_reply_to_is_the_servers_link_not_the_callers(hctx: HCtx) -> None:
    """T-4e95 「回覆這則」 over the real wire.

    The repo charter puts the BEHAVIOURAL close-out of a wire change here, and
    this field has four claims worth closing out over HTTP rather than only in
    Go: the link round-trips, a link OUT of this conversation is ACCEPTED and
    brings its quote with it, an id naming nothing is refused, and a
    caller-supplied ``meta.reply_to`` is discarded. The last is the one that
    needs a real request the most — ``meta`` is copied through wholesale, so the
    only thing standing between a caller and an unvalidated link is a deletion
    the handler performs before it validates anything. The selected-piece
    ``reply_excerpt`` rides along: it round-trips verbatim beside the quote
    line, and without ``reply_to`` it is refused.

    The second REVERSED on 2026-08-21 (owner ruling): this test asserted a 400
    and an "another conversation" message until that date. The refusal is gone
    because quoting a line out of two other people's thread in order to step in
    and ask about it is the use case, and it was the one thing the refusal made
    impossible.
    """
    def posted(r: httpx.Response, token: str) -> dict:
        """The STORED message this post created.

        🔴 T-91: POST /api/chat answers chatPostReceiptDTO — the minted id, the
        timestamp and the resolved attachments — so none of this test's claims
        can be read off the write response any more. That is not a loss here:
        this test already said so itself two paragraphs down ("the POST
        response is built from the row the handler just made, so it would look
        right even if nothing were stored"), and it is the READ face that
        builds ``reply_to_chat`` at all. So every claim below is made against
        the read face, and the receipt's shape is pinned on the way past.
        """
        assert r.status_code == 200, r.text
        d = r.json()
        assert set(d) == {"id", "ts", "to", "attachments"}, d
        g = hctx.client.get(f"/api/chat?ids={d['id']}", headers=_auth(token))
        assert g.status_code == 200, g.text
        rows = chat_messages(g)
        assert len(rows) == 1, g.text
        assert rows[0]["id"] == d["id"], (rows[0], d)
        return rows[0]

    quoted = hctx.client.post(
        "/api/chat",
        json={"to": hctx.agent.member_id, "body": "reply-to-target"},
        headers=_auth(hctx.owner_token),
    )
    quoted_row = posted(quoted, hctx.owner_token)
    quoted_id = quoted_row["id"]
    assert quoted_row["reply_to"] == "", "a plain post carries no link"

    # The commonest shape: answering what the other party sent you — a reply
    # travelling the opposite way to the message it quotes.
    reply = hctx.client.post(
        "/api/chat",
        json={"to": "owner", "body": "reply-to-answer", "reply_to": quoted_id},
        headers=_auth(hctx.agent.token),
    )
    reply_row = posted(reply, hctx.agent.token)
    assert reply_row["reply_to"] == quoted_id
    # …and the QUOTE came with it, built by the server on this read. This is the
    # half that makes the link usable: without it the browser would have to go
    # and fetch what the id names, which is the design this replaced.
    quote = reply_row.get("reply_to_chat")
    assert quote is not None, f"every read must carry the quote: {reply_row}"
    assert quote["id"] == quoted_id
    assert quote["from"] == "owner"
    assert quote["to"] == hctx.agent.member_id
    assert quote["content"] == "reply-to-target"
    assert "reply_excerpt" not in quote, f"a whole-message reply carries no excerpt: {quote}"

    # A reply that quotes a selected PIECE: the excerpt comes back exactly as
    # sent (trimmed, never collapsed or cut) beside the unchanged quote line.
    excerpted = hctx.client.post(
        "/api/chat",
        json={
            "to": "owner",
            "body": "about this part",
            "reply_to": quoted_id,
            "reply_excerpt": "  reply-to\n\n  target \n",
        },
        headers=_auth(hctx.agent.token),
    )
    excerpted_quote = posted(excerpted, hctx.agent.token).get("reply_to_chat")
    assert excerpted_quote is not None
    assert excerpted_quote["content"] == "reply-to-target"
    assert excerpted_quote["reply_excerpt"] == "reply-to\n\n  target"

    # A link OUT of this conversation, over the real wire: ACCEPTED, and the
    # quoted text crosses the boundary with it. A THIRD party's line, so this is
    # genuinely another conversation — owner↔agent in the other direction would
    # be the SAME one and would prove nothing.
    third = hctx.fresh_member()
    elsewhere = hctx.client.post(
        "/api/chat",
        json={"to": third, "body": "another-thread"},
        headers=_auth(hctx.owner_token),
    )
    elsewhere_row = posted(elsewhere, hctx.owner_token)
    sideways = hctx.client.post(
        "/api/chat",
        json={
            "to": "owner",
            "body": "quoting sideways",
            "reply_to": elsewhere_row["id"],
        },
        headers=_auth(hctx.agent.token),
    )
    sideways_row = posted(sideways, hctx.agent.token)
    assert sideways_row["reply_to"] == elsewhere_row["id"]
    sideways_quote = sideways_row.get("reply_to_chat")
    assert sideways_quote is not None, (
        f"a cross-conversation reply must still carry its quote: {sideways_row}"
    )
    assert sideways_quote["content"] == "another-thread"
    # THE ADDRESSEE IS THE QUOTED MESSAGE'S OWN. This reply travels agent→owner
    # while the line it quotes travelled owner→third, so a projection that read
    # the ENCLOSING message's recipient would answer "owner" — the one wrong
    # answer that every same-conversation row above cannot tell apart.
    assert sideways_quote["from"] == "owner"
    assert sideways_quote["to"] == third, (
        "the quote must name the ORIGINAL's addressee, not the recipient of "
        f"the reply carrying it: {sideways.text}"
    )
    # Names are the OTHER half of the convention and are NOT resolved on this
    # door — only the wake snapshot fills them.
    assert sideways_quote.get("from_name", "") == ""
    assert sideways_quote.get("to_name", "") == ""

    # An id that names nothing is a 400 on the FIELD, not a 404 on the route.
    orphan = hctx.client.post(
        "/api/chat",
        json={"to": "owner", "body": "orphan", "reply_to": "c-nosuchmessage"},
        headers=_auth(hctx.agent.token),
    )
    assert orphan.status_code == 400, orphan.text
    assert "c-nosuchmessage" in orphan.text

    unanchored = hctx.client.post(
        "/api/chat",
        json={"to": "owner", "body": "no anchor", "reply_excerpt": "a piece"},
        headers=_auth(hctx.agent.token),
    )
    assert unanchored.status_code == 400, unanchored.text
    assert "reply_excerpt needs reply_to" in unanchored.text

    # A caller-supplied meta.reply_to is DISCARDED — while the rest of meta,
    # which really is free-form passthrough, survives.
    forged = hctx.client.post(
        "/api/chat",
        json={
            "to": "owner",
            "body": "forged-link",
            "meta": {"reply_to": quoted_id, "reply_excerpt": "forged", "keepme": "yes"},
        },
        headers=_auth(hctx.agent.token),
    )
    forged_row = posted(forged, hctx.agent.token)
    assert forged_row["reply_to"] == "", "a meta-supplied link must not stand"
    assert forged_row["meta"].get("keepme") == "yes"
    assert forged_row.get("reply_to_chat") is None, (
        "no link ⇒ no quote — a forged meta.reply_to must not conjure one either"
    )

    # A reply whose ORIGINAL CANNOT BE READ: the quote is absent, the link is
    # not, and the message is served normally. Reached here the way a real
    # station reaches it — the link was stamped by the server when the target
    # existed, and the read happens against a target that no longer resolves.
    # The POST door refuses an unknown id on purpose (asserted above), so this
    # state cannot be created through it.
    #
    # What is checked over the wire here is the ORDINARY, ALWAYS-PRESENT half:
    # a message that replies to nothing carries no quote key at all.
    plain = hctx.client.get(
        f"/api/chat?ids={quoted_id}", headers=_auth(hctx.agent.token)
    )
    assert plain.status_code == 200, plain.text
    assert chat_messages(plain)[0]["reply_to"] == ""
    assert chat_messages(plain)[0].get("reply_to_chat") is None, (
        "a message that answers nothing must carry no quote: " + plain.text
    )
    assert "reply_to" not in forged_row["meta"]
    assert "reply_excerpt" not in forged_row["meta"]


def test_chat_recipient_validation_preserves_offline_mailbox(hctx: HCtx) -> None:
    """A valid member remains a durable mailbox while disconnected, but an
    invented recipient is rejected instead of becoming an orphaned chat row."""
    delivered = hctx.client.post(
        "/api/chat",
        json={"to": hctx.agent.member_id, "body": "offline-mailbox-probe"},
        headers=_auth(hctx.owner_token),
    )
    assert delivered.status_code == 200, delivered.text

    # The conformance agent has no SSE listener: this reads the persisted
    # mailbox, not a success that depended on live fan-out.
    mailbox = hctx.client.get(
        "/api/chat?with=owner&limit=-1", headers=_auth(hctx.agent.token)
    )
    assert mailbox.status_code == 200, mailbox.text
    assert any(m["body"] == "offline-mailbox-probe" for m in chat_messages(mailbox))

    rejected = hctx.client.post(
        "/api/chat",
        json={
            "to": "m-conformance-typo",
            "body": "must-not-land",
            "attachments": [{"data_b64": "bm8tb3JwaGFu", "mime": "text/plain"}],
        },
        headers=_auth(hctx.owner_token),
    )
    assert rejected.status_code == 404, rejected.text
    assert "chat recipient 'm-conformance-typo' not found" in rejected.text

    missing_mailbox = hctx.client.get(
        "/api/chat?with=m-conformance-typo&limit=-1", headers=_auth(hctx.owner_token)
    )
    assert missing_mailbox.status_code == 200, missing_mailbox.text
    assert all(
        m["body"] != "must-not-land" for m in chat_messages(missing_mailbox)
    )


def test_upload_ref_rejections(hctx: HCtx) -> None:
    """The ref form's 400 faces: unknown id, id together with data_b64, and
    an over-cap / empty upload body."""
    headers = _auth(hctx.agent.token)
    r = hctx.client.post(
        "/api/chat",
        json={"to": "owner", "attachments": [{"id": "att-conf-missing"}]},
        headers=headers,
    )
    assert r.status_code == 400 and "not found" in r.text, f"{r.status_code} {r.text}"

    att_id, _ = hctx.attachment()
    r = hctx.client.post(
        "/api/chat",
        json={"to": "owner", "attachments": [{"id": att_id, "data_b64": "aGk="}]},
        headers=headers,
    )
    assert r.status_code == 400 and "both id and data_b64" in r.text, (
        f"{r.status_code} {r.text}"
    )

    r = hctx.client.post("/api/chat/attachments", content=b"", headers=headers)
    assert r.status_code == 400 and "empty" in r.text, f"{r.status_code} {r.text}"

    r = hctx.client.post(
        "/api/chat/attachments?filename=big.png",
        content=b"x" * (20 * 1024 * 1024 + 1),
        headers=headers,
    )
    assert r.status_code == 400 and "20 MB" in r.text, f"{r.status_code} {r.text}"


def test_chat_answers_the_envelope_and_pages_by_opaque_cursor(hctx: HCtx) -> None:
    """T-48: EVERY path of ``GET /api/chat`` answers ``{messages, next_cursor}``,
    and ``next_cursor`` is the ONLY end-of-walk signal.

    The bare array this replaced had nowhere to say "there is more in this
    direction": a caller could only infer exhaustion from a short page, and a
    page is short for reasons that have nothing to do with exhaustion. The three
    paths that name their own set (``ids``, ``start_id``, ``end_id``) carry NO
    cursor, because there is no defined direction to continue in.
    """
    peer = hctx.agent.member_id
    sent = []
    for i in range(4):
        r = hctx.client.post(
            "/api/chat",
            json={"to": peer, "body": f"envelope seed {uuid.uuid4().hex[:6]} {i}"},
            headers=_auth(hctx.owner_token),
        )
        assert r.status_code == 200, r.text
        sent.append(r.json())

    def page(params: dict) -> tuple[list, str]:
        r = hctx.client.get("/api/chat", params=params, headers=_auth(hctx.owner_token))
        assert r.status_code == 200, r.text
        body = r.json()
        assert isinstance(body, dict), f"must be an object, got {r.text[:200]}"
        assert isinstance(body.get("messages"), list), r.text[:200]
        return body["messages"], body.get("next_cursor", "")

    # The three set-naming paths carry no cursor.
    for params in (
        {"ids": sent[0]["id"]},
        {"start_id": sent[0]["id"], "limit": 2},
        {"end_id": sent[-1]["id"], "limit": 2},
    ):
        msgs, cursor = page(params)
        assert msgs, f"{params} returned nothing"
        assert cursor == "", f"{params} must carry no next_cursor, got {cursor!r}"

    # The newest page DOES, and walking it back reaches every seeded message
    # exactly once. Not asserted as "the whole stream": this suite shares one
    # server, so the only rows this test owns are the ones it posted.
    msgs, cursor = page({"with": peer, "limit": 2})
    assert cursor, "four messages exist behind a limit of 2 — expected a cursor"
    seen = [m["id"] for m in msgs]
    rounds = 0
    while cursor:
        rounds += 1
        assert rounds < 200, "the cursor walk did not terminate"
        prev = cursor
        msgs, cursor = page({"with": peer, "limit": 2, "cursor": prev})
        assert cursor != prev, f"next_cursor did not advance: {cursor!r}"
        seen = [m["id"] for m in msgs] + seen
    assert len(seen) == len(set(seen)), f"the walk re-served a message: {seen}"
    for m in sent:
        assert m["id"] in seen, f"the walk skipped {m['id']}"

    # An opaque token is opaque: one this API never minted is a 422 that says so,
    # rather than a 200 answering from some guessed position.
    r = hctx.client.get(
        "/api/chat", params={"with": peer, "cursor": "not-a-cursor"},
        headers=_auth(hctx.owner_token),
    )
    assert r.status_code == 422, f"{r.status_code} {r.text}"
    assert "next_cursor" in r.text, r.text


def test_chat_unread_is_per_sender_and_marks_nothing_read(hctx: HCtx) -> None:
    """T-48 ``?unread=true``: the caller's own unread, judged against the
    watermark FOR EACH SENDER, oldest first, and still writing nothing.

    🔴 The per-sender rule is the load-bearing half. Two senders write to the
    agent; the agent marks ONE of them read up to its newest message. Everything
    from the OTHER sender must survive — including messages OLDER than the
    watermark that was just written — because that watermark belongs to a
    different conversation. Folding the two into one number would drop them, and
    would drop them silently: the answer is a shorter page, which is exactly what
    an empty inbox looks like.
    """
    tag = uuid.uuid4().hex[:8]
    reader, reader_tok = hctx.agent.member_id, hctx.agent.token
    other = hctx.fresh_member()
    other_tok = mint_member_token(hctx.client, hctx.owner_token, other)

    def post(token: str, body: str) -> dict:
        r = hctx.client.post(
            "/api/chat", json={"to": reader, "body": body}, headers=_auth(token)
        )
        assert r.status_code == 200, r.text
        return r.json()

    # Interleaved on purpose: `other`'s message is OLDER than the watermark the
    # owner's line is about to get, so a single global watermark would hide it.
    from_other = post(other_tok, f"unread-other-{tag}")
    from_owner = post(hctx.owner_token, f"unread-owner-{tag}")
    assert from_other["ts"] <= from_owner["ts"]

    r = hctx.client.post(
        "/api/chat/mark-read",
        json={"peer": "owner", "last_read_ts": from_owner["ts"]},
        headers=_auth(reader_tok),
    )
    assert r.status_code == 200, r.text

    r = hctx.client.get(
        "/api/chat", params={"unread": "true", "limit": -1}, headers=_auth(reader_tok)
    )
    assert r.status_code == 200, r.text
    unread = {m["id"]: m for m in chat_messages(r)}
    assert from_other["id"] in unread, (
        "the OTHER sender has no watermark at all, so its message is unread even "
        f"though it is older than the one just marked read: {sorted(unread)}"
    )
    assert from_owner["id"] not in unread, (
        "the owner's line was marked read up to this message"
    )
    assert all(m["to"] == reader for m in unread.values()), (
        "unread must only carry messages addressed to the caller"
    )
    assert all(m["from"] != reader for m in unread.values()), (
        "your own messages are never your unread"
    )
    ts = [m["ts"] for m in unread.values()]
    assert ts == sorted(ts), "unread is answered OLDEST FIRST"

    # 🔴 READING IT CLEARS NOTHING. The full backlog is still there afterwards.
    r2 = hctx.client.get(
        "/api/chat", params={"unread": "true", "limit": -1}, headers=_auth(reader_tok)
    )
    assert r2.status_code == 200, r2.text
    assert {m["id"] for m in chat_messages(r2)} == set(unread), (
        "paging unread must not advance any watermark — the backlog is unchanged"
    )

    # `unread` names a set defined by watermarks; the stream-position cursors
    # name a place in the whole stream. Both at once is a 422, not a guess.
    for extra in ({"before_ts": 1, "before_id": "x"}, {"start_id": from_other["id"]}):
        r = hctx.client.get(
            "/api/chat", params={"unread": "true", **extra}, headers=_auth(reader_tok)
        )
        assert r.status_code == 422, f"{extra}: {r.status_code} {r.text}"


def test_chat_refuses_a_query_parameter_it_does_not_declare(hctx: HCtx) -> None:
    """T-48 (owner ruling, THIS ROUTE ONLY): an undeclared query parameter is a
    400 that NAMES it, rather than being silently ignored.

    ``caller_only`` is the case that made this worth having: it was removed in
    the same change, and a caller still sending it would otherwise have received
    a 200 carrying an UNNARROWED listing with nothing said. Now it is told.
    """
    for name, value in (("caller_only", "true"), ("peek", "true"), ("wiht", "owner")):
        r = hctx.client.get(
            "/api/chat",
            params={"with": hctx.agent.member_id, name: value},
            headers=_auth(hctx.owner_token),
        )
        assert r.status_code == 400, f"{name}: {r.status_code} {r.text}"
        assert name in r.text, f"the refusal must name {name}: {r.text}"

    # The scope of that rule is exactly one route: everything else still ignores
    # what it does not know. Without this arm the test would pass just as well
    # against a server that had grown the refusal everywhere.
    r = hctx.client.get(
        "/api/members", params={"wiht": "owner"}, headers=_auth(hctx.owner_token)
    )
    assert r.status_code == 200, (
        f"only GET /api/chat refuses unknown parameters: {r.status_code} {r.text}"
    )

    # …and the `?token=` transport credential is not a typo: it is how a client
    # that cannot set a header authenticates, and it must still be accepted here.
    r = hctx.client.get(
        "/api/chat",
        params={"with": hctx.agent.member_id, "token": hctx.owner_token},
    )
    assert r.status_code == 200, f"?token= must be accepted: {r.status_code} {r.text}"


def test_chat_sender_and_recipient_narrow_one_side_each(hctx: HCtx) -> None:
    """T-48: ``sender``/``recipient`` filter ONE side each and AND together,
    which pins one direction of one line — something ``with`` cannot express,
    because it matches either side."""
    tag = uuid.uuid4().hex[:8]
    peer = hctx.agent.member_id
    outbound = hctx.client.post(
        "/api/chat", json={"to": peer, "body": f"one-sided-out-{tag}"},
        headers=_auth(hctx.owner_token),
    )
    assert outbound.status_code == 200, outbound.text
    inbound = hctx.client.post(
        "/api/chat", json={"to": "owner", "body": f"one-sided-in-{tag}"},
        headers=_auth(hctx.agent.token),
    )
    assert inbound.status_code == 200, inbound.text

    r = hctx.client.get(
        "/api/chat",
        params={"sender": "owner", "recipient": peer, "limit": -1},
        headers=_auth(hctx.owner_token),
    )
    assert r.status_code == 200, r.text
    ids = {m["id"] for m in chat_messages(r)}
    assert outbound.json()["id"] in ids
    assert inbound.json()["id"] not in ids, (
        "sender+recipient pins ONE direction; the reply travels the other way"
    )
    assert all(
        m["from"] == "owner" and m["to"] == peer for m in chat_messages(r)
    ), "every row must match both filters"


def test_chat_q_searches_one_conversations_bodies(hctx: HCtx) -> None:
    """``q`` keeps the ``with`` line's messages whose body contains it, ASCII
    letters in any case, pages by the same cursor with ``match_count`` for the
    whole conversation, and is refused without ``with`` or with ``unread``."""
    tag = uuid.uuid4().hex[:8]
    peer = hctx.agent.member_id
    hit = hctx.client.post(
        "/api/chat", json={"to": peer, "body": f"Found-{tag} 換版"}, headers=_auth(hctx.owner_token)
    )
    assert hit.status_code == 200, hit.text
    older = hctx.client.post(
        "/api/chat", json={"to": "owner", "body": f"found-{tag.upper()} #712"}, headers=_auth(hctx.agent.token)
    )
    assert older.status_code == 200, older.text
    newer = hctx.client.post(
        "/api/chat", json={"to": peer, "body": f"FOUND-{tag} again"}, headers=_auth(hctx.owner_token)
    )
    assert newer.status_code == 200, newer.text
    other_line = hctx.client.post(
        "/api/chat", json={"to": "mira", "body": f"found-{tag} elsewhere"}, headers=_auth(hctx.owner_token)
    )
    assert other_line.status_code == 200, other_line.text

    r = hctx.client.get(
        "/api/chat", params={"with": peer, "q": f"found-{tag}", "limit": -1}, headers=_auth(hctx.owner_token)
    )
    assert r.status_code == 200, r.text
    assert [m["id"] for m in chat_messages(r)] == [
        hit.json()["id"], older.json()["id"], newer.json()["id"]
    ]
    assert r.json()["match_count"] == 3

    r = hctx.client.get(
        "/api/chat", params={"with": peer, "q": f"found-{tag}", "limit": 2}, headers=_auth(hctx.owner_token)
    )
    assert r.status_code == 200, r.text
    assert [m["id"] for m in chat_messages(r)] == [older.json()["id"], newer.json()["id"]]
    r = hctx.client.get(
        "/api/chat",
        params={"with": peer, "q": f"found-{tag}", "limit": 2, "cursor": r.json()["next_cursor"]},
        headers=_auth(hctx.owner_token),
    )
    assert r.status_code == 200, r.text
    assert [m["id"] for m in chat_messages(r)] == [hit.json()["id"]]
    assert "next_cursor" not in r.json()
    assert r.json()["match_count"] == 3, "the count spans the conversation, not the page"

    r = hctx.client.get("/api/chat", params={"q": f"found-{tag}"}, headers=_auth(hctx.owner_token))
    assert r.status_code == 422, f"{r.status_code} {r.text}"
    r = hctx.client.get(
        "/api/chat", params={"with": peer, "q": f"found-{tag}", "unread": "true"}, headers=_auth(hctx.owner_token)
    )
    assert r.status_code == 422, f"{r.status_code} {r.text}"


def test_chat_listing_leaves_deleted_out_unless_include_deleted(hctx: HCtx) -> None:
    """A deleted message is left out of every listing for every caller;
    ``include_deleted=true`` lists it again, flagged by ``deleted_ts``. It never
    combines with ``unread=true``: a deleted message is never unread."""
    tag = uuid.uuid4().hex[:8]
    peer = hctx.agent.member_id

    def post(body: str) -> dict:
        r = hctx.client.post(
            "/api/chat", json={"to": peer, "body": body}, headers=_auth(hctx.owner_token)
        )
        assert r.status_code == 200, r.text
        return r.json()

    kept = post(f"deleted-control-{tag}")
    gone = post(f"deleted-target-{tag}")
    r = hctx.client.delete(f"/api/chat/{gone['id']}", headers=_auth(hctx.owner_token))
    assert r.status_code == 200, r.text

    for token in (hctx.owner_token, hctx.agent.token):
        params = {"sender": "owner", "recipient": peer, "limit": -1}
        r = hctx.client.get("/api/chat", params=params, headers=_auth(token))
        assert r.status_code == 200, r.text
        ids = {m["id"] for m in chat_messages(r)}
        assert kept["id"] in ids
        assert gone["id"] not in ids, "the default listing leaves a deleted message out"

        r = hctx.client.get(
            "/api/chat", params={**params, "include_deleted": "true"}, headers=_auth(token)
        )
        assert r.status_code == 200, r.text
        rows = {m["id"]: m for m in chat_messages(r)}
        assert rows[kept["id"]]["deleted_ts"] == 0
        assert rows[gone["id"]]["deleted_ts"] > 0, "include_deleted lists it, flagged"

    r = hctx.client.get(
        "/api/chat",
        params={"unread": "true", "include_deleted": "true"},
        headers=_auth(hctx.agent.token),
    )
    assert r.status_code == 422, f"{r.status_code} {r.text}"


def test_delete_notice_hidden_on_request_in_chat_and_by_default_in_resume(hctx: HCtx) -> None:
    """The notice a delete sends the recipient is listed by ``GET /api/chat``
    unless ``hide_delete_notices=true`` (422 alongside ``unread=true``); the
    resume-summary faces leave it out unless ``include_delete_notices=true``."""
    tag = uuid.uuid4().hex[:8]
    peer = hctx.agent.member_id
    r = hctx.client.post(
        "/api/chat", json={"to": peer, "body": f"notice-target-{tag}"}, headers=_auth(hctx.owner_token)
    )
    assert r.status_code == 200, r.text
    gone = r.json()["id"]
    r = hctx.client.delete(f"/api/chat/{gone}", headers=_auth(hctx.owner_token))
    assert r.status_code == 200, r.text

    def notices(rows: list[dict]) -> list[str]:
        return [
            m["id"]
            for m in rows
            if m["from"] == "system" and (m.get("meta") or {}).get("delete_notice") == {"message_id": gone}
        ]

    params = {"sender": "system", "recipient": peer, "limit": -1}
    r = hctx.client.get("/api/chat", params=params, headers=_auth(hctx.owner_token))
    assert r.status_code == 200, r.text
    assert len(notices(chat_messages(r))) == 1, "the default listing carries the notice, marked"
    r = hctx.client.get(
        "/api/chat", params={**params, "hide_delete_notices": "true"}, headers=_auth(hctx.owner_token)
    )
    assert r.status_code == 200, r.text
    assert notices(chat_messages(r)) == []

    r = hctx.client.get(
        "/api/chat",
        params={"unread": "true", "hide_delete_notices": "true"},
        headers=_auth(hctx.agent.token),
    )
    assert r.status_code == 422, f"{r.status_code} {r.text}"

    for target, token in (
        ("/api/resume-summary", hctx.agent.token),
        (f"/api/members/{peer}/resume-summary", hctx.owner_token),
    ):
        r = hctx.client.get(target, headers=_auth(token))
        assert r.status_code == 200, r.text
        assert notices(r.json()["chat"]) == [], f"{target} leaves the notice out by default"
        r = hctx.client.get(target, params={"include_delete_notices": "true"}, headers=_auth(token))
        assert r.status_code == 200, r.text
        assert len(notices(r.json()["chat"])) == 1, f"{target} carries it on request"


def test_chat_scrollback_cursor_page_never_marks_read(hctx: HCtx) -> None:
    """T-bf82 scrollback: ``GET /api/chat?with=&before_ts=&before_id=`` serves
    the strictly-older history page (oldest→newest) and NEVER advances the
    caller's read watermark; a partial cursor is a 422.

    T-48 flipped the last clause of this pin. The cursorless list used to
    auto-mark, and this test asserted it did. It does not any more, on ANY path:
    owner ruled that reading a list must not be able to claim a conversation was
    read (「get_chat 不應該可以標示已讀未讀，這應該要另一隻 API 明確表示有這個
    意圖」), because a member that had only attached its listener — never woken,
    never shown a line — grew a watermark for messages nobody had looked at.
    Marking read is POST /api/chat/mark-read and nothing else."""
    peer = hctx.agent.member_id
    sent = []
    for i in range(3):
        r = hctx.client.post(
            "/api/chat",
            json={"to": peer, "body": f"scrollback seed {i}"},
            headers=_auth(hctx.owner_token),
        )
        assert r.status_code == 200, r.text
        sent.append(r.json())
    newest = sent[-1]

    def agent_watermark() -> float:
        r = hctx.client.get(
            "/api/chat/reads",
            params={"with": "owner"},
            headers=_auth(hctx.agent.token),
        )
        assert r.status_code == 200, r.text
        rows = [x for x in r.json() if x["reader_id"] == peer]
        return rows[0]["last_read_ts"] if rows else 0.0

    marked_before = agent_watermark()
    assert marked_before < newest["ts"], (
        "fixture broken: the agent already read past the fresh seed"
    )

    # The AGENT pages history back from the newest message: the page is
    # strictly older (newest excluded), ascending, ending on the second seed.
    r = hctx.client.get(
        "/api/chat",
        params={
            "with": "owner",
            "before_ts": newest["ts"],
            "before_id": newest["id"],
        },
        headers=_auth(hctx.agent.token),
    )
    assert r.status_code == 200, r.text
    page = chat_messages(r)
    ids = [m["id"] for m in page]
    assert newest["id"] not in ids, "a history page must exclude the cursor row"
    assert ids[-2:] == [sent[0]["id"], sent[1]["id"]], (
        f"history page must end on the strictly-older seeds: {ids[-4:]}"
    )
    ts_list = [m["ts"] for m in page]
    assert ts_list == sorted(ts_list), "history page must stay oldest→newest"

    # THE watermark pin: reading old context is not reading the conversation.
    assert agent_watermark() == marked_before, (
        "a before_ts/before_id history page must never advance the watermark"
    )

    # A partial cursor is a 422 — the params travel together.
    for partial in ({"before_ts": newest["ts"]}, {"before_id": newest["id"]}):
        r = hctx.client.get(
            "/api/chat",
            params={"with": "owner", **partial},
            headers=_auth(hctx.agent.token),
        )
        assert r.status_code == 422, f"partial cursor: {r.status_code} {r.text}"

    # The cursorless list does not mark either (T-48). This is the arm that
    # changed, so it is asserted against the watermark captured BEFORE any read
    # in this test — "unchanged", not merely "below the newest ts", which would
    # also pass if the write happened and landed low.
    r = hctx.client.get(
        "/api/chat",
        params={"with": "owner"},
        headers=_auth(hctx.agent.token),
    )
    assert r.status_code == 200, r.text
    assert agent_watermark() == marked_before, (
        "a cursorless list must not advance the watermark either — marking a "
        "conversation read is POST /api/chat/mark-read and nothing else"
    )


def test_happy_covers_manifest(routes_manifest: list[dict[str, str]]) -> None:
    rows = {f"{r['method']} {r['path']}" for r in routes_manifest}
    covered = set(HAPPY) | set(SKIPPED_HAPPY)
    overlap = set(HAPPY) & set(SKIPPED_HAPPY)
    missing = rows - covered
    stale = covered - rows
    assert not overlap, f"rows both happy-tested and skipped: {sorted(overlap)}"
    assert not missing, (
        f"manifest rows with NO happy row and NO skip reason: {sorted(missing)}"
    )
    assert not stale, f"happy/skip rows no longer in ROUTE_SPECS: {sorted(stale)}"
    for key, reason in SKIPPED_HAPPY.items():
        assert reason.strip(), f"SKIPPED_HAPPY[{key}] carries no reason"


def test_openapi_covers_manifest(routes_manifest: list[dict[str, str]]) -> None:
    """The frozen spec/openapi.json and routes_manifest.json must describe the
    SAME operation set — a spec freeze update without a manifest update (or
    vice versa) reddens the run here.

    Both sides of THIS comparison are hand-written, so it cannot tell you the
    server serves either set: two lists agreeing prove they were typed the same
    day. The leg that reaches the server is that the route table the mux is
    built from is generated from the same frozen spec (bin/gen-routes →
    server/ocserverd/routes_gen.go) — chained with this test, the manifest and
    the served routes are held equal."""
    manifest_ops = {f"{r['method']} {r['path']}" for r in routes_manifest}
    spec_ops = {
        f"{m.upper()} {p}"
        for p, ops in SPEC["paths"].items()
        for m in ops
        if m in ("get", "post", "put", "patch", "delete")
    }
    assert spec_ops == manifest_ops, (
        f"spec-only={sorted(spec_ops - manifest_ops)} "
        f"manifest-only={sorted(manifest_ops - spec_ops)}"
    )


# ---------------------------------------------------------------------------
# command_result → member.last_op_reason fold (成員啟動失敗原因全鏈可見).
# The warden's telemetry receipt carries a STRUCTURED refusal cause
# ("<code>: <detail>", e.g. "session_already_exists: ..."); the server must
# persist it on the member SEPARATELY from the free-form log and expose it as
# MemberDTO.last_op_reason. A reason-less receipt (older warden) folds "".
# ---------------------------------------------------------------------------


def _member_row(hctx: HCtx, member_id: str) -> dict:
    r = hctx.client.get("/api/members", headers=_auth(hctx.owner_token))
    assert r.status_code == 200, f"{r.status_code} {r.text}"
    rows = [m for m in r.json() if m["id"] == member_id]
    assert rows, f"member {member_id} missing from roster"
    return rows[0]


def test_command_result_reason_folds_onto_member(hctx: HCtx) -> None:
    target = hctx.fresh_member()
    reason = (
        'session_already_exists: tmux session "member-x" is already live '
        "(clobber-guard refused to stomp it)"
    )
    r = hctx.client.post(
        "/api/monitoring/telemetry",
        json={
            "command_result": {
                "member_id": target,
                "rpc": "start",
                "ok": False,
                "reason": reason,
                "log": reason,
                "at": "2026-07-13T08:00:00Z",
            }
        },
        headers=_auth(hctx.agent.token),
    )
    assert r.status_code == 200, f"{r.status_code} {r.text}"
    row = _member_row(hctx, target)
    assert row["last_op"] == "start" and row["last_op_ok"] is False, row
    assert row["last_op_reason"] == reason, row


def test_command_result_without_reason_folds_empty(hctx: HCtx) -> None:
    # Old-warden compat: no reason key ⇒ last_op_reason is "" (status-only for
    # the FE), and it OVERWRITES a stale prior reason (the reason always
    # describes THIS op) while the log still folds.
    target = hctx.fresh_member()
    seed = hctx.client.post(
        "/api/monitoring/telemetry",
        json={
            "command_result": {
                "member_id": target,
                "rpc": "start",
                "ok": False,
                "reason": "spawn_exec_failed: stale prior cause",
            }
        },
        headers=_auth(hctx.agent.token),
    )
    assert seed.status_code == 200, f"{seed.status_code} {seed.text}"
    r = hctx.client.post(
        "/api/monitoring/telemetry",
        json={
            "command_result": {
                "member_id": target,
                "rpc": "stop",
                "ok": True,
                "log": "session=member-x: stopped",
            }
        },
        headers=_auth(hctx.agent.token),
    )
    assert r.status_code == 200, f"{r.status_code} {r.text}"
    row = _member_row(hctx, target)
    assert row["last_op"] == "stop" and row["last_op_reason"] == "", row
    assert row["last_op_log"] == "session=member-x: stopped", row
