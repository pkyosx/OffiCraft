"""Auth matrix — every manifest row × {none, owner, admin_agent, warden, agents}.

The first conformance batch: a TABLE-DRIVEN status assertion per (route,
identity) cell, mechanically tied to the committed ``routes_manifest.json``
snapshot of the server route table (``test_manifest_fully_covered`` fails the run
if a manifest row is neither in the matrix nor in the explicit SKIPPED table).

Expectations are MECHANICALLY DERIVED from each route's declared ``requires``
class (the RBAC route table that landed with service/authz.py):

  * ``requires="public"``   → anonymous 200 face (see PUBLIC_EXPECT below);
  * ``requires="machine"``  — the FLOOR: any valid principal passes the choke
    (status is then pure route semantics); no token → 401;
  * ``requires="admin_agent"`` → plain agents AND wardens are a flat 403
    (deny-first, before any target resolution); owner/admin get the route's
    semantic status. T-6020 (owner ruling 2026-07-26) moved 19 operational
    routes from the owner floor onto THIS one, so most of the office's
    privileged verbs now have two positive faces, not one;
  * ``requires="owner"``    → everything below owner (admin included) is 403.
    Only a few rows are intentionally here: the account/browser controls
    plus the owner-managed member-avatar and owner-avatar PUT/DELETE pairs.

The capability ladder (rank): machine/warden=0 < agent=1 < admin_agent=2 <
owner=3; enforcement is rank(principal) >= rank(requires). Below-floor cells
are NEVER hand-written in this table — ``Route`` derives them (403), so the
expected table cannot drift from the requires semantics it encodes. A second
tooth (``test_matrix_requires_match_manifest``) pins each row's ``requires``
label to the committed manifest, so a server requires change reddens the run.

Identity legend:
  * none        — no Authorization header at all;
  * owner       — the owner-scoped JWT from POST /api/login (rank 3);
  * admin_agent — an agent JWT whose member row carries role_key="assistant"
                  (rank 2; owner-hired — role_key is privilege-bearing);
  * warden      — an agent JWT whose member row carries kind="warden" (rank 0,
                  the machine floor; owner-hired — kind is privilege-bearing);
  * agent_self  — agent A's scope="agent" JWT (rank 1); {member_id}-target rows
                  aim at A (so A acts on ITSELF);
  * agent_other — agent B's JWT acting on A's resources (cross-identity).

DEGRADED rows (honest, not silent): listed in ``DEGRADED`` below with reasons —
mostly owner-positive faces of host-side-effect routes tested via an unknown
target id (404 proves the authz gate passed and the resolve ran; it never
executes the host action).
"""

from __future__ import annotations

import json
import os
import pathlib
import uuid
from dataclasses import dataclass, field
from typing import Any, Callable

import httpx
import pytest

from conftest import AgentIdentity

IDENTITIES = ("none", "owner", "admin_agent", "warden", "agent_self", "agent_other")
_AVATAR_PNG_BYTES = b"\x89PNG\r\n\x1a\n\x00"

# The linear capability ladder — the conformance-side mirror of the server's
# PRINCIPAL_RANK (re-declared, NOT imported: black-box iron rule).
_REQUIRES_RANK = {"machine": 0, "agent": 1, "admin_agent": 2, "owner": 3}
_IDENTITY_RANK = {
    "warden": 0,
    "agent_self": 1,
    "agent_other": 1,
    "admin_agent": 2,
    "owner": 3,
}

# Identities that pass an admin_agent choke — destructive path builders hand
# these FRESH scratch resources (they may mutate/destroy the target).
_ADMIN_FACES = ("owner", "admin_agent")


@dataclass
class Ctx:
    """Everything a cell needs to build its concrete request."""

    client: httpx.Client
    owner_token: str
    admin: AgentIdentity
    warden: AgentIdentity
    agent_a: AgentIdentity
    agent_b: AgentIdentity
    machine_id: str  # one session-scoped onboarded machine (offline warden)
    fresh_member: Callable[[], str]
    fresh_machine: Callable[[], str]
    fresh_role: Callable[[], str]
    _avatar_delete_urls: dict[str, str] = field(default_factory=dict, repr=False)
    _reorder_step_ids: dict[str, list[str]] = field(default_factory=dict, repr=False)
    # Of the outside answer the last external card got.
    _external_answered_ts: float = field(default=1, repr=False)

    def token(self, identity: str) -> str | None:
        return {
            "none": None,
            "owner": self.owner_token,
            "admin_agent": self.admin.token,
            "warden": self.warden.token,
            "agent_self": self.agent_a.token,
            "agent_other": self.agent_b.token,
        }[identity]


@pytest.fixture(scope="session")
def ctx(
    client,
    owner_token,
    admin_agent,
    warden_agent,
    agent_a,
    agent_b,
    fresh_member,
    fresh_machine,
    fresh_role,
    developer_mode_on,
) -> Ctx:
    return Ctx(
        client=client,
        owner_token=owner_token,
        admin=admin_agent,
        warden=warden_agent,
        agent_a=agent_a,
        agent_b=agent_b,
        machine_id=fresh_machine(),
        fresh_member=fresh_member,
        fresh_machine=fresh_machine,
        fresh_role=fresh_role,
    )


# ── The matrix table ─────────────────────────────────────────────────────────
# One Route per GATED manifest row. `path`/`body` may be a static value or a
# callable(ctx, identity) — callables let a destructive positive face aim at a
# fresh scratch resource while the deny faces aim at agent A.

PathLike = str | Callable[[Ctx, str], str]
BodyLike = Any


@dataclass
class Route:
    """One gated row. ``requires`` names the route's declared principal floor;
    ``overrides`` carries ONLY at-or-above-floor semantic statuses (default
    200). Below-floor cells are derived (403) and may never be hand-written."""

    requires: str
    path: PathLike | None = None  # default: the manifest path itself (no params)
    body: BodyLike | Callable[[Ctx, str], Any] | None = None
    notes: str = ""
    overrides: dict[str, int] = field(default_factory=dict)
    check: Callable[[Ctx, str, httpx.Response], None] | None = None

    @property
    def expect(self) -> dict[str, int]:
        floor = _REQUIRES_RANK[self.requires]
        out: dict[str, int] = {"none": 401}
        for identity, rank in _IDENTITY_RANK.items():
            if rank < floor:
                assert identity not in self.overrides, (
                    f"below-floor cell {identity!r} must be derived, not written"
                )
                out[identity] = 403
            else:
                out[identity] = self.overrides.get(identity, 200)
        return out


def _member_path(template: str):
    """{member_id}-target rows: positive admin faces get a FRESH scratch member
    (the row may mutate/destroy it); everyone else aims at agent A."""

    def build(ctx: Ctx, identity: str) -> str:
        target = (
            ctx.fresh_member() if identity in _ADMIN_FACES else ctx.agent_a.member_id
        )
        return template.format(member_id=target)

    return build


def _offer_mfa(ctx: Ctx) -> None:
    """Turn the ship-dark feature flag ON — the precondition for enrol/activate.

    Idempotent and inert: offering the factor arms nothing, so this cannot leave
    a later login fixture needing a code.
    """
    ctx.client.post(
        "/api/auth/mfa/offer",
        json={"offered": True},
        headers={"Authorization": f"Bearer {ctx.owner_token}"},
    )


def _mfa_enroll_path(ctx: Ctx, identity: str) -> str:
    """The enroll row's path builder — it exists only to seed the feature flag
    for the owner face, which would otherwise get a 403 instead of the 200 this
    matrix pins."""
    if identity == "owner":
        _offer_mfa(ctx)
    return "/api/auth/mfa/enroll"


def _mfa_activate_body(ctx: Ctx, identity: str):
    """Body for the mfa/activate row, with its own precondition.

    The owner (only at-or-above-floor) face ENROLS first, so a pending secret is
    guaranteed present and the wrong code below is refused as a wrong code (401)
    rather than as "nothing pending" (409). Denied identities must stay
    side-effect free, so they just get the body.

    Enrolling is safe to repeat: it overwrites any earlier UNPROVEN pending
    secret and arms nothing, so this cannot leave an active factor behind for a
    later login fixture to trip over.
    """
    if identity == "owner":
        _offer_mfa(ctx)
        ctx.client.post(
            "/api/auth/mfa/enroll",
            headers={"Authorization": f"Bearer {ctx.owner_token}"},
        )
    # The REAL password with a WRONG code, so the 401 is earned by the code and
    # not by a missing field (which would be a 422 and prove nothing about the
    # authz gate this matrix exists to pin). activate demands both factors.
    return {"password": os.environ["OC_OWNER_PASSWORD"], "code": "000000"}


def _matrix_member_avatar_delete_path(ctx: Ctx, identity: str) -> str:
    """Seed the owner-positive DELETE face without relying on row order.

    Denied identities must remain side-effect free; only the owner cell creates
    the precondition that makes a no-op DELETE distinguishable from a working
    one. The semantic blob cleanup is pinned more deeply in test_rest_happy.
    """
    path = f"/api/members/{ctx.agent_a.member_id}/avatar"
    if identity == "owner":
        seeded = ctx.client.put(
            path + "?mime=image/png",
            content=_AVATAR_PNG_BYTES,
            headers={"Authorization": f"Bearer {ctx.owner_token}"},
        )
        assert seeded.status_code == 200, (
            f"avatar DELETE matrix seed failed: {seeded.status_code} {seeded.text}"
        )
        url = seeded.json()["avatar_url"]
        assert url.startswith("/api/chat/attachment/ava-")
        ctx._avatar_delete_urls[identity] = url
    return path


def _check_matrix_member_avatar_delete(
    ctx: Ctx, identity: str, response: httpx.Response
) -> None:
    if identity != "owner":
        return
    data = response.json()
    assert data["member_id"] == ctx.agent_a.member_id and data["avatar_url"] == "", data
    old_url = ctx._avatar_delete_urls.pop(identity)
    old = ctx.client.get(
        old_url,
        headers={"Authorization": f"Bearer {ctx.owner_token}"},
    )
    assert old.status_code == 404, (
        f"avatar DELETE matrix row left its seeded blob reachable: "
        f"{old.status_code} {old.text[:200]}"
    )


def _matrix_owner_avatar_delete_path(ctx: Ctx, identity: str) -> str:
    """Seed the owner-positive DELETE face; denied faces stay side-effect free."""
    path = "/api/owner/avatar"
    if identity == "owner":
        seeded = ctx.client.put(
            path + "?mime=image/png",
            content=_AVATAR_PNG_BYTES,
            headers={"Authorization": f"Bearer {ctx.owner_token}"},
        )
        assert seeded.status_code == 200, (
            f"owner avatar DELETE matrix seed failed: {seeded.status_code} {seeded.text}"
        )
        url = seeded.json()["avatar_url"]
        assert url.startswith("/api/chat/attachment/ava-")
        ctx._avatar_delete_urls["owner-avatar:" + identity] = url
    return path


def _check_matrix_owner_avatar_delete(
    ctx: Ctx, identity: str, response: httpx.Response
) -> None:
    if identity != "owner":
        return
    assert response.json()["avatar_url"] == "", response.json()
    old_url = ctx._avatar_delete_urls.pop("owner-avatar:" + identity)
    old = ctx.client.get(
        old_url,
        headers={"Authorization": f"Bearer {ctx.owner_token}"},
    )
    assert old.status_code == 404, (
        f"owner avatar DELETE matrix row left its seeded blob reachable: "
        f"{old.status_code} {old.text[:200]}"
    )


_CONF_CHANNEL_KEY = (
    "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEaxfR8uEsQkf4vOblY6RA8ncDfYEt6zOg9KE5RdiYwpZP40Li"
    "/hp/m47n60p8D54WK84zV2sxXs7LtkBoN79R9Q=="
)
_CONF_BROWSER_CHANNEL_KEY = (
    "MCowBQYDK2VwAyEA"
    "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo="
)


def _check_renewed_credential(
    ctx: Ctx, identity: str, response: httpx.Response
) -> None:
    """The warden face must come back with a credential for ITSELF that the
    station actually accepts. A 200 carrying a token nobody checked is the
    failure this endpoint cannot afford: the warden writes what it gets over the
    only credential the host has and then re-execs into it."""
    if identity != "warden":
        return
    data = response.json()
    assert data["machine_id"] == ctx.warden.member_id, (
        f"renewal reported machine_id={data.get('machine_id')!r}, but the endpoint "
        f"names no target and must act on the caller's own sub "
        f"({ctx.warden.member_id!r})"
    )
    assert data["token"], "renewal answered 200 with no token"
    # §1.6: the renewal mint is the SAME mint the install paths use, so the
    # credential it hands back expires on auth.warden_credential_lifetime_secs
    # like every other one. This was `expires_in=0` (permanent) until T-fc53
    # 第二段. Compared against the station's own answer rather than a literal:
    # the setting is owner-adjustable, and what must hold is that the two agree.
    policy = ctx.client.get(
        "/api/machines/credential-policy",
        headers={"Authorization": f"Bearer {data['token']}"},
    )
    assert policy.status_code == 200, policy.text
    lifetime = policy.json()["lifetime_secs"]
    assert data["expires_in"] == lifetime, (
        f"renewal answered expires_in={data['expires_in']} while the station's "
        f"credential policy says {lifetime}. The renewal threshold is derived from "
        f"the policy number and the credential dies on the expires_in one; a fleet "
        f"whose two numbers disagree renews after it has already been refused."
    )
    probe = ctx.client.get(
        "/api/machines",
        headers={"Authorization": f"Bearer {data['token']}"},
    )
    assert probe.status_code == 200, (
        f"the credential the station just minted does not authenticate: "
        f"{probe.status_code} {probe.text[:200]}"
    )


def _check_credential_policy(
    ctx: Ctx, _identity: str, response: httpx.Response
) -> None:
    """Every identity that clears the floor must get the SAME number, and it
    must be the number the settings face reports.

    Both halves are the point. "Names no target and varies by nobody" is what
    the route's own justification for sitting on the lowest floor rests on, so
    a per-caller answer appearing here would invalidate that argument rather
    than merely change a status. And equality with ``GET /api/settings`` is what
    stops this face from drifting into a second, stale copy of the setting: a
    warden that renews on a number the owner never typed is the failure mode
    this endpoint exists to prevent.

    The hook is called for EVERY cell, including the anonymous 401, so the
    negative face is stepped over here: its status is already the assertion and
    its body is an error envelope, not a policy."""
    if response.status_code != 200:
        return
    data = response.json()
    lifetime = data.get("lifetime_secs")
    assert isinstance(lifetime, int) and not isinstance(lifetime, bool), (
        f"lifetime_secs must be an integer, got {lifetime!r}"
    )
    assert lifetime > 0, f"lifetime_secs must be positive, got {lifetime}"
    settings = ctx.client.get(
        "/api/settings", headers={"Authorization": f"Bearer {ctx.owner_token}"}
    )
    assert settings.status_code == 200, (
        f"settings read for the cross-check failed: "
        f"{settings.status_code} {settings.text[:200]}"
    )
    declared = settings.json()["warden_credential_lifetime_secs"]
    assert lifetime == declared, (
        f"credential-policy answers lifetime_secs={lifetime}, but the settings "
        f"face reports warden_credential_lifetime_secs={declared} — the two are "
        f"the same org setting and a warden renews on the first one"
    )


def _matrix_webhook_requests_path(ctx: Ctx) -> str:
    """A fresh webhook endpoint on agent A (unique id per cell — the deny faces
    403 before resolve; only the owner face reads it)."""
    endpoint_id = f"conf-hook-{uuid.uuid4().hex[:8]}"
    r = ctx.client.post(
        f"/api/members/{ctx.agent_a.member_id}/webhooks",
        json={"endpoint_id": endpoint_id},
        headers={"Authorization": f"Bearer {ctx.owner_token}"},
    )
    assert r.status_code == 200, f"scratch webhook failed: {r.status_code} {r.text}"
    return f"/api/members/{ctx.agent_a.member_id}/webhooks/{endpoint_id}/requests"


def _matrix_card(ctx: Ctx) -> str:
    """A fresh WAITING reply card (owner-opened scratch — the matrix probes
    authz faces, not initiator semantics)."""
    r = ctx.client.post(
        "/api/reply-cards",
        json={"kind": "decision", "summary": "conf matrix scratch card",
              "options": [{"text": "AI pick"}, {"text": "other"}], "linked_task": None},
        headers={"Authorization": f"Bearer {ctx.owner_token}"},
    )
    assert r.status_code == 200, f"scratch card failed: {r.status_code} {r.text}"
    return r.json()["id"]


def _matrix_external_base_url(ctx: Ctx) -> None:
    """Links need the station's public address, which the console reports."""
    r = ctx.client.put(
        "/api/external-base-url",
        json={"base_url": "https://studio.example.com"},
        headers={"Authorization": f"Bearer {ctx.owner_token}"},
    )
    assert r.status_code == 200, f"external base url failed: {r.status_code} {r.text}"


def _matrix_ordinary_card(ctx: Ctx) -> str:
    """A fresh card that may become external."""
    _matrix_external_base_url(ctx)
    return _matrix_card(ctx)


def _matrix_external_card(
    ctx: Ctx, answered: bool = False, confirmed: bool = False, author: str = ""
) -> str:
    """A fresh external card, by default the owner's and still waiting for the outside person."""
    _matrix_external_base_url(ctx)
    r = ctx.client.post(
        "/api/reply-cards",
        json={"kind": "decision", "summary": "conf matrix external card",
              "options": [{"text": "yes"}], "linked_task": None,
              "external": True, "external_waiting_for": "Amy"},
        headers={"Authorization": f"Bearer {author or ctx.owner_token}"},
    )
    assert r.status_code == 200, f"external card failed: {r.status_code} {r.text}"
    card_id = r.json()["id"]
    if answered or confirmed:
        token = r.json()["external_link"].partition("#")[2]
        r = ctx.client.post(f"/api/external-cards/{token}/answer", json={"option_idxs": [0]})
        assert r.status_code == 200, f"external answer failed: {r.status_code} {r.text}"
        ctx._external_answered_ts = r.json()["external_answer"]["answered_ts"]
    if confirmed:
        r = ctx.client.post(
            f"/api/reply-cards/{card_id}/external-answer/confirm",
            json={"answered_ts": ctx._external_answered_ts},
            headers={"Authorization": f"Bearer {ctx.owner_token}"},
        )
        assert r.status_code == 200, f"confirmation failed: {r.status_code} {r.text}"
    return card_id


def _matrix_card_opened_by_agent_a(ctx: Ctx) -> str:
    """A fresh WAITING card whose AUTHOR is agent A.

    T-1b88: expire is the one card verb where the initiator matters, so this row
    cannot use the owner-opened scratch card for the agent faces — agent_self
    must be hitting a card it actually opened (200, the author exception) and
    agent_other must be hitting someone ELSE's card (403). One card per
    invocation because expiring is one-shot terminal.
    """
    r = ctx.client.post(
        "/api/reply-cards",
        json={"kind": "decision", "summary": "conf matrix agent-A card",
              "options": [{"text": "AI pick"}, {"text": "other"}], "linked_task": None},
        headers={"Authorization": f"Bearer {ctx.agent_a.token}"},
    )
    assert r.status_code == 200, f"agent-A card failed: {r.status_code} {r.text}"
    return r.json()["id"]


def _matrix_answered_card(ctx: Ctx) -> str:
    """A fresh ANSWERED reply card (the PUT re-answer positive face's target)."""
    card_id = _matrix_card(ctx)
    r = ctx.client.post(
        f"/api/reply-cards/{card_id}/answer",
        json={"option_idxs": [0]},
        headers={"Authorization": f"Bearer {ctx.owner_token}"},
    )
    assert r.status_code == 200, f"scratch answer failed: {r.status_code} {r.text}"
    return card_id


def _matrix_reminder(ctx: Ctx) -> str:
    r = ctx.client.post(
        "/api/reminders",
        json={"body": "conf matrix reminder", "remind_ts": 4102444800,
              "member_id": ctx.agent_a.member_id},
        headers={"Authorization": f"Bearer {ctx.owner_token}"},
    )
    assert r.status_code == 200, f"scratch reminder failed: {r.status_code} {r.text}"
    return r.json()["id"]


def _matrix_task(ctx: Ctx) -> str:
    """A fresh ad-hoc task EXECUTED BY agent A (owner-created scratch — the
    matrix probes authz faces; agent_self rows then act as the executor)."""
    r = ctx.client.post(
        "/api/tasks",
        json={"title": "conf matrix task",
              "executor_member_id": ctx.agent_a.member_id},
        headers={"Authorization": f"Bearer {ctx.owner_token}"},
    )
    assert r.status_code == 200, f"scratch task failed: {r.status_code} {r.text}"
    # T-91: create answers taskCreateResultDTO — the minted id, not the task.
    return r.json()["task_id"]


def _matrix_task_step(ctx: Ctx) -> tuple[str, str]:
    """A fresh task with one planned PENDING step; returns (task_id, step_id).

    Task status is DERIVED from the steps (T-9ca5) — no task-level 'start'
    report exists. The `gate=True` variant retired with the open_gate route
    (T-18): its only caller was that route's matrix row, and a card is now
    opened through POST /api/reply-cards with an explicit linked_task, which
    has its own row and builds its own fixture."""
    h = {"Authorization": f"Bearer {ctx.owner_token}"}
    task_id = _matrix_task(ctx)
    r = ctx.client.post(
        f"/api/tasks/{task_id}/plan",
        json={"steps": [{"name": "conf step", "dod": "done when asserted",
                         "is_gate": False}]},
        headers=h,
    )
    assert r.status_code == 200, f"scratch plan failed: {r.status_code} {r.text}"
    # submit_plan answers with a bounded receipt (T-a98d) — the rows come from
    # the read face.
    step_id = ctx.client.get(f"/api/tasks/{task_id}", headers=h).json()["steps"][0]["id"]
    return task_id, step_id


def _matrix_ready_task(ctx: Ctx) -> str:
    """A fresh task executed by agent A with every step reported done, so it
    sits in ``ready_for_done`` — mark_task_done's precondition (T-182)."""
    task_id, step_id = _matrix_task_step(ctx)
    h = {"Authorization": f"Bearer {ctx.agent_a.token}"}
    for body in ({"status": "in_progress"}, {"status": "done"}):
        r = ctx.client.post(
            f"/api/tasks/{task_id}/steps/{step_id}/status", json=body, headers=h)
        assert r.status_code == 200, f"scratch step report failed: {r.status_code} {r.text}"
    return task_id


def _matrix_task_two_steps(ctx: Ctx) -> tuple[str, list[str]]:
    """A fresh task with TWO planned PENDING steps; (task_id, [step ids]).

    Two rather than one because both callers need a plan that survives what
    they do to it: deleting the LAST remaining step is a 400 (a planned task
    cannot have zero steps), and a one-step reorder cannot express an order."""
    h = {"Authorization": f"Bearer {ctx.owner_token}"}
    task_id = _matrix_task(ctx)
    r = ctx.client.post(
        f"/api/tasks/{task_id}/plan",
        json={"steps": [{"name": "conf a", "dod": "asserted"},
                        {"name": "conf b", "dod": "asserted"}]},
        headers=h,
    )
    assert r.status_code == 200, f"scratch plan failed: {r.status_code} {r.text}"
    steps = ctx.client.get(f"/api/tasks/{task_id}", headers=h).json()["steps"]
    return task_id, [st["id"] for st in steps]


def _matrix_delete_path(ctx: Ctx, _identity: str) -> str:
    """Aims at the FIRST of two pending steps, so the delete leaves a plan
    behind."""
    task_id, step_ids = _matrix_task_two_steps(ctx)
    return f"/api/tasks/{task_id}/steps/{step_ids[0]}/delete"


def _matrix_reorder_path(ctx: Ctx, identity: str) -> str:
    """Stashes the REVERSED id list for the body lambda to send. Path is
    resolved before body (the same handshake the avatar DELETE row uses), and
    one fixture per identity keeps the cells independent. Reversed rather than
    as-is: a no-op order would pass on an implementation that ignored the body
    entirely."""
    task_id, step_ids = _matrix_task_two_steps(ctx)
    ctx._reorder_step_ids[identity] = list(reversed(step_ids))
    return f"/api/tasks/{task_id}/steps/reorder"


def _matrix_closed_task(ctx: Ctx) -> str:
    """A fresh TERMINATED task executed by agent A — the terminal-task face
    for routes that stay open after a close (the task's own text)."""
    task_id = _matrix_task(ctx)
    r = ctx.client.post(
        f"/api/tasks/{task_id}/mark-terminated",
        headers={"Authorization": f"Bearer {ctx.owner_token}"},
    )
    assert r.status_code == 200, f"scratch terminate failed: {r.status_code} {r.text}"
    return task_id


def _matrix_manual(ctx: Ctx) -> str:
    """A fresh task manual (owner-created scratch); returns its type_key."""
    type_key = f"conf-type-{uuid.uuid4().hex[:8]}"
    r = ctx.client.post(
        "/api/task-manuals", json={"type_key": type_key},
        headers={"Authorization": f"Bearer {ctx.owner_token}"},
    )
    assert r.status_code == 200, f"scratch manual failed: {r.status_code} {r.text}"
    return type_key


def _matrix_task_artifact(ctx: Ctx) -> tuple[str, str]:
    """A fresh task (executed by agent A) with ONE link artifact pinned by the
    owner; returns (task_id, artifact_id) — the remove face's target. Only the
    at-or-above-floor faces (owner/admin) reach the handler; the deny faces 403
    before the artifact is ever read."""
    task_id = _matrix_task(ctx)
    r = ctx.client.post(
        f"/api/tasks/{task_id}/artifact",
        json={"kind": "link", "url": "https://example.com/pr/1", "name": "conf PR"},
        headers={"Authorization": f"Bearer {ctx.owner_token}"},
    )
    assert r.status_code == 200, f"scratch artifact failed: {r.status_code} {r.text}"
    return task_id, r.json()["artifact_id"]


def _matrix_task_file_artifact(ctx: Ctx) -> tuple[str, str]:
    """A fresh task (executed by agent A) with ONE FILE artifact pinned by the
    owner; returns (task_id, artifact_id) — the raw-body replace face's target.

    A FILE and not the link `_matrix_task_artifact` pins, because the upload
    replace route refuses a LINK artifact outright (400: the kind is immutable
    across versions). Aimed at a link, every at-or-above-floor cell would be a
    400 that says nothing about the authz gate this table exists to pin.

    The blob is seeded through the chat-attachment upload and bound with the
    JSON add verb, so the route under test is never its own fixture."""
    task_id = _matrix_task(ctx)
    h = {"Authorization": f"Bearer {ctx.owner_token}"}
    up = ctx.client.post(
        "/api/chat/attachments?filename=conf-report.md&mime=application/octet-stream",
        content=b"# conf matrix report\n",
        headers=h,
    )
    assert up.status_code == 200, f"scratch blob failed: {up.status_code} {up.text}"
    r = ctx.client.post(
        f"/api/tasks/{task_id}/artifact",
        json={"kind": "file", "attachment_id": up.json()["id"], "name": "conf report"},
        headers=h,
    )
    assert r.status_code == 200, (
        f"scratch file artifact failed: {r.status_code} {r.text}"
    )
    return task_id, r.json()["artifact_id"]


def _matrix_reassigning_task(ctx: Ctx) -> str:
    """A fresh task under the `reassigning` LOCK whose NEW executor is agent A —
    so agent_self (A) may claim it (2xx, lock cleared) while agent_other (B) is
    403 (executor guard). Created executed by a fresh member, then the owner
    reassigns it (kind=staff) to agent A → lock=reassigning, executor=A."""
    h = {"Authorization": f"Bearer {ctx.owner_token}"}
    r = ctx.client.post(
        "/api/tasks",
        json={"title": "conf matrix reassigning task",
              "executor_member_id": ctx.fresh_member()},
        headers=h,
    )
    assert r.status_code == 200, f"scratch reassign-seed failed: {r.status_code} {r.text}"
    # T-91: create answers taskCreateResultDTO — the minted id, not the task.
    task_id = r.json()["task_id"]
    r = ctx.client.post(
        f"/api/tasks/{task_id}/reassign",
        json={"target": {"kind": "staff", "member_id": ctx.agent_a.member_id}},
        headers=h,
    )
    assert r.status_code == 200, f"scratch reassign failed: {r.status_code} {r.text}"
    assert r.json()["lock"] == "reassigning", r.text
    return task_id


def _matrix_lore_entry(ctx: Ctx) -> str:
    """A fresh 傳承 entry WRITTEN BY AGENT A; returns its ``L-<n>`` id.

    Agent A and not the owner, for two independent reasons. The first is that
    the owner CANNOT write one: the write face files under the writer's own
    boot document and the owner has no roster row to name (api_lore.go,
    ``case m == nil:`` → 400 — the same fact the POST /api/lore row below
    pins). The second is that it is the author that makes the two governance
    rows say anything: ``callerMayGovernLore`` lets a caller without admin
    capability act ONLY on an entry whose pinned ``author_id`` is its own, so
    an owner- or admin-written fixture would turn agent_self's cell from "the
    author exception holds" into a second copy of agent_other's 403.

    One entry per cell (the path callables call this per identity), like the
    scratch cards and tasks above: both verbs MUTATE the row they are aimed
    at, and neither cell should be able to see what the previous one left.
    """
    r = ctx.client.post(
        "/api/lore",
        json={"title": "conf matrix lore", "body": "conf matrix lore body", "lore_type": "other"},
        headers={"Authorization": f"Bearer {ctx.agent_a.token}"},
    )
    assert r.status_code == 200, f"scratch lore entry failed: {r.status_code} {r.text}"
    return r.json()["id"]


def _matrix_shared_doc(ctx: Ctx, *, versions: int = 0) -> str:
    """A fresh link shared document made by the owner; returns its ``sd-`` id.

    One per cell, like the scratch tasks: replace, restore
    and delete mutate the row they aim at. ``versions`` replaces it that many
    times so a restore cell has a retained version to name."""
    headers = {"Authorization": f"Bearer {ctx.owner_token}"}
    r = ctx.client.post(
        "/api/shared-docs",
        json={"kind": "link", "name": "conf shared doc", "url": "https://example.com/doc/0"},
        headers=headers,
    )
    assert r.status_code == 200, f"scratch shared doc failed: {r.status_code} {r.text}"
    doc_id = r.json()["id"]
    for n in range(versions):
        r = ctx.client.post(
            f"/api/shared-docs/{doc_id}/replace",
            json={"url": f"https://example.com/doc/{n + 1}"},
            headers=headers,
        )
        assert r.status_code == 200, f"scratch shared doc replace failed: {r.status_code} {r.text}"
    return doc_id


def _matrix_shared_doc_version(ctx: Ctx) -> tuple[str, int]:
    """A fresh shared document with one retained version; returns (id, version id)."""
    doc_id = _matrix_shared_doc(ctx, versions=1)
    r = ctx.client.get(
        f"/api/shared-docs/{doc_id}/versions",
        headers={"Authorization": f"Bearer {ctx.owner_token}"},
    )
    assert r.status_code == 200, f"scratch shared doc versions failed: {r.status_code} {r.text}"
    return doc_id, r.json()["versions"][0]["id"]


# T-3201 — a boot document's write face takes the EDITABLE HALF and nothing
# else; the server joins the read-only head back on. These rows are about the
# AUTHZ FLOOR, and the body used to read the document first and re-send its head
# under a new body so that a 400 for malformed content could not be mistaken for
# a refusal about who may write. That whole dance is gone with the protocol it
# served: there is no head to carry, so there is no way to carry it wrongly.
def _boot_doc_body(text: str):
    def build(ctx: "Ctx", identity: str) -> dict:
        return {"body": text}

    return build


MATRIX: dict[str, Route] = {
    # ── infra seams ──────────────────────────────────────────────────────────
    "GET /api/events": Route(
        requires="machine",
        notes="status-only stream probe (see _probe_sse)",
    ),
    "POST /api/mcp": Route(
        requires="machine",
        body={"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
    ),
    "POST /api/mint": Route(
        requires="owner",
        body=lambda ctx, _i: {"member_id": ctx.agent_a.member_id, "ttl_days": 1},
    ),
    # ── owner credential + settings (B3) ─────────────────────────────────────
    "POST /api/auth/change-password": Route(
        # positive faces send a WRONG current password (401): a real change
        # would rotate the shared owner credential and revoke the session
        # token fixture, poisoning every later test. The authz choke is what
        # this matrix pins; the full change semantics live in the server unit
        # tests (api_settings_test.go).
        requires="owner",
        overrides={"owner": 401},
        body={"current_password": "conf-wrong-current", "new_password": "conf-new-password"},
    ),
    # ── owner second factor (TOTP) ───────────────────────────────────────────
    # All three are owner-floor. This matrix pins the AUTHZ CHOKE; the ceremony
    # itself (replay floor, both-factors disable, pending survival) is pinned in
    # api_auth_mfa_test.go, because arming a real factor here would make every
    # later login fixture in the run need a TOTP code.
    #
    # 🔴 NO ROW BELOW EVER ARMS A FACTOR, and that is what keeps these three
    # order-independent — the same discipline _matrix_member_avatar_delete_path
    # states for its own row. enroll only ever writes an INERT pending secret
    # (nothing is armed until a code proves it), so every cell here sees the
    # same "no active factor" state no matter which ran first.
    # The read is a plain owner-gated GET: no body, no state change.
    "GET /api/auth/mfa": Route(requires="owner"),
    "GET /api/auth/login-protection": Route(requires="admin_agent"),
    # The ship-dark rollout flag. The owner face turns it ON, which is also the
    # precondition the enroll row below needs — and leaving it on is harmless:
    # offering the feature arms nothing, and every later login fixture in the run
    # still needs no code because no factor is ever activated.
    "POST /api/auth/mfa/offer": Route(
        requires="owner",
        body={"offered": True},
    ),
    "POST /api/auth/mfa/enroll": Route(
        # Honest 200: a pending secret is inert. Nothing downstream is armed.
        # The path builder seeds the feature flag for the owner face (403 without it).
        requires="owner",
        path=_mfa_enroll_path,
    ),
    "POST /api/auth/mfa/activate": Route(
        # 401, and DETERMINISTICALLY so: the body callable enrols first for the
        # owner face, so a pending secret is guaranteed to exist and the wrong
        # code below is refused on its own merits. Expecting 409 here instead
        # would silently depend on whether the enroll row happened to run first.
        requires="owner",
        overrides={"owner": 401},
        body=lambda ctx, identity: _mfa_activate_body(ctx, identity),
    ),
    "POST /api/auth/mfa/disable": Route(
        # 409 — nothing is armed, and (see above) nothing in this matrix ever
        # arms anything, so this holds regardless of row order.
        requires="owner",
        overrides={"owner": 409},
        body={"password": "conf-wrong-current", "code": "000000"},
    ),
    # ── owner passkeys ──────────────────────────────────────────────────────
    # The harness reaches the server on 127.0.0.1, an IP address, which can
    # never be a WebAuthn RP ID: the begin row's owner face is that 400. The
    # localhost faces are in test_rest_happy.py, the full ceremony in the server
    # unit tests (api_auth_passkey_test.go).
    "GET /api/auth/passkeys": Route(requires="owner"),
    "POST /api/auth/passkeys/register/begin": Route(
        requires="owner",
        overrides={"owner": 400},
        body={"current_password": "conf-wrong-current"},
    ),
    "POST /api/auth/passkeys/register/finish": Route(
        requires="owner",
        overrides={"owner": 400},
        body={"ceremony_id": "conf-no-such-ceremony", "credential": {}, "name": "conf"},
    ),
    "DELETE /api/auth/passkeys/{passkey_id}": Route(
        requires="owner",
        path="/api/auth/passkeys/pk-000000000000",
        overrides={"owner": 404},
    ),
    # ── Signing-key ring (T-62) ─────────────────────────────────────────────
    # The read is a plain owner-gated GET: ids and timestamps, never key bytes.
    "GET /api/auth/signing-keys": Route(requires="owner"),
    # 🔑 The owner face here REALLY ROTATES, and that is safe rather than
    # reckless: a rotation ADDS a key and moves the signing mark, leaving every
    # existing key in the ring. Every credential this harness is holding was
    # signed by a key that is still there, so every later row in the run keeps
    # authenticating. (If this row ever starts poisoning the run, the thing that
    # broke is the transition guarantee itself — which is the point of firing it
    # for real instead of degrading it.)
    "POST /api/auth/signing-keys/rotate": Route(requires="owner"),
    # 404 by design — see DEGRADED. A real target would be a key in the ring,
    # and removing one revokes every credential it signed, this harness's
    # included.
    "POST /api/auth/signing-keys/{key_id}/remove": Route(
        requires="owner",
        path="/api/auth/signing-keys/k-no-such-key-t62/remove",
        overrides={"owner": 404},
    ),
    "GET /api/settings": Route(requires="admin_agent"),
    "GET /api/push/public-key": Route(requires="owner"),
    "POST /api/push/subscription": Route(
        requires="owner",
        body={
            "endpoint": "https://push.example.test/conformance",
            "keys": {"p256dh": "conformance-p256dh", "auth": "conformance-auth"},
        },
        overrides={"owner": 204},
    ),
    "DELETE /api/push/subscription": Route(
        requires="owner",
        body={"endpoint": "https://push.example.test/conformance"},
        overrides={"owner": 204},
    ),
    "GET /api/release/check": Route(
        # The harness pins $OC_RELEASE_SITE_BASE at an unroutable loopback
        # (run.sh), so the positive authz faces deterministically answer the
        # honest degraded 200 {"status":"unknown"} — never the real GitHub.
        # Full verdict semantics live in the server unit tests
        # (update_check_test.go).
        requires="admin_agent",
    ),
    "POST /api/update/upgrade": Route(
        # With $OC_RELEASE_SITE_BASE unroutable (run.sh) no newer GitHub
        # release is ever known, so BOTH positive authz faces deterministically
        # answer the "no newer release known" 409 — the trigger's full
        # precondition/execution semantics (the real
        # download+verify+swap+restart body) live in the server unit tests
        # (update_check_test.go / upgrade_test.go).
        requires="admin_agent",
        overrides={"owner": 409, "admin_agent": 409},
    ),
    "POST /api/theme/fetch": Route(
        # T-29c7. The positive faces send a syntactically INVALID url, so both
        # deterministically answer the format 422 and NOTHING leaves the host —
        # the black-box harness must stay hermetic, and a link the harness could
        # actually serve would be a second server to stand up for one row. The
        # format check, the fetch, the size ceiling and the theme-shape
        # validation all live in the server unit tests
        # (api_theme_fetch_t29c7_test.go), which drive a real httptest origin.
        requires="admin_agent",
        overrides={"owner": 422, "admin_agent": 422},
        body={"url": "not-a-url"},
    ),
    "PATCH /api/settings": Route(
        requires="admin_agent",
        body={},  # empty patch = validated no-op read (mutating nothing)
    ),
    # ── custom themes (T-83ef) ───────────────────────────────────────────────
    # This file answers ONE question — who gets past the gate — so every positive
    # face here is aimed at a DETERMINISTIC, NON-MUTATING outcome (a 404 for a
    # theme that does not exist, a 422 for a bundle whose id disagrees with the
    # path). A non-403 IS the proof the identity passed the floor; what the
    # endpoints actually DO is pinned by test_rest_happy.py and by the Go tests.
    # Writing real themes from here would leave rows behind that the list row and
    # the happy suite would then have to reason about.
    "GET /api/themes": Route(requires="admin_agent"),
    "POST /api/themes/import": Route(
        requires="admin_agent",
        # Names no uploaded file: refused for a reason that has nothing to do
        # with identity, and nothing is stored.
        body={"attachment_id": "att-conf-missing"},
        overrides={"owner": 400, "admin_agent": 400},
    ),
    "GET /api/themes/{theme_id}": Route(
        requires="admin_agent",
        path=lambda ctx, _i: "/api/themes/conf-missing-theme",
        overrides={"owner": 404, "admin_agent": 404},
    ),
    "PUT /api/themes/{theme_id}": Route(
        requires="admin_agent",
        path=lambda ctx, _i: "/api/themes/conf-theme-matrix",
        # id disagrees with the path on purpose: refused for a reason that has
        # nothing to do with identity, and nothing is stored.
        body={"id": "conf-theme-other", "name": "conf", "colors": {"--color-bg": "#111"}},
        overrides={"owner": 422, "admin_agent": 422},
    ),
    "DELETE /api/themes/{theme_id}": Route(
        requires="admin_agent",
        path=lambda ctx, _i: "/api/themes/conf-missing-theme",
        overrides={"owner": 404, "admin_agent": 404},
    ),
    # ── theme sets: same discipline as the custom-theme rows above ──────────
    "GET /api/theme-sets": Route(requires="admin_agent"),
    "PUT /api/theme-sets/{set_id}": Route(
        requires="admin_agent",
        path=lambda ctx, _i: "/api/theme-sets/conf-set-matrix",
        # id disagrees with the path on purpose: refused for a reason that has
        # nothing to do with identity, and nothing is stored.
        body={
            "id": "conf-set-other",
            "name": {"zh": "conf", "en": "conf"},
            "day_parts": [
                {"start": "08:00", "theme": "office-light"},
                {"start": "20:00", "theme": "office"},
            ],
        },
        overrides={"owner": 422, "admin_agent": 422},
    ),
    "DELETE /api/theme-sets/{set_id}": Route(
        requires="admin_agent",
        path=lambda ctx, _i: "/api/theme-sets/conf-missing-set",
        overrides={"owner": 404, "admin_agent": 404},
    ),
    # ── members ──────────────────────────────────────────────────────────────
    "GET /api/members": Route(requires="machine"),
    "POST /api/members": Route(
        requires="machine",
        body={"name": "conf-hire-scratch"},
        overrides={
            "warden": 422,
            "agent_self": 422,
            "agent_other": 422,
            "admin_agent": 422,
            "owner": 422,
        },
        notes=(
            "the machine floor still says WHO may knock — below it is still a "
            "flat 403 — but a PLAIN hire (name only) now succeeds for nobody: "
            "kind defaults to staff and a staff member requires a role_key "
            "(422). Naming one is privilege-bearing, so the only hire that can "
            "answer 200 is an admin's; those faces are pinned in "
            "test_hire_escalation_denied below"
        ),
    ),
    "GET /api/members/{member_id}": Route(
        requires="machine",
        path=lambda ctx, _i: f"/api/members/{ctx.agent_a.member_id}",
    ),
    "GET /api/members/{member_id}/boot-context": Route(
        # The positive faces probe an id no roster row carries, so at the
        # floor the gate passes and the handler answers its own 404; a 200
        # here would mean the preview resolved a member that does not exist.
        requires="admin_agent",
        path=lambda _ctx, _i: "/api/members/m-nope/boot-context",
        overrides={"owner": 404, "admin_agent": 404},
    ),
    "PATCH /api/members/{member_id}": Route(
        requires="machine",
        path=lambda ctx, _i: f"/api/members/{ctx.agent_a.member_id}",
        body={"name": "conf-agent-a"},
        notes="member PATCH (name/model/effort) carries no admin choke",
    ),
    "PUT /api/members/{member_id}/avatar": Route(
        requires="owner",
        path=lambda ctx, _i: f"/api/members/{ctx.agent_a.member_id}/avatar",
        body=_AVATAR_PNG_BYTES,
        notes="personal visual identity stays owner-only (T-c826)",
    ),
    "DELETE /api/members/{member_id}/avatar": Route(
        requires="owner",
        path=_matrix_member_avatar_delete_path,
        notes="personal visual identity stays owner-only (T-c826)",
        check=_check_matrix_member_avatar_delete,
    ),
    "PUT /api/owner/avatar": Route(
        requires="owner",
        path=lambda _ctx, _i: "/api/owner/avatar",
        body=_AVATAR_PNG_BYTES,
        notes="the owner's own avatar; no agent, admin included, sets it",
    ),
    "DELETE /api/owner/avatar": Route(
        requires="owner",
        path=_matrix_owner_avatar_delete_path,
        notes="the owner's own avatar; no agent, admin included, removes it",
        check=_check_matrix_owner_avatar_delete,
    ),
    "POST /api/members/{member_id}/activate": Route(
        requires="admin_agent",
        path=_member_path("/api/members/{member_id}/activate"),
        body={},
    ),
    "POST /api/members/{member_id}/relocate": Route(
        # placement-only 改機器 (admin floor). Every non-blank machine_id must
        # now RESOLVE, so the positive faces pin the session's onboarded machine
        # — this row is an AUTHZ row and must not fail on placement validation
        # (the placement contract itself lives in test_rest_happy). Below-floor
        # cells derive to 403 before the resolve ever runs.
        requires="admin_agent",
        path=_member_path("/api/members/{member_id}/relocate"),
        body=lambda ctx, _i: {"machine_id": ctx.machine_id},
    ),
    "POST /api/members/{member_id}/deactivate": Route(
        requires="admin_agent",
        path=_member_path("/api/members/{member_id}/deactivate"),
    ),
    "POST /api/members/{member_id}/force-stop": Route(
        requires="admin_agent",
        path=_member_path("/api/members/{member_id}/force-stop"),
    ),
    "POST /api/members/{member_id}/cost/reset": Route(
        # OWNER floor, alone among the member action rows — the neighbours
        # control a member, this one destroys the owner's own spend record with
        # nothing else in the system holding a copy (T-53). The admin_agent cell
        # is therefore a DERIVED 403 here while it is 200 for every row above,
        # which is the whole point of pinning it.
        requires="owner",
        path=_member_path("/api/members/{member_id}/cost/reset"),
    ),
    "POST /api/accounts/cost/reset": Route(
        # Same OWNER floor as the per-actor reset above. It clears the ACCOUNT's
        # own figure and no member's (owner ruling rc-5c5d7c7c6dcd), but the
        # floor is the same for the same reason: destroying the owner's spend
        # record is not something an agent does on his behalf. The body names a
        # tag nobody has reported under, so the positive faces clear nothing —
        # this row pins WHO MAY PRESS IT, not what it clears (that is
        # test_rest_happy's row and the Go tests).
        requires="owner",
        body={"account": "conf-authz-untouched-account"},
    ),
    "POST /api/members/{member_id}/accelerated-stop": Route(
        # positive faces: 409 — the fresh target has no live session, and
        # 加速停止 is an ESCALATION of a wind-down that is already open. That
        # refusal IS the contract (it is what keeps the button from being a
        # second, harsher stop), so the choke face past the admin guard is what
        # this row pins.
        requires="admin_agent",
        overrides={"owner": 409, "admin_agent": 409},
        path=_member_path("/api/members/{member_id}/accelerated-stop"),
    ),
    "POST /api/members/{member_id}/refocus": Route(
        # positive faces: 409 — the fresh target is OFFLINE and refocus is
        # online-only; the choke face (past the admin guard) is what we pin.
        requires="admin_agent",
        overrides={"owner": 409, "admin_agent": 409},
        path=_member_path("/api/members/{member_id}/refocus"),
    ),
    "DELETE /api/members/{member_id}": Route(
        requires="admin_agent",
        path=_member_path("/api/members/{member_id}"),
    ),
    # ── webhooks (M4) — a member's 回呼端點 config CRUD; ALL FOUR verbs sit at
    # the admin_agent floor since T-5336 (owner 2026-07-27). Every response here
    # carries WebhookEndpointDTO, and that DTO carries the endpoint's PLAINTEXT
    # inlet token — so the read face is exactly as sensitive as the write faces
    # and gets the same floor. Before the ruling these were requires=machine and
    # every below-floor cell below was a 200/404, not a 403.
    # GET/POST aim at agent A (list is safe; each create uses a UNIQUE
    # endpoint_id so the per-identity faces never collide on the per-member
    # uniqueness 409). PATCH/DELETE are DEGRADED — probed with a missing
    # endpoint id (404 for the AT-OR-ABOVE-floor faces only) — see DEGRADED.
    "GET /api/members/{member_id}/webhooks": Route(
        requires="admin_agent",
        path=lambda ctx, _i: f"/api/members/{ctx.agent_a.member_id}/webhooks",
    ),
    "POST /api/members/{member_id}/webhooks": Route(
        requires="admin_agent",
        path=lambda ctx, _i: f"/api/members/{ctx.agent_a.member_id}/webhooks",
        body=lambda _ctx, _i: {"endpoint_id": f"conf-hook-{uuid.uuid4().hex[:8]}"},
    ),
    "PATCH /api/members/{member_id}/webhooks/{endpoint_id}": Route(
        requires="admin_agent",
        overrides={i: 404 for i in _ADMIN_FACES},
        path=lambda ctx, _i: (
            f"/api/members/{ctx.agent_a.member_id}/webhooks/ep-conf-missing"
        ),
        body={"status": "disabled"},
    ),
    "DELETE /api/members/{member_id}/webhooks/{endpoint_id}": Route(
        requires="admin_agent",
        overrides={i: 404 for i in _ADMIN_FACES},
        path=lambda ctx, _i: (
            f"/api/members/{ctx.agent_a.member_id}/webhooks/ep-conf-missing"
        ),
    ),
    # The /in debug ring buffer is OWNER-ONLY (raw unverified external
    # payloads): every below-owner identity — admin agent included — is a
    # derived flat 403. The owner face reads a freshly seeded real endpoint.
    "GET /api/members/{member_id}/webhooks/{endpoint_id}/requests": Route(
        requires="admin_agent",
        path=lambda ctx, _i: _matrix_webhook_requests_path(ctx),
    ),
    # ── scheduled messages (T-f059) — the clock-driven twin of the webhook
    # CRUD; all four verbs sit at the admin_agent floor. Unlike the webhook DTO
    # this one carries NO credential, so the floor is for consistency with the
    # neighbouring config CRUD, not secrecy. GET/POST aim at agent A (list is
    # safe; each create makes its own row, and there is no per-member
    # uniqueness key to collide on). PATCH/DELETE are DEGRADED — probed with a
    # missing schedule id, so only the at-or-above-floor faces reach the 404.
    "GET /api/members/{member_id}/scheduled-messages": Route(
        requires="admin_agent",
        path=lambda ctx, _i: (
            f"/api/members/{ctx.agent_a.member_id}/scheduled-messages"
        ),
    ),
    "POST /api/members/{member_id}/scheduled-messages": Route(
        requires="admin_agent",
        path=lambda ctx, _i: (
            f"/api/members/{ctx.agent_a.member_id}/scheduled-messages"
        ),
        body=lambda _ctx, _i: {
            "label": f"conf-sched-{uuid.uuid4().hex[:8]}",
            "body": "conformance matrix schedule",
            "cadence": "daily",
            "hour": 9,
            "minute": 0,
            "timezone": "Asia/Taipei",
        },
    ),
    "PATCH /api/members/{member_id}/scheduled-messages/{schedule_id}": Route(
        requires="admin_agent",
        overrides={i: 404 for i in _ADMIN_FACES},
        path=lambda ctx, _i: (
            f"/api/members/{ctx.agent_a.member_id}"
            "/scheduled-messages/sch-conf-missing"
        ),
        body={"status": "disabled"},
    ),
    "DELETE /api/members/{member_id}/scheduled-messages/{schedule_id}": Route(
        requires="admin_agent",
        overrides={i: 404 for i in _ADMIN_FACES},
        path=lambda ctx, _i: (
            f"/api/members/{ctx.agent_a.member_id}"
            "/scheduled-messages/sch-conf-missing"
        ),
    ),
    # A member touches only its own reminders and those of tasks it executes, so
    # agent B on agent A's reminder is the handler's 403.
    "GET /api/reminders": Route(requires="agent"),
    "POST /api/reminders": Route(
        requires="agent",
        overrides={"agent_other": 403},
        body=lambda ctx, _i: {
            "body": "conformance matrix reminder",
            "remind_ts": 4102444800,
            "member_id": ctx.agent_a.member_id,
        },
    ),
    "PATCH /api/reminders/{reminder_id}": Route(
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, _i: f"/api/reminders/{_matrix_reminder(ctx)}",
        body={"body": "conformance matrix reminder, changed"},
    ),
    "DELETE /api/reminders/{reminder_id}": Route(
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, _i: f"/api/reminders/{_matrix_reminder(ctx)}",
    ),
    # T-8b0d: the SAME bounded wake snapshot as /api/resume-summary, for a
    # TARGET member instead of the caller (control-others; member_id is a
    # target param). requires=admin_agent — a plain agent is a flat 403; the
    # original /api/resume-summary row and its identity lock are untouched.
    "GET /api/members/{member_id}/resume-summary": Route(
        requires="admin_agent",
        path=_member_path("/api/members/{member_id}/resume-summary"),
    ),
    # ── self-report presence (identity from token, no target param) ─────────
    "POST /api/self/waking": Route(
        # owner: sub="owner" has no roster row → 404 (self-report is agent-only
        # by construction). Every roster-backed principal reports for ITSELF.
        requires="machine",
        overrides={"owner": 404},
        body={},
    ),
    "POST /api/self/stopping": Route(
        requires="machine", overrides={"owner": 404}, body={}
    ),
    "POST /api/self/stopped": Route(
        requires="machine", overrides={"owner": 404}, body={}
    ),
    "POST /api/self/refocus": Route(
        # restart_self: a self-op at the machine floor. owner (sub="owner") has
        # no roster row → 404 (self-op is agent-only by construction). Every
        # roster-backed identity resolves fine but is OFFLINE in the black-box
        # harness (no live SSE), so the online-only guard answers 409 — the
        # positive 200 stamp path (online + past the liveness floor) and the
        # 429 minimum-liveness refusal are pinned in the server unit tests
        # (api_members_restartself_test.go).
        requires="machine",
        overrides={"owner": 404, "agent_self": 409, "agent_other": 409,
                   "admin_agent": 409, "warden": 409},
        body={},
    ),
    # ── chat ─────────────────────────────────────────────────────────────────
    "POST /api/chat": Route(
        requires="machine",
        body={"to": "owner", "body": "conformance ping"},
    ),
    "GET /api/chat": Route(requires="machine"),
    "GET /api/chat/attachment/{attachment_id}": Route(
        # unknown blob id: authz face passes, lookup 404s — uniform across
        # authenticated identities (no attachment fixture in batch 1).
        requires="machine",
        overrides={i: 404 for i in _IDENTITY_RANK},
        path="/api/chat/attachment/att-conf-missing",
    ),
    "GET /api/chat/attachments": Route(
        requires="machine",
        path=lambda ctx, _i: f"/api/chat/attachments?with={ctx.agent_a.member_id}",
    ),
    "GET /api/chat/attachments/{attachment_id}/share-link": Route(
        # unknown blob id: the owner face passes authz and the lookup 404s;
        # every member and warden face is a derived 403. The sig SEMANTICS
        # (single-file grant, bad sig 401, sig scoped to the blob route) are
        # pinned in test_rest_happy.py where the attachment fixture lives.
        requires="owner",
        overrides={"owner": 404},
        path="/api/chat/attachments/att-conf-missing/share-link",
    ),
    "POST /api/chat/attachments": Route(
        # an EMPTY octet-stream body probes the authz choke (which fires before
        # the handler), and every at-floor face then hits the handler's
        # "attachment is empty" 400.
        # The positive upload semantics live in test_rest_happy.py.
        requires="machine",
        overrides={i: 400 for i in _IDENTITY_RANK},
    ),
    # Both comparison rows probe with a SAYABLE address that resolves to
    # nothing, which is deliberately still a 200: the pair route answers a
    # missing side with that side's `gone` marker, and the mint judges shape
    # only. The sig SEMANTICS (credential-less read, tampered sig 401) are
    # pinned in test_rest_happy.py, where the attachment fixture lives.
    "GET /api/diff": Route(
        requires="machine",
        path="/api/diff?before=att-000000000000&after=att-000000000000",
    ),
    "GET /api/diff/share-link": Route(
        requires="owner",
        path="/api/diff/share-link?before=att-000000000000&after=att-000000000000",
    ),
    "POST /api/chat/mark-read": Route(
        requires="machine",
        body={"peer": "owner", "last_read_ts": 1.0},
    ),
    "GET /api/chat/reads": Route(requires="machine"),
    "GET /api/chat/groups": Route(requires="owner"),
    "PUT /api/chat/groups": Route(requires="owner", body={"groups": []}),
    "GET /api/chat/suggested-replies": Route(requires="owner"),
    "PUT /api/chat/suggested-replies/{member_id}": Route(
        requires="owner", path="/api/chat/suggested-replies/mira", body={"replies": []}),
    "DELETE /api/chat/{message_id}": Route(
        # unknown message id: the owner passes the floor and the lookup 404s; the
        # delete semantics are pinned in test_rest_happy.py.
        requires="owner",
        path="/api/chat/c-000000000000",
        overrides={"owner": 404},
    ),
    "GET /api/chat/unread-count": Route(requires="machine"),
    # ── reply cards ──────────────────────────────────────────────────────────
    "POST /api/reply-cards": Route(
        requires="machine",
        body={"kind": "decision", "summary": "conf matrix card",
              "options": [{"text": "AI pick"}, {"text": "other"}], "linked_task": None},
    ),
    "GET /api/reply-cards": Route(requires="machine"),
    "GET /api/reply-cards/count": Route(requires="machine"),
    "GET /api/reply-cards/{card_id}": Route(
        requires="machine",
        path=lambda ctx, _i: f"/api/reply-cards/{_matrix_card(ctx)}",
    ),
    "POST /api/reply-cards/{card_id}/answer": Route(
        # answering is a GOVERNANCE act (requires=admin_agent since T-6020):
        # each positive face answers its OWN fresh waiting card (one-shot);
        # below-floor identities are choked 403 before target resolution (a
        # missing id never leaks a 404 oracle).
        requires="admin_agent",
        path=lambda ctx, i: (
            f"/api/reply-cards/"
            f"{_matrix_card(ctx) if i in _ADMIN_FACES else 'rc-conf-missing'}/answer"
        ),
        body={"option_idxs": [0]},
    ),
    "PUT /api/reply-cards/{card_id}/answer": Route(
        requires="admin_agent",
        path=lambda ctx, i: (
            f"/api/reply-cards/"
            f"{_matrix_answered_card(ctx) if i in _ADMIN_FACES else 'rc-conf-missing'}"
            "/answer"
        ),
        body={"text": "conf matrix revised answer"},
    ),
    "POST /api/reply-cards/{card_id}/secret": Route(
        requires="owner",
        path="/api/reply-cards/rc-000000000000/secret",
        body={"value": "dummy-aaaaaaaaaaaa"},
        overrides={"owner": 404},
    ),
    "POST /api/reply-cards/{card_id}/external": Route(
        requires="owner",
        path=lambda ctx, i: (
            "/api/reply-cards/"
            + (_matrix_ordinary_card(ctx) if i == "owner" else "rc-conf-missing")
            + "/external"
        ),
        body={"waiting_for": "Mailed to Amy"},
    ),
    "PATCH /api/reply-cards/{card_id}/external": Route(
        # Past the floor only the owner, the author (agent A here) and the acting
        # executor of the card's task may: an admin agent is refused like any
        # other member.
        requires="agent",
        overrides={"admin_agent": 403, "agent_other": 403},
        path=lambda ctx, _i: (
            f"/api/reply-cards/{_matrix_external_card(ctx, author=ctx.agent_a.token)}/external"
        ),
        body={"waiting_for": "Mailed to Bo"},
    ),
    "DELETE /api/reply-cards/{card_id}/external": Route(
        requires="owner",
        path=lambda ctx, i: (
            "/api/reply-cards/"
            + (_matrix_external_card(ctx) if i == "owner" else "rc-conf-missing")
            + "/external"
        ),
    ),
    "DELETE /api/reply-cards/{card_id}/external-link": Route(
        requires="owner",
        path=lambda ctx, i: (
            "/api/reply-cards/"
            + (_matrix_external_card(ctx, confirmed=True) if i == "owner" else "rc-conf-missing")
            + "/external-link"
        ),
    ),
    "POST /api/reply-cards/{card_id}/external-answer/confirm": Route(
        requires="owner",
        path=lambda ctx, i: (
            "/api/reply-cards/"
            + (_matrix_external_card(ctx, answered=True) if i == "owner" else "rc-conf-missing")
            + "/external-answer/confirm"
        ),
        # Read after the path, which gives the card its answer.
        body=lambda ctx, _i: {"answered_ts": ctx._external_answered_ts},
    ),
    "POST /api/reply-cards/{card_id}/external-answer/secret/reveal": Route(
        requires="owner",
        path="/api/reply-cards/rc-conf-missing/external-answer/secret/reveal",
        overrides={"owner": 404},
    ),
    "PUT /api/external-base-url": Route(
        requires="owner",
        path="/api/external-base-url",
        body={"base_url": "https://studio.example.com"},
    ),
    "PUT /api/reply-cards/{card_id}/snooze": Route(
        # null: an unsnooze is valid on any waiting card and needs no clock.
        requires="owner",
        path=lambda ctx, i: (
            "/api/reply-cards/"
            + (_matrix_card(ctx) if i == "owner" else "rc-conf-missing")
            + "/snooze"
        ),
        body={"snoozed_until_ts": None},
    ),
    "POST /api/reply-cards/{card_id}/expire": Route(
        # T-1b88 (owner 2026-08-07, card rc-3ff94b116970) revised T-6020 for THIS
        # row: retiring an ask nobody answered is no longer governance when it is
        # your OWN ask, so the floor is `agent` and the caller check is
        # in-handler. This row is therefore the only place on the LIVE wire where
        # the two agent faces must differ: agent_self expires a card it opened
        # (200), agent_other aims at agent A's card and is refused (403). warden
        # stays below the floor and is choked before target resolution.
        # One-shot terminal, so every face burns a FRESH waiting card.
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, i: (
            "/api/reply-cards/"
            + (_matrix_card(ctx) if i in _ADMIN_FACES
               else _matrix_card_opened_by_agent_a(ctx))
            + "/expire"
        ),
    ),
    # ── telemetry / monitoring ───────────────────────────────────────────────
    "POST /api/agent/context": Route(requires="machine", body={"context_pct": 5}),
    "POST /api/agent/activity": Route(
        requires="machine", body={"busy": False, "subagents": []}
    ),
    "POST /api/monitoring/telemetry": Route(
        requires="machine", body={"rate_limits": {}}
    ),
    "GET /api/monitoring": Route(requires="machine"),
    # The warden's runtime-login report. machine is the FLOOR; the handler
    # answers the same 404 to any caller that is not the login's own machine
    # and to an unknown login, so every authenticated cell is 404 here.
    "POST /api/monitoring/runtime-login": Route(
        requires="machine",
        overrides={
            "owner": 404,
            "admin_agent": 404,
            "warden": 404,
            "agent_self": 404,
            "agent_other": 404,
        },
        body={"login_id": "rl-conf-missing", "state": "verifying"},
    ),
    # The warden's runtime-upgrade report: the same floor and the same 404 to
    # every caller that is not the upgrade's own machine.
    "POST /api/monitoring/runtime-upgrade": Route(
        requires="machine",
        overrides={
            "owner": 404,
            "admin_agent": 404,
            "warden": 404,
            "agent_self": 404,
            "agent_other": 404,
        },
        body={"upgrade_id": "ru-conf-missing", "state": "running"},
    ),
    # T-da06: the cockpit's backup-health read. admin_agent floor — it is an
    # operational verdict about the studio's own retreat points, not something
    # an ordinary worker agent needs.
    "GET /api/backup-health": Route(requires="admin_agent"),
    # ── display-name overlays ────────────────────────────────────────────────
    "PATCH /api/accounts/{account_id}": Route(
        requires="machine",
        path="/api/accounts/conf-account-tag",
        body={"display_name": "Conf Account"},
    ),
    "PATCH /api/machines/{machine_id}": Route(
        requires="machine",
        path=lambda ctx, _i: f"/api/machines/{ctx.machine_id}",
        body={"display_name": "Conf Machine"},
    ),
    # ── machines ─────────────────────────────────────────────────────────────
    "GET /api/machines": Route(requires="machine"),
    "POST /api/machines": Route(
        requires="admin_agent",
        body={"display_name": "conf-machine-matrix"},
    ),
    "GET /api/machines/{machine_id}/boot-command": Route(
        requires="admin_agent",
        path=lambda ctx, _i: f"/api/machines/{ctx.machine_id}/boot-command",
    ),
    # The renewal seam a warden drives for itself. requires=machine is the FLOOR,
    # not the audience: principalMachine is the lowest rank, so every authenticated
    # identity clears the route gate and the handler is what refuses — it resolves
    # the caller's own sub to an ACTIVE machine row, and an owner or an ordinary
    # agent is not one. Those 403s are therefore semantic, not derived, which is
    # why they are written here.
    "POST /api/machines/renew-credential": Route(
        requires="machine",
        overrides={
            "owner": 403,
            "admin_agent": 403,
            "agent_self": 403,
            "agent_other": 403,
        },
        check=_check_renewed_credential,
    ),
    # The lifetime number a warden polls to decide when to replace its own
    # credential. It sits on the SAME floor as renew-credential above (rank 0),
    # but unlike that route there is NO warden-only check in the handler: it
    # answers one org setting, identical for every caller, and mints nothing.
    # So every cell here is DERIVED and there are no overrides — every
    # authenticated identity, owner down to warden, gets the same 200, and only
    # "none" is refused.
    #
    # ⚠️ THIS ROW RECORDS THE FLOOR AS IT IS, NOT AS ANYONE CHOSE FOR IT TO BE
    # REVIEWED. The same value is served on GET /api/settings, which requires
    # admin_agent (rank 2) — so `auth.warden_credential_lifetime_secs` is
    # readable two ranks lower through this face than through the settings face.
    # api_machines.go argues that is safe (nothing secret, nothing minted, no
    # per-caller variation); whether the asymmetry is what the owner wants is an
    # interface decision, and this table's job is to state today's truth so that
    # changing it has to be deliberate and reddens here.
    "GET /api/machines/credential-policy": Route(
        requires="machine",
        check=_check_credential_policy,
    ),
    # Auto-join for an upgraded machine: same floor and same handler-side
    # warden-only refusal as renew-credential, so the non-machine 403s are
    # semantic. The key is the P-256 generator point (a public constant, not a
    # secret); re-presenting it is idempotent, so the warden cell stays 200.
    "POST /api/machines/channel-key": Route(
        requires="machine",
        body={"public_key": _CONF_CHANNEL_KEY, "label": "conformance"},
        overrides={
            "owner": 403,
            "admin_agent": 403,
            "agent_self": 403,
            "agent_other": 403,
        },
    ),
    # Owner only (MCP-excluded): the join code it mints lets a machine join the
    # encrypted channel. Enforce is off in the harness, so the owner's direct
    # request is the 200; the under-enforce refusal is in api_machine_join_test.go.
    "POST /api/machines/install-command": Route(
        requires="owner", body={"display_name": "conformance install-command"},
    ),
    "GET /api/channel/status": Route(requires="admin_agent"),
    # The key is the RFC 8032 test-vector Ed25519 public key (a published
    # constant); re-presenting an active browser key is idempotent, so the
    # owner cell stays 200 however often the row runs.
    "POST /api/channel/browser-key": Route(
        requires="owner",
        body={"public_key": _CONF_BROWSER_CHANNEL_KEY, "label": "conformance"},
    ),
    # Owner personal security (MCP-excluded). The owner face is a DIRECT request,
    # which the handler refuses 409 — see DEGRADED: turning it on for real would
    # revoke every credential this harness holds.
    "POST /api/channel/enforce": Route(requires="owner", overrides={"owner": 409}),
    "POST /api/channel/migration/ask-assistant": Route(requires="owner"),
    "POST /api/machines/{machine_id}/bootstrap-here": Route(
        # DEGRADED positive faces: unknown machine id → 404 (resolve runs
        # AFTER the admin_agent choke, BEFORE the host subprocess) — never
        # installs, so this row never touches the real OS.
        requires="admin_agent",
        overrides={"owner": 404, "admin_agent": 404},
        path="/api/machines/m-conf-missing/bootstrap-here",
    ),
    "POST /api/machines/{machine_id}/teardown-here": Route(
        # DEGRADED positive faces: same reasoning as bootstrap-here.
        requires="admin_agent",
        overrides={"owner": 404, "admin_agent": 404},
        path="/api/machines/m-conf-missing/teardown-here",
    ),
    "POST /api/machines/{member_id}/uninstall": Route(
        # positive faces: the scratch machine's warden is OFFLINE → treated as
        # already uninstalled (200, dispatched=false) — no live command path.
        requires="admin_agent",
        path=lambda ctx, _i: f"/api/machines/{ctx.machine_id}/uninstall",
    ),
    "POST /api/machines/{member_id}/upgrade": Route(
        # positive faces: the scratch machine's warden is OFFLINE → nothing to
        # command (200, dispatched=false) — fire-and-forget, no durable write.
        requires="admin_agent",
        path=lambda ctx, _i: f"/api/machines/{ctx.machine_id}/upgrade",
    ),
    # Runtime login. The scratch machine's warden is OFFLINE, so a start that
    # clears the admin_agent choke is the honest 409 and nothing is relayed;
    # the other three faces name a login that does not exist (404).
    "POST /api/machines/{machine_id}/runtime-login": Route(
        requires="admin_agent",
        overrides={"owner": 409, "admin_agent": 409},
        path=lambda ctx, _i: f"/api/machines/{ctx.machine_id}/runtime-login",
        body={"runtime": "claude"},
    ),
    "GET /api/machines/{machine_id}/runtime-login/{login_id}": Route(
        requires="admin_agent",
        overrides={"owner": 404, "admin_agent": 404},
        path=lambda ctx, _i: f"/api/machines/{ctx.machine_id}/runtime-login/rl-conf-missing",
    ),
    "POST /api/machines/{machine_id}/runtime-login/{login_id}/code": Route(
        requires="admin_agent",
        overrides={"owner": 404, "admin_agent": 404},
        path=lambda ctx, _i: f"/api/machines/{ctx.machine_id}/runtime-login/rl-conf-missing/code",
        body={"code": "conf-code"},
    ),
    "POST /api/machines/{machine_id}/runtime-login/{login_id}/cancel": Route(
        requires="admin_agent",
        overrides={"owner": 404, "admin_agent": 404},
        path=lambda ctx, _i: f"/api/machines/{ctx.machine_id}/runtime-login/rl-conf-missing/cancel",
    ),
    # Runtime upgrade: the same offline-warden 409 on start, and a read of an
    # upgrade that does not exist is 404.
    # The scratch machine is offline, so the one caller the floor admits is
    # answered 409 and nothing is sent.
    "POST /api/machines/{machine_id}/disk-cleanup/ask-assistant": Route(
        requires="owner",
        overrides={"owner": 409},
        path=lambda ctx, _i: f"/api/machines/{ctx.machine_id}/disk-cleanup/ask-assistant",
    ),
    "POST /api/machines/{machine_id}/runtime-upgrade": Route(
        requires="admin_agent",
        overrides={"owner": 409, "admin_agent": 409},
        path=lambda ctx, _i: f"/api/machines/{ctx.machine_id}/runtime-upgrade",
        body={"runtime": "claude"},
    ),
    "GET /api/machines/{machine_id}/runtime-upgrade/{upgrade_id}": Route(
        requires="admin_agent",
        overrides={"owner": 404, "admin_agent": 404},
        path=lambda ctx, _i: f"/api/machines/{ctx.machine_id}/runtime-upgrade/ru-conf-missing",
    ),
    "DELETE /api/machines/{member_id}": Route(
        requires="admin_agent",
        path=lambda ctx, i: (
            f"/api/machines/"
            f"{ctx.fresh_machine() if i in _ADMIN_FACES else ctx.machine_id}"
        ),
    ),
    # ── document history (T-7d33) ───────────────────────────────────────────
    # READING a document's retained versions is open to every authenticated
    # caller (machine floor), the same floor as reading the document itself.
    "GET /api/document-history/{kind}/{key}": Route(
        requires="machine",
        path=lambda ctx, i: "/api/document-history/global_context/global",
    ),
    # The DEFAULT CONTENT (預設內容) of the same document — the same read floor,
    # because comparing against it is reading. It aims at global_context, whose
    # default always exists (the empty document), so every at-or-above-floor
    # identity lands on a 200 and the row measures the FLOOR rather than one
    # document's seed. The "no seed → 404" half is pinned in the Go tests
    # (TestGetDocumentSeed*) and in test_rest_happy.
    "GET /api/document-history/{kind}/{key}/seed": Route(
        requires="machine",
        path=lambda ctx, i: "/api/document-history/global_context/global/seed",
    ),
    # The BODY of one named revision (T-1170) — the same read floor as the
    # listing that names it. It aims at a version id that does not exist, so
    # every at-or-above-floor identity lands on the same semantic 404 and the
    # row measures the FLOOR rather than one document's contents; that the
    # gate and its 400 refusals are the LISTING's is pinned in the Go tests
    # (TestGetDocumentVersionSharesTheListingsGateAndRefusals).
    "GET /api/document-history/{kind}/{key}/{id}": Route(
        requires="machine",
        path=lambda ctx, i: "/api/document-history/global_context/global/999999",
        overrides={
            "warden": 404, "agent_self": 404, "agent_other": 404,
            "admin_agent": 404, "owner": 404,
        },
    ),
    # RESTORING is a write. The route floor is the agent floor, but each KIND
    # then keeps its own document's write floor in the handler — this row aims
    # at a task manual (no extra floor) with a revision id that does not exist,
    # so every at-or-above-floor identity lands on the same semantic 404 and the
    # row measures the FLOOR, not one document's governance rule. The
    # per-document floors are pinned in the Go tests
    # (TestRestoreDocumentHistoryKeepsEachDocumentsWriteFloor).
    "POST /api/document-history/{kind}/{key}/{id}/restore": Route(
        requires="agent",
        path=lambda ctx, i: "/api/document-history/task_manual_sop/tm-conf-missing/1/restore",
        overrides={"agent_self": 404, "agent_other": 404, "admin_agent": 404, "owner": 404},
    ),
    # ── global context / roles / bootstrap ───────────────────────────────────
    "GET /api/global-context": Route(requires="machine"),
    "POST /api/global-context": Route(
        requires="admin_agent",
        body={"text": "conformance user-custom block"},
    ),
    "POST /api/global-context/reset": Route(requires="admin_agent"),
    # ── the two editable boot-context blocks (T-791e) ────────────────────────
    # Read at the machine floor, write at admin_agent — the shape the
    # 使用者自訂 block above already has. The replace bodies are deliberately
    # NON-EMPTY: an empty one would be refused by the wipe guard, and a 400 in
    # this table would say nothing about the floor.
    #
    # 🔴 THE RESET ROWS RUN LAST-WRITE-WINS AGAINST THE REPLACE ROWS ABOVE and
    # that is fine in either order: reset is idempotent, replace is a whole
    # document, and neither depends on what the other left behind.
    "GET /api/system-interaction": Route(requires="machine"),
    "POST /api/system-interaction": Route(
        requires="admin_agent",
        body=_boot_doc_body("conformance system-interaction block"),
    ),
    "POST /api/system-interaction/reset": Route(requires="admin_agent"),
    "GET /api/boot-sequence/{runtime_key}": Route(
        requires="machine",
        path="/api/boot-sequence/claude",
    ),
    "POST /api/boot-sequence/{runtime_key}": Route(
        requires="admin_agent",
        path="/api/boot-sequence/codex",
        body=_boot_doc_body("conformance boot sequence"),
    ),
    "POST /api/boot-sequence/{runtime_key}/reset": Route(
        requires="admin_agent",
        path="/api/boot-sequence/codex/reset",
    ),
    # 〈停止〉 (T-c9c0) — same floors as the 系統互動 block: read at machine,
    # write at admin_agent.
    "GET /api/offboard": Route(requires="machine"),
    "POST /api/offboard": Route(
        requires="admin_agent",
        body=_boot_doc_body("conformance offboard block"),
    ),
    "POST /api/offboard/reset": Route(requires="admin_agent"),
    # ── the GENERIC face of every one of those documents (T-3201) ───────────
    # Six more of these shipped with the task-event procedures and they are
    # reached by ONE route family instead of eighteen named ones. The floors are
    # the named routes' floors verbatim, which is the whole reason the generic
    # shape was allowed: read at machine, write at admin_agent, no per-document
    # exception anywhere in the registry.
    #
    # THE PATHS AIM AT AN EDITABLE DOCUMENT ON PURPOSE. A read-only document
    # refuses every caller with 405 — a floor table cannot express "nobody", and
    # pointing a positive face at one would assert a semantic refusal in a row
    # that exists to measure authz. The 405 is pinned where it belongs, in the
    # Go tests for the write faces.
    #
    # ⚠️ T-6f44 (owner's decision 2): this used to open "Two of the ten are
    # read-only". None are, today — so the choice of an editable path is no
    # longer a dodge, it is the only kind there is. Kept as written because the
    # rule survives the fact: the day a document ships read-only again, this
    # table must still not point at it.
    "GET /api/boot-docs/{kind}/{key}": Route(
        requires="machine",
        path="/api/boot-docs/accelerated_stop/global",
    ),
    "POST /api/boot-docs/{kind}/{key}": Route(
        requires="admin_agent",
        path="/api/boot-docs/accelerated_stop/global",
        body=_boot_doc_body("conformance accelerated stop block"),
    ),
    "POST /api/boot-docs/{kind}/{key}/reset": Route(
        requires="admin_agent",
        path="/api/boot-docs/accelerated_stop/global/reset",
    ),
    "GET /api/roles": Route(requires="machine"),
    "GET /api/doc-sizes": Route(requires="machine"),
    "POST /api/roles": Route(
        requires="admin_agent",
        body={"name": "Conf Matrix Role"},
    ),
    "GET /api/roles/{role}": Route(requires="machine", path="/api/roles/assistant"),
    "POST /api/roles/{role}": Route(
        requires="admin_agent",
        path=lambda ctx, i: (
            f"/api/roles/{ctx.fresh_role() if i in _ADMIN_FACES else 'assistant'}"
        ),
        body={"name": "Conf Renamed Role"},
    ),
    "POST /api/roles/{role}/reset": Route(
        requires="admin_agent",
        path="/api/roles/assistant/reset",
    ),
    "DELETE /api/roles/{role}": Route(
        # positive faces: a FRESH custom role deletes clean; below-floor
        # identities hit the governance choke (403) before any target logic.
        requires="admin_agent",
        path=lambda ctx, i: (
            f"/api/roles/{ctx.fresh_role() if i in _ADMIN_FACES else 'assistant'}"
        ),
    ),
    # ── insight (T-3809) ─────────────────────────────────────────────────────
    # The role journal's second block — three rows, three floors, one handler
    # seam shape.
    #
    # 🔴 READ SITS ON THE MACHINE FLOOR, DELIBERATELY, and this row is what
    # states that as a testable fact rather than a claim. The owner ruled
    # (rc-dc171587220c, option 1) that this release closes NOTHING on the read
    # face: any authenticated identity may read ANY role's insight. Insight is
    # SEPARATE, not private. Someone reading only the ticket title will reach
    # for a narrower floor here; the
    # expected 2xx for every gated identity is what stops that from landing
    # quietly.
    "GET /api/insight/{role_key}": Route(
        requires="machine",
        path="/api/insight/assistant",
    ),
    "POST /api/insight/{role_key}": Route(
        # Per-role write authz ABOVE the declared floor (handler-level,
        # insightWriteAuthz — its own guard rather than one shared with another
        # document, because its 403 has to name `insight`: an agent told to
        # re-read the wrong document is worse off than one told nothing). Admin
        # capability writes ANY role, everyone else writes ONLY its own member's
        # role_key.
        #
        # Only ONE cell is hand-written, and only because the framework's
        # requires-rank cannot express a caller-vs-target rule. Everything else
        # in this row's 6 cells derives from requires="agent", so the row cannot
        # drift away from routes_manifest.json without
        # test_matrix_requires_match_manifest saying so.
        #
        # admin_agent deliberately aims at agent A's role — NOT its own — so
        # this cell fails if the admin ever loses the cross-role write. agent B
        # aims at assistant → 403 (cross-role poison denied); agent A writes its
        # own role → 2xx. The warden this suite builds carries role_key "", so
        # it is below the agent floor and derives to 403 without an override.
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, i: (
            f"/api/insight/{ctx.agent_a.role_key}"
            if i in ("agent_self", "admin_agent")
            else "/api/insight/assistant"
        ),
        body={"text": "conformance insight doc"},
    ),
    "POST /api/insight/{role_key}/patch": Route(
        # anchor-addressed patch: SAME per-role write seam as the whole-doc
        # replace above. Positive faces use an always-valid APPEND edit (empty
        # `old`) so cell order never matters — an anchored edit would make every
        # cell after the first depend on what the previous one left behind.
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, i: (
            f"/api/insight/{ctx.agent_a.role_key}/patch"
            if i in ("agent_self", "admin_agent")
            else "/api/insight/assistant/patch"
        ),
        body={"edits": [{"old": "", "new": "conformance insight patch probe"}]},
    ),
    "POST /api/insight/{role_key}/reset": Route(
        # T-6501. Back to the PER-ROLE factory seed. Same declared floor and the
        # same handler-level per-role guard as the two write rows above — and
        # the guard runs BEFORE the seed lookup, which is what makes every cell
        # below deterministic rather than dependent on which roles ship a file.
        #
        # 🔴 THE PATHS DIFFER BY IDENTITY FOR A REASON THAT IS NOT AUTHZ. Only
        # `assistant` ships an insight seed (the presence of
        # seeds/insight_<role_key>.md IS the roster), so it is the ONLY role on
        # which this route can answer 2xx at all. The conformance agents carry
        # the shared live custom scratch role, which is non-admin and has no
        # insight seed, which is why:
        #   * owner / admin_agent aim at `assistant` → 200. admin_agent is the
        #     interesting one: its role IS assistant, so this cell would still
        #     pass if the cross-role admin write were lost — the cross-role
        #     admin statement is carried by the two rows above, not here.
        #   * agent_self aims at its OWN role → the per-role guard PASSES and
        #     the route then refuses 409 (not applicable) for want of a seed.
        #     That is the whole point of spending a cell on it: a 403 here
        #     would mean the guard had started refusing an agent its own
        #     document.
        #   * agent_other aims at `assistant` → 403, the cross-role refusal.
        #   * warden is below the agent floor → derived 403, never written.
        # The 409 face is recorded in DEGRADED (it is a positive face that
        # cannot reach 200), not because anything about it is unasserted.
        requires="agent",
        overrides={"agent_self": 409, "agent_other": 403},
        path=lambda ctx, i: (
            f"/api/insight/{ctx.agent_a.role_key}/reset"
            if i == "agent_self"
            else "/api/insight/assistant/reset"
        ),
    ),
    "GET /api/resume-summary": Route(requires="machine"),
    "GET /api/resume-summary-size": Route(requires="machine"),
    "POST /api/bootstrap": Route(
        # positive faces: {} = role-only request (default role, no token minted) → 200.
        requires="admin_agent",
        body={},
    ),
    # ── tasks (M3) — requires="agent" rows: warden (rank 0) is
    # below the agent floor (rank 1) and derives to 403; the executor guard
    # (caller == executor unless admin capability) shows as agent_other=403.
    "GET /api/tasks": Route(requires="machine"),
    "POST /api/tasks": Route(
        # 正職授權矩陣 (T-23cf): create's caller gate. The body assigns the task to
        # agent A, so agent_self (A) creates its OWN ad-hoc task (2xx) while
        # agent_other (B, a 一般正職) pointing the executor at another member is a
        # flat 403 (rule 5 — self, or 發包, only). owner/admin_agent are exempt
        # (2xx); warden is below the agent floor (403). The framework's
        # requires-rank cannot model a caller-vs-executor rule — hence the override.
        requires="agent",
        overrides={"agent_other": 403},
        body=lambda ctx, _i: {"title": "conf matrix create",
                              "executor_member_id": ctx.agent_a.member_id},
    ),
    "GET /api/tasks/count": Route(requires="machine"),
    "GET /api/tasks/{task_id}": Route(
        requires="machine",
        path=lambda ctx, _i: f"/api/tasks/{_matrix_task(ctx)}",
    ),
    "POST /api/tasks/{task_id}/mark-terminated": Route(
        # T-6020 put the floor at admin_agent; T-b56e (owner 2026-08-20, card
        # rc-b896e3f641e7) opened it to the task's OWN executor, so the floor
        # is now `agent` and the executor guard carries the refusal: agent A
        # executes this task and passes, agent B is the guard's 403. The
        # outsource-worker subtraction has no face on this matrix (it needs a
        # worker row) and is pinned in api_tasks_terminate_tb56e_test.go.
        # T-182 renamed the route from /terminate; permissions are unchanged.
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, _i: f"/api/tasks/{_matrix_task(ctx)}/mark-terminated",
    ),
    "POST /api/tasks/{task_id}/mark-done": Route(
        # T-182. The floor is `agent` and the gate is the EXECUTOR alone — not
        # callerMayDriveTask, so admin capability does NOT widen it: the owner
        # and the admin assistant are a 403 here and use force_task_done, which
        # records that it was forced. The subject is a fresh task already in
        # ready_for_done, because that is this route's precondition.
        requires="agent",
        overrides={"agent_other": 403, "admin_agent": 403, "owner": 403},
        path=lambda ctx, _i: f"/api/tasks/{_matrix_ready_task(ctx)}/mark-done",
    ),
    "POST /api/tasks/{task_id}/force-done": Route(
        # T-182: owner and admin assistant only, and the whole rule IS the route
        # floor — every identity below admin_agent is the derived 403. `reason`
        # is required, so the body is not optional here.
        requires="admin_agent",
        path=lambda ctx, _i: f"/api/tasks/{_matrix_task(ctx)}/force-done",
        body={"reason": "conf matrix forced close"},
    ),
    "POST /api/tasks/{task_id}/priority": Route(
        # T-0786: the executor may retune their OWN task; a foreign agent is
        # the executor-guard 403. T-6020 opened `frozen` to the SAME set
        # (owner / admin_agent / the executor), symmetrically — a handler
        # detail pinned in test_tasks.py / api_tasks_test.go.
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, _i: f"/api/tasks/{_matrix_task(ctx)}/priority",
        body={"priority": "high"},
    ),
    "POST /api/tasks/{task_id}/due": Route(
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, _i: f"/api/tasks/{_matrix_task(ctx)}/due",
        body={"due_ts": 1790000000},
    ),
    "POST /api/tasks/{task_id}/message": Route(
        requires="admin_agent",
        path=lambda ctx, i: (
            f"/api/tasks/{_matrix_task(ctx) if i in _ADMIN_FACES else 't-conf-missing'}"
            "/message"
        ),
        body={"body": "conf matrix task message"},
    ),
    "POST /api/tasks/{task_id}/plan": Route(
        # executor guard: agent B pushing agent A's task is a flat 403;
        # admin capability (owner/admin_agent) passes (root AGENTS.md rule 4).
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, _i: f"/api/tasks/{_matrix_task(ctx)}/plan",
        body={"steps": [{"name": "conf", "dod": "asserted"}]},
    ),
    "POST /api/tasks/{task_id}": Route(
        # T-646a, the one door onto a task's own text. Same executor-or-admin
        # gate as every other task-driving write (agent B on agent A's task →
        # 403), so the authz face is the status route's. Pointed at a CLOSED
        # task on purpose, exactly as its two predecessors below: a terminal
        # task's text stays editable (T-e271 ruling 2), and a 200 here is the
        # only place the matrix can say so on the wire — aimed at an open task
        # the row would pass whether or not the terminal gate existed.
        #
        # The body names BOTH fields, which is the case neither predecessor row
        # could express and the reason this route exists.
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, _i: f"/api/tasks/{_matrix_closed_task(ctx)}",
        body={
            "title": "conf matrix corrected title",
            "description": "conf matrix corrected description",
        },
    ),
    "POST /api/tasks/{task_id}/description": Route(
        # T-e271. Same executor-or-admin gate as every other task-driving write
        # (agent B on agent A's task → 403), so the authz face is the status
        # route's. What is NOT the same is the subject: a CLOSED task, on
        # purpose. Owner ruling 2 says a terminal task's description stays
        # editable, and a 200 here is the only place the matrix can say so on
        # the wire — pointed at an open task the row would pass whether or not
        # the terminal gate existed, and would assert nothing about the ruling.
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, _i: f"/api/tasks/{_matrix_closed_task(ctx)}/description",
        body={"description": "conf matrix corrected description"},
    ),
    "POST /api/tasks/{task_id}/title": Route(
        # T-2ebe. Same executor-or-admin gate as its description twin (agent B on
        # agent A's task → 403), and pointed at the same CLOSED task for the same
        # reason: aimed at an open task this row would pass whether or not the
        # terminal gate existed, and would assert nothing about the ruling that
        # a closed ticket's text stays correctable.
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, _i: f"/api/tasks/{_matrix_closed_task(ctx)}/title",
        body={"title": "conf matrix corrected title"},
    ),
    "POST /api/tasks/{task_id}/mark-duplicated": Route(
        # T-02c9: executor-guarded like every agent report row (agent B on
        # agent A's task → 403); admin capability (owner/admin_agent) passes.
        # Subject AND original are both FRESH scratch tasks per invocation, so
        # the at-floor 200 faces never collide on an already-terminal subject.
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, _i: f"/api/tasks/{_matrix_task(ctx)}/mark-duplicated",
        body=lambda ctx, _i: {"duplicate_of": _matrix_task(ctx)},
    ),
    "POST /api/tasks/{task_id}/steps/{step_id}/status": Route(
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, _i: "/api/tasks/{}/steps/{}/status".format(
            *_matrix_task_step(ctx)),
        body={"status": "in_progress"},
    ),
    "POST /api/tasks/{task_id}/steps/{step_id}/note": Route(
        # T-cc3e. Same executor-or-admin gate as every other task-driving write,
        # so the matrix face is identical to the status route's: at-floor agent
        # passes on its OWN task, another agent's token is a 403. The note needs
        # no in_progress step — it is writable in any step status, which is the
        # ticket's whole point, so the default (pending) scratch step is fine.
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, _i: "/api/tasks/{}/steps/{}/note".format(
            *_matrix_task_step(ctx)),
        body={"note": "conf matrix note"},
    ),
    "POST /api/tasks/{task_id}/steps/{step_id}/note/patch": Route(
        # T-1667. The anchor-patch twin of the note write above, so the matrix
        # face is identical: at-floor agent passes on its OWN task, another
        # agent's token is a 403. An empty `old` appends, which needs no
        # pre-existing note — the scratch step's blank note is fine.
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, _i: "/api/tasks/{}/steps/{}/note/patch".format(
            *_matrix_task_step(ctx)),
        body={"edits": [{"old": "", "new": "conf matrix note patch"}]},
    ),
    "POST /api/tasks/{task_id}/steps": Route(
        # T-228 insert. Same executor-or-admin gate as every other task-driving
        # write, so the face is the status route's. No before_step_id, which
        # appends — the scratch task has no plan yet and an append is the one
        # shape that needs no second fixture.
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, _i: f"/api/tasks/{_matrix_task(ctx)}/steps",
        body={"name": "conf matrix inserted", "dod": "asserted"},
    ),
    "POST /api/tasks/{task_id}/steps/{step_id}/delete": Route(
        # T-228 delete. Same gate again. Each cell gets its own fresh task with
        # TWO pending steps and drops the first: one step would answer 400
        # (a planned task cannot have zero steps) rather than the authz face
        # this row is here to read.
        requires="agent",
        overrides={"agent_other": 403},
        path=_matrix_delete_path,
    ),
    "POST /api/tasks/{task_id}/steps/reorder": Route(
        # T-228 reorder. Same gate. The body has to name the very steps the path
        # just created, so the fixture hands them over through ctx.
        requires="agent",
        overrides={"agent_other": 403},
        path=_matrix_reorder_path,
        body=lambda ctx, i: {"step_ids": ctx._reorder_step_ids.pop(i)},
    ),
    "GET /api/tasks/{task_id}/steps/{step_id}": Route(
        # T-66. A READ, so it carries GET /api/tasks/{task_id}'s floor and NOT
        # the agent write gate the three POSTs on this same path segment carry:
        # there is no executor guard, so no `agent_other` override — a second
        # agent reading somebody else's step is a 200, exactly as it already is
        # through get_task. If that is ever wrong it is wrong for both reads.
        requires="machine",
        path=lambda ctx, _i: "/api/tasks/{}/steps/{}".format(
            *_matrix_task_step(ctx)),
    ),
    "POST /api/tasks/{task_id}/deps": Route(
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, _i: f"/api/tasks/{_matrix_task(ctx)}/deps",
        body={"blocked_by": []},
    ),
    "POST /api/tasks/{task_id}/reassign": Route(
        # ② the route floor is `agent`; the handler's executor guard keeps a plain
        # agent to its OWN task — the scratch task is executed by agent A, so
        # agent_self (A) reassigns it → 2xx, while agent_other (B, NOT the
        # executor) is 403 despite clearing the class floor (hence the explicit
        # override — the framework's requires-rank cannot model a task-level
        # executor guard). 正職授權矩陣 (T-23cf): owner/admin (the admin faces) may
        # hand a task to any active member — they aim at a FRESH scratch member;
        # a 一般正職 (agent_self, the executor) may only 發包 its own task, so its
        # positive face targets OUTSOURCE (a member target would be a rule-7 403).
        # warden is below-floor 403.
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, _i: f"/api/tasks/{_matrix_task(ctx)}/reassign",
        body=lambda ctx, identity: (
            {"target": {"kind": "staff", "member_id": ctx.fresh_member()}}
            if identity in _ADMIN_FACES
            else {"target": {"kind": "outsource", "model": "sonnet",
                             "effort": "low"}}
        ),
    ),
    "POST /api/tasks/{task_id}/claim": Route(
        # T-9ca5 claim (takeover): the NEW executor takes over a reassigned task,
        # clearing the reassigning lock. Executor-guarded like reassign — the
        # task is reassigned TO agent A, so agent_self (A) claims it (2xx, lock
        # cleared) while agent_other (B, NOT the executor) is 403 despite
        # clearing the class floor. owner/admin drive any task; warden below-floor.
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, _i: f"/api/tasks/{_matrix_reassigning_task(ctx)}/claim",
    ),
    "POST /api/tasks/{task_id}/artifact": Route(
        # T-3dc5: the executing agent pins a deliverable — executor-guarded like
        # every agent write row (agent B on agent A's task → 403); admin
        # capability (owner/admin_agent) passes. A link artifact needs no upload,
        # so every at-floor face registers a valid one on a FRESH scratch task.
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, _i: f"/api/tasks/{_matrix_task(ctx)}/artifact",
        body={"kind": "link", "url": "https://example.com/pr/1", "name": "conf PR"},
    ),
    "POST /api/tasks/{task_id}/artifacts/upload": Route(
        # T-92: the one-call door — raw bytes in, a pinned deliverable out. It
        # is the SAME WRITE as add with a different transport, so it carries
        # add's model exactly: requires=agent plus the handler's executor guard
        # (agent B on agent A's task → 403), admin capability (owner/admin_agent)
        # passes on any task, warden is the derived below-floor 403.
        #
        # The body is RAW OCTET-STREAM, not JSON — bytes here reach the client
        # as `content=`, the way the avatar PUT row's do. `?name=` is REQUIRED
        # by the route, so every cell sends one: without it the at-floor faces
        # would 400 on the body shape (which the handler checks BEFORE the
        # executor guard) and the 403 cells would still be 403, quietly turning
        # the positive faces into a body-validation test.
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, _i: (
            f"/api/tasks/{_matrix_task(ctx)}/artifacts/upload"
            "?name=conf%20matrix%20upload&filename=conf-upload.md"
            "&mime=application/octet-stream"
        ),
        body=b"# conf matrix upload\n",
    ),
    "POST /api/tasks/{task_id}/artifact/{artifact_id}/replace/upload": Route(
        # T-92: the raw-body twin of replace, and therefore the same permission
        # model as the three JSON verbs on this set — executor-guarded, admin
        # excepted. The target is a FILE artifact (see the fixture): a link one
        # is refused by kind before the authz statement could be read off the
        # status. `?name=` is optional here (omitted = carried forward), so the
        # query only describes the new blob.
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, _i: (
            "/api/tasks/{}/artifact/{}/replace/upload"
            "?filename=conf-report-v2.md&mime=application/octet-stream".format(
                *_matrix_task_file_artifact(ctx))
        ),
        body=b"# conf matrix report v2\n",
    ),
    "DELETE /api/tasks/{task_id}/artifact/{artifact_id}": Route(
        # T-3dc5 owner ruling 2026-07-18: un-pin has the SAME model as add — the
        # executing agent removes its own task's deliverables (agent B on agent
        # A's task → 403); admin capability (owner/admin_agent) removes on any
        # task. The scratch task is executed by agent A, so agent_self passes.
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, _i: "/api/tasks/{}/artifact/{}".format(
            *_matrix_task_artifact(ctx)),
    ),
    "GET /api/tasks/{task_id}/artifacts": Route(
        # T-66. A READ, so it carries GET /api/tasks/{task_id}'s floor and NOT
        # the agent write gate the two artifact WRITES on the neighbouring path
        # carry: there is no executor guard, so no `agent_other` override — a
        # second agent reading somebody else's artifacts is a 200, exactly as it
        # already was through get_task before this ticket moved the full rows
        # here. No field this serves was behind a stricter door before, so a
        # tighter floor here would close nothing.
        requires="machine",
        path=lambda ctx, _i: f"/api/tasks/{_matrix_task(ctx)}/artifacts",
    ),
    "POST /api/tasks/{task_id}/artifact/{artifact_id}/replace": Route(
        # T-60: the third verb on the same set carries the same model as add and
        # remove — the executing agent replaces its own task's deliverables
        # (agent B on agent A's task → 403); admin capability drives any task.
        # A link replacement needs no upload, so every at-floor face lands on a
        # FRESH scratch artifact.
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, _i: "/api/tasks/{}/artifact/{}/replace".format(
            *_matrix_task_artifact(ctx)),
        body={"url": "https://example.com/pr/2", "name": "conf PR v2"},
    ),
    "GET /api/tasks/{task_id}/artifact/{artifact_id}/history": Route(
        # T-60: the version list is cockpit-only (off MCP) and, unlike the three
        # write verbs on the same set, carries NO executor guard — agent B reads
        # agent A's version list (200). Owner ruling: the artifact-set read
        # (GET /api/tasks/{task_id}/artifacts) makes no caller distinction at
        # all and hands over every artifact row — since T-92 it is the only door
        # that does, GET /api/tasks/{task_id} answering a bare artifact_count —
        # so gating the history would leave one door refusing what the other
        # hands over. The route floor (agent) is unchanged, so the
        # below-floor cells are still the derived 403.
        requires="agent",
        path=lambda ctx, _i: "/api/tasks/{}/artifact/{}/history".format(
            *_matrix_task_artifact(ctx)),
    ),
    # ── outsource panel (M3) ────────────────────────────────────────────────
    "GET /api/outsource-workers/{id}/boot-context": Route(
        # T-ba6b initial-prompt preview — floor admin_agent since T-6020.
        # Below-floor faces are a flat 403 (the gate's teeth); the positive
        # faces get an honest 404 against the unknown ow-nope row (no
        # black-box worker exists — same as the worker ops).
        requires="admin_agent",
        path=lambda _ctx, _i: "/api/outsource-workers/ow-nope/boot-context",
        overrides={"owner": 404, "admin_agent": 404},
    ),
    # ── task manuals (M3) ───────────────────────────────────────────────────
    "GET /api/task-manual-suggested-replies": Route(requires="owner"),
    "PUT /api/task-manual-suggested-replies/{type_key}": Route(
        requires="owner", path="/api/task-manual-suggested-replies/builtin-role-design",
        body={"replies": []}),
    "GET /api/task-manuals": Route(requires="machine"),
    "POST /api/task-manuals": Route(
        # agent floor (owner ruling 2026-07-13): any agent may author a new
        # task type; the assignee governance 403 is pinned in test_tasks.py.
        requires="agent",
        body=lambda _ctx, _i: {"type_key": f"conf-type-{uuid.uuid4().hex[:8]}"},
    ),
    "GET /api/task-manuals/{type_key}": Route(
        requires="machine",
        path=lambda ctx, _i: f"/api/task-manuals/{_matrix_manual(ctx)}",
    ),
    "POST /api/task-manuals/{type_key}": Route(
        # agent floor (owner ruling 2026-07-13): the CONTENT fields are
        # agent-editable; the assignee governance 403 is pinned in
        # test_tasks.py (this body is content-only on purpose).
        requires="agent",
        path=lambda ctx, i: (
            f"/api/task-manuals/{_matrix_manual(ctx)}"
            if i in ("owner", "admin_agent", "agent_self", "agent_other")
            else "/api/task-manuals/conf-missing-type"
        ),
        body={"purpose": "conf matrix manual edit"},
    ),
    "DELETE /api/task-manuals/{type_key}": Route(
        requires="admin_agent",
        path=lambda ctx, i: (
            f"/api/task-manuals/"
            f"{_matrix_manual(ctx) if i in _ADMIN_FACES else 'conf-missing-type'}"
        ),
    ),
    "POST /api/task-manuals/{type_key}/reset": Route(
        # A built-in manual is the only thing a reset applies to, and it exists
        # on every station, so every at-floor face resets it 200 (idempotent).
        requires="admin_agent",
        path="/api/task-manuals/builtin-role-design/reset",
    ),
    "POST /api/task-manuals/{type_key}/sop/patch": Route(
        # the agent patch face for sop_md — same agent floor as the whole-doc
        # update_task_manual content fields (per-type, not per-executor).
        requires="agent",
        path=lambda ctx, _i: f"/api/task-manuals/{_matrix_manual(ctx)}/sop/patch",
        body={"edits": [{"old": "", "new": "conf matrix sop patch"}]},
    ),
    # ── product guide (docs/guide embed) ────────────────────────────────────
    "GET /api/docs": Route(requires="machine"),
    "GET /api/docs/{slug}": Route(
        # docs/guide/why.md is always embedded (docsdist staged), so every
        # at-floor face reads it 200. (T-68f1: slug "readme" is gone.)
        requires="machine",
        path="/api/docs/why",
    ),
    "GET /api/docs/assets/{name}": Route(
        # DEGRADED: probed with a missing asset name → 404 across authenticated
        # identities; the machine-floor authz face passes, the asset lookup 404s.
        requires="machine",
        path="/api/docs/assets/conf-missing.png",
        overrides={i: 404 for i in _IDENTITY_RANK},
    ),
    # ── 傳承 lore (T-33) ─────────────────────────────────────────────────────
    # Four rows, all declared requires="agent". Two of them carry a
    # handler-level rule the requires-rank framework cannot express, and each
    # spends exactly ONE hand-written cell on it; the read and the write carry
    # none, so everything in them derives from the floor.
    #
    # 🔴 THE WARDEN IS BELOW THE FLOOR ON ALL FOUR, so none of its cells reach
    # a handler. That matters here because the warden is the only identity in
    # this suite whose roster row carries role_key "" — which is exactly the
    # shape the write face's outsource arm exists for. Its 403 is the gate's,
    # derived from rank 0 < 1, and says nothing about that arm; see DEGRADED.
    "GET /api/lore": Route(
        # A plain agent-floor list. HandleListLoreEntriesApiLoreGet
        # (api_lore.go) makes NO per-caller distinction at all — it reads the
        # query filter, validates it, and pages the table — so every at-floor
        # identity gets the same 200 and this row overrides nothing.
        #
        # No query string on purpose, so no cell can 400 for a reason that is
        # not identity: the filter stays empty (both closed-set checks are
        # skipped), limit/offset fall back to the in-range defaults 30/0, and
        # the budget block is skipped because it runs only when the filter names
        # exactly one scope. The list's own semantics (the filter, the
        # paging, first_dropped_id coming from lore_select.go) belong to
        # test_rest_happy.py and the server unit tests, not to this file.
        requires="agent",
    ),
    "POST /api/lore": Route(
        # 🔴 THE OWNER FACE IS A 400, AND IT IS THE ROUTE'S SEMANTICS RATHER
        # THAN A WEAK PROBE. Naming no typed task, the write files the entry
        # under the WRITER'S OWN boot document, and api_lore.go resolves that
        # scope from the caller's OWN roster row (callerRosterRow, off the
        # verified token sub). The owner's sub is the wireOwnerID literal
        # "owner", which is not a minted "m-…" member id, so GetMember answers
        # nil and the handler takes `case m == nil:` — a 400 that refuses
        # rather than inventing a scope nobody reads. Server-side twin:
        # TestWriteLoreWithNoRosterRowIs400 (api_lore_t33_test.go).
        #
        # Every OTHER at-floor identity has a roster row WITH a role_key
        # (admin_agent: "assistant"; agent A and agent B: the shared live
        # custom scratch role), so
        # all three take `case m.RoleKey != "":`, file under scope role, and
        # answer 200. There is no per-caller authz above the declared floor on
        # this door — the 400 is a scope-resolution outcome, not a refusal
        # about who may write — so `owner` is the only override.
        #
        # title and body are both non-empty (the handler's first 400), far
        # under the character caps (its second and third), and lore_type is a
        # valid value (its fourth), so no at-floor cell can 400 for a content
        # reason and be mistaken for the scope one.
        requires="agent",
        overrides={"owner": 400},
        body={"title": "conf matrix lore", "body": "conf matrix lore body", "lore_type": "other"},
    ),
    "POST /api/lore/{entry_id}/state": Route(
        # Author-gated ABOVE the declared floor, inside the handler:
        # callerMayGovernLore (api_lore.go) passes admin capability
        # unconditionally and otherwise requires currentActor == the entry's
        # PINNED author_id. The fixture entry is written by agent A, so
        # agent_self is the author (200) and agent_other is the cross-author
        # refusal (403, loreGovernanceRefusalOwn) — the one cell the
        # requires-rank framework cannot express. owner and admin_agent clear
        # principalAdminAgent and skip the whole block.
        #
        # 🔴 THE BODY SAYS `active`, ON AN ALREADY-ACTIVE ENTRY, ON PURPOSE.
        # This one door carries a SECOND and HIGHER floor — 置頂 and its undo
        # are admin-only — and api_lore.go applies it in BOTH directions
        # (`state == LoreStatePinned || current.State == LoreStatePinned`),
        # BEFORE the author check. A body of `pinned`, or a fixture that was
        # already pinned, would therefore turn agent_self into a 403 earned by
        # the pinning rule, and this row would stop saying anything about the
        # author rule it exists to pin. The admin-only pin floor is pinned in
        # the server unit tests (api_lore_t33_test.go) — a route whose two
        # floors cannot both be stated by one row.
        #
        # `active` is a valid state (ValidLoreState), so no cell 400s on the
        # body, and re-writing the state an entry already has is a real write
        # (SetLoreEntryState always moves updated_ts) rather than a no-op 404.
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, _i: f"/api/lore/{_matrix_lore_entry(ctx)}/state",
        body={"state": "active"},
    ),
    "POST /api/lore/{entry_id}/bump": Route(
        # 提到最新 — the SAME predicate as the state door above
        # (callerMayGovernLore), and with NO pinning clause of its own, so the
        # row is the state row minus that complication: admin capability
        # unrestricted, everyone else author-only. Same agent-A fixture, so the
        # same single hand-written cell — agent B bumping agent A's entry is
        # the 403. No body: the route takes none.
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, _i: f"/api/lore/{_matrix_lore_entry(ctx)}/bump",
    ),
    "GET /api/lore/budgets": Route(
        # Same audience as GET /api/lore and, like it, no per-caller
        # distinction: every at-floor identity reads every target's budget.
        requires="agent",
    ),
    "POST /api/lore/cleanup/ask-assistant": Route(
        # Without a live entry the owner would be answered 409.
        requires="owner",
        path=lambda ctx, _i: _matrix_lore_entry(ctx) and "/api/lore/cleanup/ask-assistant",
    ),
    "PATCH /api/lore/{entry_id}": Route(
        # The state door's reach (loreAuthorReachRefusal): admin capability
        # anywhere, otherwise the author only, so agent B editing agent A's
        # fixture is the one hand-written cell. The fixture is active, so the
        # pinned-is-admin-only floor is not reached here; it is pinned in the
        # server unit tests (TestEditLoreEntry).
        requires="agent",
        overrides={"agent_other": 403},
        path=lambda ctx, _i: f"/api/lore/{_matrix_lore_entry(ctx)}",
        body={"title": "conf matrix lore edited"},
    ),
    "POST /api/lore/{entry_id}/scope": Route(
        # T-236. Every transition is admin-only and the whole floor is on the
        # route, so the entry's own author (agent_self — the fixture is agent
        # A's) is a derived 403 like everyone else below admin_agent.
        requires="admin_agent",
        path=lambda ctx, _i: f"/api/lore/{_matrix_lore_entry(ctx)}/scope",
        body={"scope_kind": "everyone"},
    ),
    # ── 收藏 shared docs ────────────────────────────────────────────────────
    # Reads sit on the machine floor and writes on the agent floor with no
    # per-caller guard: a shared document belongs to no one member, so agent B
    # changes a document the owner made exactly as agent A does. Only the
    # permanent delete is owner-only.
    "GET /api/shared-docs": Route(requires="machine"),
    "POST /api/shared-docs": Route(
        requires="agent",
        body={"kind": "link", "name": "conf matrix doc", "url": "https://example.com/doc"},
    ),
    "GET /api/shared-docs/{doc_id}": Route(
        requires="machine",
        path=lambda ctx, _i: f"/api/shared-docs/{_matrix_shared_doc(ctx)}",
    ),
    "POST /api/shared-docs/{doc_id}/replace": Route(
        requires="agent",
        path=lambda ctx, _i: f"/api/shared-docs/{_matrix_shared_doc(ctx)}/replace",
        body={"url": "https://example.com/doc/next"},
    ),
    "GET /api/shared-docs/{doc_id}/versions": Route(
        requires="machine",
        path=lambda ctx, _i: f"/api/shared-docs/{_matrix_shared_doc(ctx, versions=1)}/versions",
    ),
    "POST /api/shared-docs/{doc_id}/versions/{version_id}/restore": Route(
        requires="agent",
        path=lambda ctx, _i: "/api/shared-docs/{}/versions/{}/restore".format(
            *_matrix_shared_doc_version(ctx)),
    ),
    "DELETE /api/shared-docs/{doc_id}": Route(
        requires="owner",
        path=lambda ctx, _i: f"/api/shared-docs/{_matrix_shared_doc(ctx)}",
    ),
    # ── secrets ─────────────────────────────────────────────────────────────
    "GET /api/secrets": Route(requires="owner"),
    "POST /api/secrets": Route(
        requires="owner",
        body={"name": "conf-secret", "value": "fake-value-conf"},
    ),
    "PATCH /api/secrets/{secret_id}": Route(
        requires="owner",
        path="/api/secrets/sec-conf-nope",
        body={"note": "conformance"},
        overrides={"owner": 404},
    ),
    "DELETE /api/secrets/{secret_id}": Route(
        requires="owner",
        path="/api/secrets/sec-conf-nope",
        overrides={"owner": 404},
    ),
    # AI members only: the owner clears the agent floor and is refused by the
    # handler, so its 403 is a route-semantic cell, not a derived one.
    "GET /api/self/secrets": Route(requires="agent", overrides={"owner": 403}),
    "POST /api/self/secrets/reveal": Route(
        requires="agent",
        body={"ids": ["sec-0000000000ff"]},
        overrides={"owner": 403, "admin_agent": 404,
                   "agent_self": 404, "agent_other": 404},
    ),
    # ── AI tools connected at /mcp ───────────────────────────────────────────
    "POST /api/mcp-consents": Route(
        requires="owner", body={"query": ""}, overrides={"owner": 400}
    ),
    "GET /api/mcp-connections": Route(requires="admin_agent"),
    "PATCH /api/mcp-connections/{connection_id}": Route(
        requires="owner",
        path="/api/mcp-connections/mc-conf-missing",
        body={"can_write": False},
        overrides={"owner": 404},
    ),
    "DELETE /api/mcp-connections/{connection_id}": Route(
        requires="admin_agent",
        path="/api/mcp-connections/mc-conf-missing",
        overrides={"owner": 404, "admin_agent": 404},
    ),
}

# Manifest rows deliberately NOT in the matrix (must carry a reason — the
# coverage test enforces the union). Batch 1 skips nothing outright.
SKIPPED: dict[str, str] = {}

# Honest degradations: covered in the matrix, but with a weaker probe than the
# route's full semantics. Reported here so nothing is silently soft.
DEGRADED: dict[str, str] = {
    "POST /api/mcp-consents": (
        "owner face sends an empty query (400); allowing a registered tool is "
        "driven in test_mcp_endpoint.py."
    ),
    "PATCH /api/mcp-connections/{connection_id}": (
        "owner face probed with an unknown connection (404); the edit is driven "
        "in test_mcp_endpoint.py."
    ),
    "DELETE /api/mcp-connections/{connection_id}": (
        "owner/admin faces probed with an unknown connection (404); the "
        "disconnect is driven in test_mcp_endpoint.py."
    ),
    "PATCH /api/secrets/{secret_id}": (
        "owner face probed with an unknown secret id (404); the edit, the "
        "kept-value rule and the re-seal are pinned in the server unit tests "
        "(api_secrets_test.go)."
    ),
    "DELETE /api/secrets/{secret_id}": (
        "owner face probed with an unknown secret id (404); the delete round-trip "
        "is pinned in test_rest_happy.py and "
        "the server unit tests (api_secrets_test.go)."
    ),
    "POST /api/reply-cards/{card_id}/secret": (
        "owner face probed with an unknown card (404); the provide, its refusals "
        "and what it never echoes are pinned in test_reply_cards.py and the "
        "server unit tests (api_replycards_secret_test.go)."
    ),
    "POST /api/reply-cards/{card_id}/external-answer/secret/reveal": (
        "owner face probed with an unknown card (404); the value it shows, and "
        "when it is refused, are pinned in test_reply_cards.py and the server "
        "unit tests (api_replycards_external_test.go)."
    ),
    "POST /api/self/secrets/reveal": (
        "every AI face asks for an unknown id (404, all or nothing); revealing a "
        "real value from this shared fixture is pinned in test_rest_happy.py and "
        "the server unit tests (api_secrets_test.go)."
    ),
    "POST /api/insight/{role_key}/reset": (
        "the agent_self face is pinned at 409, not 200: it aims at the agent's "
        "OWN role (so the per-role write guard is genuinely exercised and PASSES) "
        "and that role ships no seeds/insight_<role_key>.md, which is the "
        "route's documented 409 (not applicable). Only `assistant` ships an insight seed, and a "
        "plain conformance agent cannot be given that role without making it an "
        "admin. The owner/admin_agent faces are full 200s; the reset's own "
        "semantics (seed restored, is_default flipped, the discarded overlay "
        "retained as a revision) are pinned in test_rest_happy.py and in the "
        "server unit tests (api_insight_reset_t6501_test.go)."
    ),
    "POST /api/machines/{machine_id}/bootstrap-here": (
        "owner face uses an UNKNOWN machine id (expects 404): a real target would "
        "run `ocwarden install` on the host under test — a host side effect the "
        "black-box harness must not trigger. The authz faces are fully asserted."
    ),
    "POST /api/machines/{machine_id}/teardown-here": (
        "owner face uses an UNKNOWN machine id (expects 404): a real target would "
        "run `ocwarden teardown` on the host. Authz faces fully asserted."
    ),
    "GET /api/events": (
        "status-code-only SSE probe (connection opened, first bytes not awaited); "
        "stream content/semantics are out of scope for the auth matrix."
    ),
    "GET /api/chat/attachment/{attachment_id}": (
        "probed with a missing attachment id (404 across authenticated "
        "identities); batch 1 posts no attachment fixture."
    ),
    "GET /api/chat/attachments/{attachment_id}/share-link": (
        "probed with a missing attachment id (404 for the owner face only; "
        "below-floor identities are a derived 403); the sig semantics are "
        "pinned in test_rest_happy.py."
    ),
    "PATCH /api/members/{member_id}/webhooks/{endpoint_id}": (
        "probed with a missing endpoint id (404 for the admin/owner faces only): "
        "the admin_agent authz face passes, the webhook lookup 404s. Below-floor "
        "identities are still a derived 403 (T-5336). The full status/purpose "
        "edit is pinned in test_rest_happy.py."
    ),
    "DELETE /api/members/{member_id}/webhooks/{endpoint_id}": (
        "probed with a missing endpoint id (404 for the admin/owner faces only; "
        "below-floor identities stay a derived 403 since T-5336); the full "
        "revoke round-trip is pinned in test_rest_happy.py."
    ),
    "PATCH /api/members/{member_id}/scheduled-messages/{schedule_id}": (
        "probed with a missing schedule id (404 for the admin/owner faces only): "
        "the admin_agent authz face passes, the schedule lookup 404s. Below-floor "
        "identities are still a derived 403. The full edit — including the "
        "re-aimed delivery cursor — is pinned in test_rest_happy.py and in the "
        "server unit tests (scheduled_message_test.go)."
    ),
    "DELETE /api/members/{member_id}/scheduled-messages/{schedule_id}": (
        "probed with a missing schedule id (404 for the admin/owner faces only; "
        "below-floor identities stay a derived 403); the full delete round-trip "
        "is pinned in test_rest_happy.py."
    ),
    "POST /api/members/{member_id}/refocus": (
        "owner face pinned at 409 (target offline; refocus is online-only) — the "
        "online-positive path needs a live SSE member, out of scope for batch 1."
    ),
    "POST /api/self/refocus": (
        "every roster-backed face pinned at 409 (caller offline; restart_self is "
        "online-only) — the online-positive 200 stamp AND the 429 minimum-liveness "
        "refusal both need a live SSE session with a stamped boot_ts, out of scope "
        "for the black-box harness; pinned in the server unit tests."
    ),
    "POST /api/machines/{member_id}/uninstall": (
        "owner face runs against an OFFLINE warden (200, no command dispatched); "
        "the live-dispatch path needs a connected warden, out of scope."
    ),
    "POST /api/auth/change-password": (
        "owner face pinned at 401 (wrong current password): a real change would "
        "rotate the shared owner credential and revoke the session token fixture. "
        "The full change/revocation semantics are pinned in the server unit tests."
    ),
    "POST /api/auth/mfa/activate": (
        "owner face pinned at 401 (the real password with a wrong code, against a "
        "freshly enrolled pending secret): proving a REAL code would ARM the second factor on the "
        "shared install, after which every later login fixture would need a TOTP "
        "code. The enrol/activate/disable ceremony, the replay floor and the "
        "both-factors disable rule are pinned in the server unit tests "
        "(api_auth_mfa_test.go)."
    ),
    "POST /api/auth/mfa/disable": (
        "owner face pinned at 409 (nothing armed): the positive face needs an "
        "armed factor plus a live code, which is the same shared-credential "
        "poisoning. Pinned in the server unit tests instead."
    ),
    "POST /api/auth/passkeys/register/begin": (
        "owner face pinned at 400: the harness host is 127.0.0.1, which cannot "
        "carry a passkey. The localhost face is pinned in test_rest_happy.py, "
        "the password re-check and the ceremony in the server unit tests "
        "(api_auth_passkey_test.go)."
    ),
    "POST /api/auth/passkeys/register/finish": (
        "owner face probed with an unknown ceremony (400): a real finish needs "
        "a WebAuthn authenticator. The ceremony is pinned in the server unit "
        "tests (api_auth_passkey_test.go)."
    ),
    "POST /api/channel/enforce": (
        "owner face is a direct (non-channel) request, refused 409 by design: a "
        "real switch-on revokes every credential this harness holds. The switch, "
        "the key rotation and the direct-request refusal are pinned in the server "
        "unit tests (channel_enforce_test.go)."
    ),
    "DELETE /api/auth/passkeys/{passkey_id}": (
        "owner face probed with an unknown passkey id (404): registering one "
        "needs a WebAuthn authenticator. The delete and its effect on sign-in "
        "are pinned in the server unit tests (api_auth_passkey_test.go)."
    ),
    "POST /api/auth/signing-keys/{key_id}/remove": (
        "owner face uses an UNKNOWN key id (expects 404): a real target would be "
        "a key in the live ring, and removing one revokes every token signed by "
        "it — including the credentials this harness authenticates with, which "
        "would poison every row after it. The authz faces are fully asserted. "
        "The removal's own semantics (its tokens refused at the live gate, the "
        "signing key itself refused with 409) are pinned in the server unit "
        "tests (keyring_rotation_t62_test.go, api_signing_keys_t62_test.go)."
    ),
    "POST /api/lore": (
        "the owner face is pinned at 400, not 200. That is the route's own "
        "semantics (the owner has no roster row, so there is no boot document "
        "of his own to file under), not a weakened probe. "
        "🔴 THE TWO-ARM CAVEAT THAT USED TO BE HERE IS OBSOLETE: this note "
        "described a staff arm (role_key → scope_kind `role`) and an outsource "
        "arm (blank role_key → scope_kind `agent`) that this suite could not "
        "both reach. The owner collapsed the scopes on 2026-09-07 (card "
        "rc-a43100fd0486 [0]), so there is ONE arm — every writer files under "
        "its own member id — and the identities this suite does build exercise "
        "it. The refusal and the scope are pinned in the server unit tests "
        "(api_lore_t33_test.go)."
    ),
    "POST /api/lore/{entry_id}/state": (
        "the body moves the entry to `active`, so only the AUTHOR floor is "
        "exercised. The door's second and higher floor — 置頂/取消置頂 is "
        "admin-only, in both directions — cannot be probed from the same row "
        "without swallowing the author cells it is here for (it is checked "
        "first). It is pinned in the server unit tests "
        "(api_lore_t33_test.go)."
    ),
    "GET /api/docs/assets/{name}": (
        "probed with a missing asset name (404 across authenticated identities); "
        "the machine-floor authz face passes, the asset lookup 404s. The "
        "serve/content-type round-trip is pinned in the server unit tests "
        "(api_docs_test.go)."
    ),
}


# ── plumbing ─────────────────────────────────────────────────────────────────


# T-3201 — a boot document keeps a read-only head above one marker line; a write
# has to return that head verbatim. These rows are about the AUTHZ FLOOR, so the
# body reads the current document and re-sends its head with a new body: a 400
# for malformed content would say nothing about who may write.
def _resolve(value, ctx: Ctx, identity: str):
    return value(ctx, identity) if callable(value) else value


def _headers(ctx: Ctx, identity: str) -> dict[str, str]:
    token = ctx.token(identity)
    return {"Authorization": f"Bearer {token}"} if token else {}


def _probe_sse(ctx: Ctx, path: str, identity: str) -> int:
    """Open the SSE stream, capture the status line, close immediately."""
    with ctx.client.stream(
        "GET", path, headers=_headers(ctx, identity), timeout=10.0
    ) as r:
        return r.status_code


def _gated_rows(manifest: list[dict[str, str]]) -> list[str]:
    return [
        f"{r['method']} {r['path']}" for r in manifest if r["auth"] != "public"
    ]


_MANIFEST: list[dict[str, str]] = json.loads(
    (pathlib.Path(__file__).parent / "routes_manifest.json").read_text()
)

_PARAMS = [
    pytest.param(key, identity, id=f"{key.replace(' ', ':')}[{identity}]")
    for key in _gated_rows(_MANIFEST)
    if key in MATRIX
    for identity in IDENTITIES
]


@pytest.mark.parametrize(("route_key", "identity"), _PARAMS)
def test_auth_matrix(ctx: Ctx, route_key: str, identity: str) -> None:
    method, template = route_key.split(" ", 1)
    route = MATRIX[route_key]
    path = _resolve(route.path, ctx, identity) or template
    assert "{" not in path, f"unresolved path template for {route_key}: {path}"

    expected = route.expect[identity]

    if route_key == "GET /api/events":
        status = _probe_sse(ctx, path, identity)
        response = None
    else:
        body = _resolve(route.body, ctx, identity)
        kwargs: dict[str, Any] = {"headers": _headers(ctx, identity)}
        if isinstance(body, (bytes, bytearray)):
            kwargs["content"] = bytes(body)
        elif body is not None:
            kwargs["json"] = body
        response = ctx.client.request(method, path, **kwargs)
        status = response.status_code

    assert status == expected, (
        f"{route_key} as {identity}: expected {expected}, got {status}"
    )
    if route.check is not None:
        assert response is not None, f"{route_key}: SSE rows cannot carry a response check"
        route.check(ctx, identity, response)


# ── coverage teeth: the matrix must track the manifest, and vice versa ──────


def test_manifest_fully_covered(routes_manifest: list[dict[str, str]]) -> None:
    gated = set(_gated_rows(routes_manifest))
    covered = set(MATRIX) | set(SKIPPED)
    missing = gated - covered
    stale = (set(MATRIX) | set(SKIPPED)) - gated
    assert not missing, f"gated routes with NO matrix row and NO skip reason: {sorted(missing)}"
    assert not stale, f"matrix/skip rows no longer in ROUTE_SPECS: {sorted(stale)}"
    for key, reason in SKIPPED.items():
        assert reason.strip(), f"SKIPPED[{key}] carries no reason (silent skip)"


def test_matrix_requires_match_manifest(
    routes_manifest: list[dict[str, str]],
) -> None:
    """Mechanical tie to the RBAC table: each matrix row's ``requires`` label —
    the value the whole expectation row is DERIVED from — must equal the
    ``requires`` the manifest declares. Both sides are committed text, so this
    catches a manifest edit the matrix did not follow; what catches a
    ``requires`` change in routes.go is the live cells below, which fire real
    requests."""
    declared = {
        f"{r['method']} {r['path']}": r["requires"] for r in routes_manifest
    }
    for key, route in MATRIX.items():
        assert route.requires == declared[key], (
            f"{key}: matrix derives from requires={route.requires!r} but the "
            f"manifest declares {declared[key]!r}"
        )
        assert route.expect["none"] == 401, f"{key}: gated must 401 without a token"


# ── RBAC semantic pins (beyond the per-cell status table) ────────────────────


def test_hire_escalation_denied(ctx: Ctx) -> None:
    """Regression pin for the hire privilege-escalation hole: kind / role_key
    are privilege-bearing (kind="warden" → machine principal; role_key=
    "assistant" → admin principal). A below-admin caller carrying either gets a
    flat 403; an admin/owner caller may set them (the fixtures already prove
    the owner-positive face — they hire exactly these rows)."""
    for body in (
        {"name": "conf-escalate-warden", "kind": "warden"},
        {"name": "conf-escalate-admin", "role_key": "assistant"},
    ):
        for identity in ("agent_self", "agent_other", "warden"):
            r = ctx.client.post(
                "/api/members", json=body, headers=_headers(ctx, identity)
            )
            assert r.status_code == 403, (
                f"privileged hire {body} as {identity}: "
                f"expected 403, got {r.status_code}"
            )
    # admin-positive face: an admin agent may hire with privilege-bearing fields.
    r = ctx.client.post(
        "/api/members",
        json={"name": "conf-admin-hires-role", "role_key": "assistant"},
        headers=_headers(ctx, "admin_agent"),
    )
    assert r.status_code == 200, f"admin privileged hire: {r.status_code} {r.text}"


def test_admin_choke_denies_before_resolve(ctx: Ctx) -> None:
    """Deny-first pin: the requires choke runs BEFORE target resolution — a
    plain agent aiming an admin route at a NONEXISTENT member gets 403, never
    404 (no existence oracle), with the unified denial message."""
    r = ctx.client.post(
        "/api/members/m-conf-missing/activate",
        json={},
        headers=_headers(ctx, "agent_self"),
    )
    assert r.status_code == 403, f"expected deny-first 403, got {r.status_code}"
    assert "principal not permitted" in r.text


# ── public surface (every auth="public" row) ─────────────────────────────────

PUBLIC_EXPECT: dict[str, tuple[str, int]] = {
    # route key → (concrete path, expected status with NO credentials)
    "GET /api/health": ("/api/health", 200),
    "GET /api/version": ("/api/version", 200),
    "GET /health": ("/health", 200),
    "GET /version": ("/version", 200),
    "GET /install.sh": ("/install.sh?token=conf-boot-token", 200),
    "GET /install-machine.sh": ("/install-machine.sh", 200),
    "GET /api/warden/binary": ("/api/warden/binary", 200),
    "GET /api/agent/binary": ("/api/agent/binary", 200),
    # the harness's server is built from source, so it carries no signed list;
    # the bytes it answers with one are pinned in the server unit tests.
    "GET /api/binaries/signature": ("/api/binaries/signature", 404),
    "GET /api/auth/status": ("/api/auth/status", 200),
    # login is public but validated: exercised in test_login_semantics below;
    # here the anonymous face posts a wrong password and must get 401, not 403.
    "POST /api/login": ("/api/login", 401),
    # activate is public but claim-token gated: the harness sets the password
    # before serve, so the anonymous face is the already-set 409 (the claim
    # token is never consulted — no guessing oracle). The 401 wrong-token and
    # positive faces live in the server unit tests (api_settings_test.go).
    "POST /api/auth/activate": ("/api/auth/activate", 409),
    # the login link is public but code-gated: the anonymous face posts a bogus
    # code and must get the flat 401 (never 403). The positive redeem needs a
    # link minted by the host-shell `ocserverd login-link`, which a black box
    # cannot run; it lives in the server unit tests (api_auth_test.go).
    "POST /api/auth/login-link": ("/api/auth/login-link", 401),
    # passkey sign-in: begin on the harness's 127.0.0.1 host is the 400 naming
    # localhost (the localhost 200 is in test_rest_happy.py); finish with a
    # bogus ceremony is the flat 401.
    "POST /api/auth/passkey-login/begin": ("/api/auth/passkey-login/begin", 400),
    "POST /api/auth/passkey-login/finish": ("/api/auth/passkey-login/finish", 401),
    # machine claim is public but code-gated: the anonymous face posts a bogus
    # code and must get the flat 401 (never 403). The positive redeem + the
    # single-use 409-free semantics live in test_rest_happy / test_lifecycle.
    "POST /api/machines/claim": ("/api/machines/claim", 401),
    # the public webhook inlet is token-only (?t=) and SILENT: every case —
    # unknown/absent token, disabled endpoint — answers the same 200 so it never
    # leaks endpoint existence. The anonymous face (no ?t=) is that silent 200.
    "POST /in": ("/in", 200),
    # an external card is reached by its link's token alone: a token nobody holds
    # is a 404, answered after three seconds. The positive faces live in
    # test_reply_cards.py and test_rest_happy.py.
    "GET /api/external-cards/{token}": ("/api/external-cards/conf-bogus-token", 404),
    "GET /api/external-cards/{token}/attachments/{attachment_id}": (
        "/api/external-cards/conf-bogus-token/attachments/att-000000000000", 404),
    "GET /api/external-cards/{token}/backgrounds/{index}": (
        "/api/external-cards/conf-bogus-token/backgrounds/0", 404),
    "POST /api/external-cards/{token}/answer": (
        "/api/external-cards/conf-bogus-token/answer", 404),
    "POST /api/external-cards/{token}/secret": (
        "/api/external-cards/conf-bogus-token/secret", 404),
    # an AI tool's own token opens /mcp, and it gets one by signing in; an empty
    # registration or token request is refused 400. The whole flow is in
    # test_mcp_endpoint.py.
    "POST /mcp": ("/mcp", 401),
    "GET /.well-known/oauth-protected-resource/mcp": (
        "/.well-known/oauth-protected-resource/mcp", 200),
    "GET /.well-known/oauth-authorization-server/oauth": (
        "/.well-known/oauth-authorization-server/oauth", 200),
    "POST /oauth/register": ("/oauth/register", 400),
    "POST /oauth/token": ("/oauth/token", 400),
    # the token in the path is the proof; whatever is wrong with it, or with what
    # it stands for, is this one 404 (server unit tests: api_mcp_file_test.go).
    "GET /mcp/file/{token}": ("/mcp/file/conf-bogus-token", 404),
    # the channel entry is a WebSocket upgrade; a plain GET is refused 426.
    # The TLS-inside-WebSocket behaviour is pinned in the Go tests
    # (channel_gateway_test.go): a black-box client would need WebSocket
    # framing and TLS over it, which httpx does not do.
    "GET /api/channel": ("/api/channel", 426),
    # Password join (OPAQUE): an empty body is a 422 before any OPAQUE work. The
    # protocol is pinned in the Go tests (channel_join_test.go).
    "POST /api/channel/join/start": ("/api/channel/join/start", 422),
    "POST /api/channel/join/finish": ("/api/channel/join/finish", 422),
    # credential issue authenticated by the channel's client key, not a bearer:
    # a direct request is refused 409 whatever it carries. The channel-side
    # faces are pinned in channel_credentials_test.go.
    "POST /api/channel/machine-credential": ("/api/channel/machine-credential", 409),
    "POST /api/channel/member-credential": ("/api/channel/member-credential", 409),
    # join-code redemption is only accepted inside a join connection of the
    # channel (TLS ALPN officraft-join/1); a direct request is 409 whatever it
    # carries. The channel-side faces are pinned in api_machine_join_test.go.
    "POST /api/machines/channel-join": ("/api/machines/channel-join", 409),
    # passkey join: only inside a join connection of the channel, like
    # channel-join; a direct request is 409 before its body is read. The
    # channel-side faces are pinned in channel_join_passkey_test.go.
    "POST /api/channel/join/passkey/start": ("/api/channel/join/passkey/start", 409),
    "POST /api/channel/join/passkey/finish": ("/api/channel/join/passkey/finish", 409),
}


def test_public_coverage(routes_manifest: list[dict[str, str]]) -> None:
    public = {
        f"{r['method']} {r['path']}" for r in routes_manifest if r["auth"] == "public"
    }
    assert public == set(PUBLIC_EXPECT), (
        f"public rows drifted: manifest={sorted(public)} table={sorted(PUBLIC_EXPECT)}"
    )
    # auth="public" ⟺ requires="public" (the boot assertion's invariant, pinned
    # here on the black-box side of the seam too).
    for r in routes_manifest:
        assert (r["auth"] == "public") == (r["requires"] == "public"), (
            f"{r['method']} {r['path']}: auth={r['auth']!r} vs "
            f"requires={r['requires']!r}"
        )


@pytest.mark.parametrize(
    ("route_key",), [(k,) for k in sorted(PUBLIC_EXPECT)], ids=sorted(PUBLIC_EXPECT)
)
def test_public_routes_serve_without_token(client: httpx.Client, route_key: str) -> None:
    method, _ = route_key.split(" ", 1)
    path, expected = PUBLIC_EXPECT[route_key]
    kwargs: dict[str, Any] = {}
    if route_key == "POST /api/login":
        kwargs["json"] = {"password": "definitely-wrong-password"}
    if route_key == "POST /api/auth/activate":
        kwargs["json"] = {
            "password": "conf-anonymous-claim",
            "claim_token": "conf-any-token",
            "display_language": "en",
        }
    if route_key in ("POST /api/machines/claim", "POST /api/auth/login-link"):
        kwargs["json"] = {"code": "conf-bogus-claim-code"}
    if route_key == "POST /api/auth/passkey-login/finish":
        kwargs["json"] = {"ceremony_id": "conf-bogus-ceremony", "credential": {}}
    r = client.request(method, path, **kwargs)
    assert r.status_code == expected, f"{route_key}: {r.status_code} != {expected}"
    assert r.status_code not in (403,), "public route must never 403 anonymously"


def test_login_semantics(client: httpx.Client, owner_token: str) -> None:
    """Right password → 200 token (exercised by the owner_token fixture);
    wrong password → 401; missing field → 422."""
    assert owner_token
    assert client.post("/api/login", json={"password": "nope"}).status_code == 401
    assert client.post("/api/login", json={}).status_code == 422


def test_install_script_requires_exactly_one_credential_param(client: httpx.Client) -> None:
    """The installer requires EXACTLY ONE of ?code= / ?token= — neither, or
    both, is a 422."""
    assert client.get("/install.sh").status_code == 422
    assert client.get("/install.sh?token=conf-tok&code=conf-code").status_code == 422


def test_seed_role_delete_is_refused(client: httpx.Client, owner_token: str) -> None:
    """Semantic pin: even the owner cannot delete a SEED role (403)."""
    r = client.delete(
        "/api/roles/assistant", headers={"Authorization": f"Bearer {owner_token}"}
    )
    assert r.status_code == 403
