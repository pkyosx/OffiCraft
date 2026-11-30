"""Lifecycle face — JWT claims/TTL, the boot-context fold, in-memory honesty
(spec/lifecycle.md).

Third conformance batch. What this file pins, MUST by MUST:

  * §1.1 claim envelope: header exactly {"alg":"HS256","typ":"JWT"}; sub /
        scope / iat / exp integer seconds; machine_id OPTIONAL and OMITTED
        (not null/empty) when there is no placement;
  * §1.1 verification: a tampered signature and an alg-downgrade token are
        both refused 401 (black-box crafts the tokens — no secret needed to
        FORGE, only to verify);
  * §1.3 mint surfaces and TTLs: login (owner scope, owner_token_ttl default
        86400 s), bootstrap/reconcile (agent_token_ttl default 604800 s),
        /api/mint (agent scope, min(ttl_days·86400, 400 d) cap), and every
        warden install mint (agent scope, no machine claim, exp = iat +
        auth.warden_credential_lifetime_secs — §1.6; they were PERMANENT until
        T-fc53 第二段), including one-time
        machine claim-code redemption, bootstrap-with-
        member (claim = desired_machine_id); wrong password → flat 401;
  * §2  boot-context assembly reproduced BYTE-FOR-BYTE from the seed files
        (language-neutral assets under seeds/ — data, not code)
        plus API-visible overlay state: block order, "\\n\\n" joins, the single
        trailing "\\n", the exact block headers, and the three blocks that are
        skipped entirely when they fold blank (使用者自訂, 判準/# Insight, and
        the T-33 傳承 block, which is absent — heading and all — when the role
        has no live entries that fit the cap).
        This suite is the VERBATIM authority for that assembly — spec §2.2
        carries the shape and delegates the exact formatting here;
  * §2  bootstrap == the same fold regardless of overlay state;
  * in-memory #2 observed position: agents_on_machine drives the machine
        teardown guard (409 while a claimed agent holds a live SSE; clear
        after disconnect).

Restart honest-empty (§3) and the reconcile timer surface (§4.4) are listed
in DEGRADED below with reasons — the black-box harness cannot restart an
injected OC_TARGET_URL nor afford minutes-scale timer observation.
"""

from __future__ import annotations

import base64
import json
import pathlib
import time
import uuid

from conftest import hire_member, mint_member_token
from sse_client import SSEConnection

HERE = pathlib.Path(__file__).resolve().parent
# Seed .md files are LANGUAGE-NEUTRAL ASSETS (spec/lifecycle.md §2.2: "a
# rewrite MUST consume the same files") — reading them as data keeps the suite
# black-box (no server *code* is imported).
SEEDS = HERE.parent / "seeds"

MAX_AGENT_TTL_SECS = 400 * 86400
DEFAULT_OWNER_TOKEN_TTL = 86400
DEFAULT_AGENT_TOKEN_TTL = 604800
MACHINE_CLAIM_TTL_SECS = 600


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


# ── JWT plumbing (stdlib only — black-box) ────────────────────────────────────


def _b64url_decode(segment: str) -> bytes:
    return base64.urlsafe_b64decode(segment + "=" * (-len(segment) % 4))


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _decode_jwt(token: str) -> tuple[dict, dict]:
    parts = token.split(".")
    assert len(parts) == 3, f"compact JWS must be 3 segments, got {len(parts)}"
    header = json.loads(_b64url_decode(parts[0]))
    payload = json.loads(_b64url_decode(parts[1]))
    return header, payload


def _assert_claims(
    token: str,
    *,
    sub: str,
    scope: str,
    ttl: int,
    machine_id: str | None = None,
) -> dict:
    header, payload = _decode_jwt(token)
    assert header == {"alg": "HS256", "typ": "JWT"}, header
    assert payload["sub"] == sub, payload
    assert payload["scope"] == scope, payload
    assert isinstance(payload["iat"], int) and isinstance(payload["exp"], int), payload
    assert payload["exp"] - payload["iat"] == ttl, (
        f"ttl: expected {ttl}, got {payload['exp'] - payload['iat']}"
    )
    if machine_id is None:
        assert "machine_id" not in payload, (
            f"machine_id MUST be omitted entirely when empty: {payload}"
        )
    else:
        assert payload["machine_id"] == machine_id, payload
    return payload


def _warden_lifetime_secs(client, owner_token: str) -> int:
    """The org setting every warden mint stamps its ``exp`` from (§1.6).

    Read off the wire rather than hard-coded: this suite is black-box, and the
    value is owner-adjustable, so pinning a literal here would make the suite
    red on any install that changed a setting it is allowed to change. What IS
    pinned is that the credential agrees with whatever the station says.
    """
    r = client.get("/api/settings", headers=_auth(owner_token))
    assert r.status_code == 200, r.text
    lifetime = r.json()["warden_credential_lifetime_secs"]
    assert isinstance(lifetime, int) and lifetime > 0, lifetime
    return lifetime


def _assert_warden_claims(token: str, *, sub: str, lifetime: int) -> dict:
    """§1.6: a warden credential expires again, on the lifetime setting's clock.

    This replaced ``_assert_permanent_warden_claims``, which asserted the
    opposite (``"exp" not in payload``). The rename is deliberate: a helper
    called "permanent" is one a reader trusts without opening it.
    """
    header, payload = _decode_jwt(token)
    assert header == {"alg": "HS256", "typ": "JWT"}, header
    assert payload["sub"] == sub, payload
    assert payload["scope"] == "agent", payload
    assert isinstance(payload["iat"], int), payload
    assert isinstance(payload["exp"], int), (
        f"warden credentials carry an exp again since §1.6: {payload}"
    )
    assert payload["exp"] - payload["iat"] == lifetime, (
        f"warden credential lifetime is {payload['exp'] - payload['iat']} s but the "
        f"station reports auth.warden_credential_lifetime_secs={lifetime}. The mint "
        f"and the renewal trigger MUST read one number (§1.5, §1.6) — a fleet that "
        f"renews on a clock its credentials do not keep is a fleet that renews after "
        f"it has already been refused."
    )
    assert "machine_id" not in payload, payload
    return payload


# ── §1.3 mint surfaces and TTL semantics ─────────────────────────────────────


def test_login_token_claims_and_default_ttl(owner_token) -> None:
    _assert_claims(owner_token, sub="owner", scope="owner", ttl=DEFAULT_OWNER_TOKEN_TTL)


def test_mint_ttl_days_and_400_day_cap(client, owner_token, agent_a) -> None:
    for ttl_days, expected in ((1, 86400), (1000, MAX_AGENT_TTL_SECS)):
        r = client.post(
            "/api/mint",
            json={"member_id": agent_a.member_id, "ttl_days": ttl_days},
            headers=_auth(owner_token),
        )
        assert r.status_code == 200, r.text
        _assert_claims(
            r.json()["token"], sub=agent_a.member_id, scope="agent", ttl=expected
        )


def test_machine_onboard_token_expires_on_the_setting_no_placement_claim(
    client, owner_token
) -> None:
    lifetime = _warden_lifetime_secs(client, owner_token)
    r = client.post(
        "/api/machines",
        json={"display_name": f"conf-lc-machine-{uuid.uuid4().hex[:6]}"},
        headers=_auth(owner_token),
    )
    assert r.status_code == 200, r.text
    data = r.json()
    assert data["expires_in"] == lifetime, (
        f"expires_in={data['expires_in']} but the credential's lifetime is {lifetime}. "
        f"expires_in=0 was the permanent-credential sentinel and no warden route "
        f"answers it since §1.6."
    )
    # Warden tokens carry NO machine_id claim (§1.3) — the warden IS the machine.
    _assert_warden_claims(data["token"], sub=data["machine_id"], lifetime=lifetime)
    # §1.3 machine claim codes: the boot command carries the ONE-TIME code,
    # never the token, and redeeming it mints the SAME shape onboard minted
    # (agent scope, warden sub, the same expiry, no placement claim).
    assert data["claim_expires_in"] == MACHINE_CLAIM_TTL_SECS, data["claim_expires_in"]
    assert f"/install.sh?code={data['claim_code']}" in data["boot_command"], (
        data["boot_command"]
    )
    assert data["token"] not in data["boot_command"], (
        "the boot command must never embed the exec-token"
    )
    claimed = client.post("/api/machines/claim", json={"code": data["claim_code"]})
    assert claimed.status_code == 200, claimed.text
    body = claimed.json()
    assert body["machine_id"] == data["machine_id"], body
    assert body["expires_in"] == lifetime, body["expires_in"]
    _assert_warden_claims(body["token"], sub=data["machine_id"], lifetime=lifetime)


def test_bootstrap_token_carries_desired_machine_claim(
    client, owner_token, fresh_machine
) -> None:
    """§1.3: bootstrap-with-member mints machine_id = member.desired_machine_id."""
    machine_id = fresh_machine()
    member_id = hire_member(client, owner_token, f"conf-lc-claim-{uuid.uuid4().hex[:6]}")
    r = client.post(
        f"/api/members/{member_id}/activate",
        json={"machine_id": machine_id},
        headers=_auth(owner_token),
    )
    assert r.status_code == 200, r.text
    r = client.post(
        "/api/bootstrap", json={"member_id": member_id}, headers=_auth(owner_token)
    )
    assert r.status_code == 200, r.text
    _assert_claims(
        r.json()["token"],
        sub=member_id,
        scope="agent",
        ttl=DEFAULT_AGENT_TOKEN_TTL,
        machine_id=machine_id,
    )
    client.post(f"/api/members/{member_id}/deactivate", headers=_auth(owner_token))


def test_wrong_password_is_flat_401(client) -> None:
    r = client.post("/api/login", json={"password": "conf-definitely-wrong"})
    assert r.status_code == 401, r.text
    assert r.json()["error"]["code"] == "unauthorized"


# ── §1.1 verification hardening (forged tokens — no secret required) ─────────


def test_tampered_signature_is_401(client, owner_token) -> None:
    head, payload, sig = owner_token.split(".")
    flipped = sig[:-2] + ("AA" if sig[-2:] != "AA" else "BB")
    r = client.get("/api/members", headers=_auth(f"{head}.{payload}.{flipped}"))
    assert r.status_code == 401, f"tampered signature accepted: {r.status_code}"


def test_alg_none_downgrade_is_401(client, owner_token) -> None:
    _, payload, _ = owner_token.split(".")
    none_header = _b64url_encode(json.dumps({"alg": "none", "typ": "JWT"}).encode())
    for forged in (f"{none_header}.{payload}.", f"{none_header}.{payload}.AAAA"):
        r = client.get("/api/members", headers=_auth(forged))
        assert r.status_code == 401, f"alg:none token accepted: {r.status_code}"


def test_expired_exp_is_401(client, owner_token) -> None:
    """A well-formed-but-expired payload under ANY signature must be 401 —
    either as an invalid signature (we cannot re-sign) or as expiry; the gate
    answer is 401 regardless (spec §1.1: failures MAP to 401)."""
    head, _, sig = owner_token.split(".")
    expired = _b64url_encode(
        json.dumps(
            {"sub": "owner", "scope": "owner", "iat": 1, "exp": 2}
        ).encode()
    )
    r = client.get("/api/members", headers=_auth(f"{head}.{expired}.{sig}"))
    assert r.status_code == 401


# ── §2 boot-context fold — byte-for-byte reproduction ────────────────────────


def _seed(name: str) -> str:
    # The seed loader substitutes the `{OWNER_ID}` placeholder with the fixed
    # single-tenant owner id "owner" before the fold. This used to be logged
    # here as a spec gap; it is now BY DESIGN that §2.2 does not state it —
    # that section carries the shape, and delegates every verbatim rule — this
    # one included — to buildBootContext and to this suite.
    return (SEEDS / name).read_text(encoding="utf-8").replace("{OWNER_ID}", "owner")


DOC_BODY_MARKER = "<!-- ↑ read-only (generated by the program, cannot be edited) | ↓ body (editable, no variables) -->"
DOC_BODY_SEP = "\n\n" + DOC_BODY_MARKER + "\n\n"


def _rendered(text: str, join: str = "\n\n") -> str:
    """Drop the read-only/editable boundary line (T-3201).

    A boot document stores a read-only head, one marker line, then the
    owner-editable body. The marker is for the person editing it; what a READER
    is served is the two halves joined. Stated here rather than imported so the
    suite stays an independent reimplementation of the wire.
    """
    head, sep, body = text.partition(DOC_BODY_SEP)
    return head + join + body if sep else text


def _lore_scope_rows(client, owner_token, kind: str, key: str) -> tuple[list[dict], int]:
    """Every entry of ONE scope, plus the `cap_chars` the list answered for it."""
    params: dict = {"scope_kind": kind}
    if key:
        params["scope_key"] = key
    entries: list[dict] = []
    cap_chars = 0
    limit, offset = 200, 0
    while True:
        r = client.get(
            "/api/lore",
            params={**params, "limit": limit, "offset": offset},
            headers=_auth(owner_token),
        )
        assert r.status_code == 200, r.text
        page = r.json()
        # cap_chars is the `lore_cap_chars_role` SETTING in force, answered only
        # because the filter converged on ONE scope. It is a number, not a
        # decision: the walk that spends it is written out below.
        #
        # ⚠️ THE SETTING KEY STILL SAYS `role` AND THE SCOPE IS `agent`. The knob
        # was not renamed when the scopes collapsed — renaming a live settings
        # key is the owner's call — so the name is stale and the meaning is what
        # this comment says: it is the budget every member-scoped fold spends.
        cap_chars = page["cap_chars"]
        entries += page["entries"]
        if len(page["entries"]) < limit:
            break
        offset += limit
    return entries, cap_chars


def _fold_order(entries: list[dict]) -> list[dict]:
    live = [e for e in entries if e["state"] != "retired"]
    live.sort(key=lambda e: (0 if e["state"] == "pinned" else 1,
                             -e["effective_ts"], -e["seq"]))
    return live


def _expected_lore_block(client, owner_token, member_id: str) -> str:
    """Rebuild the 傳承 block (T-33) the staff fold appends after the persona:
    the `everyone` (所有人) entries and the member's own `agent` entries merged
    into ONE list by the fold's order (pinned first, then effective_ts DESC,
    seq DESC), walked against ONE budget (selectMemberLore).

    🔴 KEYED BY THE MEMBER, NOT BY THE ROLE, AND THE EMPTY-STRING CASE IS THE
    ONE TO READ CAREFULLY. The owner collapsed the 傳承 scopes to two on
    2026-09-07 (card rc-a43100fd0486 [0]): a staff member's 傳承 hangs off its
    own member id, and `scope_kind='role'` is retired. buildBootContext also
    serves a role-only /api/bootstrap request — called with NO member — and on that path there
    is no id to key by, so the server emits no 傳承 block at all rather than an
    arbitrary one. `member_id == ""` is exactly that path, and this function
    returns "" for it.

    ⚠️ SO A CALLER PASSING "" GETS A VACUOUSLY-TRUE COMPARISON FOR THIS BLOCK.
    That is honest (the server emits nothing either) but it is not a test of the
    傳承 fold, and no caller should read it as one. The fold is exercised where a
    real member id is available; see the call sites.

    🔴 THE RENDERING AND THE SELECTION ARE HAND-WRITTEN HERE, on purpose. Only
    the DATA comes from the wire (`GET /api/lore`) — exactly the way this file
    treats Insight: it takes the text and spells the heading out itself. Asking the server for a ready-made block and pasting it in would
    make this assertion true against ANY implementation, which is the same as
    not asserting it.

    Every formatting rule below is read off the server source:

      * block heading `# Lore`               — `loreBlockHeading`,
                                               server/ocserverd/lore_select.go:103
      * per-entry `\\n\\n## <id> <title>`      — renderLoreBlock,
                                               lore_select.go:126-132 (the id is
                                               rendered because it is the handle
                                               a write face takes back)
      * ` (pinned)` suffix on a PINNED entry — lore_select.go:133-135
      * body appended after `\\n\\n`, and     — lore_select.go:136-140
        omitted entirely when it trims blank
      * an EMPTY selection renders ""        — lore_select.go:120-122, and the
        and is dropped from the join rather    caller drops "" instead of joining
        than joined as a blank part            it, assets.go:443-446
      * selection order: pinned group first, — ListLoreEntriesLive's ORDER BY,
        then effective_ts DESC, seq DESC       server/ocserverd/dal_lore.go:168-178
      * retired entries are excluded          — same WHERE clause, dal_lore.go:171
      * cap walk: accumulate title+body in    — selectLoreEntries,
        CHARACTERS (code points, never          lore_select.go:66-68 and 107-115
        bytes) and STOP at the first entry
        that does not fit — no skipping,
        no truncation
      * cap <= 0 means "no room", not         — lore_select.go:96-102
        "unlimited"

    🔴 ORDER: `GET /api/lore` does NOT list in the fold's order. The list face
    runs ListLoreEntriesPage (dal_lore.go:201-229), whose ORDER BY is a THREE
    group CASE — pinned, active, retired — while the fold runs
    ListLoreEntriesLive (dal_lore.go:168-178), a TWO group order over live rows
    only. Restricted to the non-retired rows the two happen to agree today, so
    this function does not lean on that: it drops `retired` itself and re-sorts
    with the fold's key.
    """
    if not member_id:
        return ""
    everyone, _ = _lore_scope_rows(client, owner_token, "everyone", "")
    own, cap_chars = _lore_scope_rows(client, owner_token, "agent", member_id)
    live = _fold_order(everyone + own)

    chosen: list[dict] = []
    used = 0
    if cap_chars > 0:
        for e in live:
            # CHARACTERS, not bytes: Go counts these with
            # utf8.RuneCountInString and Python's len() over a str is the same
            # unit (code points). The heading/blank-line scaffolding is NOT
            # charged — the cap is a budget over what somebody wrote.
            cost = len(e["title"]) + len(e["body"])
            if used + cost > cap_chars:
                break  # STOP, do not skip ahead to a smaller entry
            used += cost
            chosen.append(e)

    # 🔴 NOTHING AT ALL when nothing was selected — not even a separator. The
    # caller drops "" rather than joining it, so an empty scope must leave the
    # assembled document byte-identical to the pre-T-33 fold.
    if not chosen:
        return ""
    out = "# Lore"
    for e in chosen:
        out += f"\n\n## {e['id']} {e['title'].strip()}"
        if e["state"] == "pinned":
            out += " (pinned)"
        body = e["body"].strip()
        if body:
            out += f"\n\n{body}"
    return out


# The generated zh↔en screen-name rows (frontend/scripts/gen-term-aliases.mjs);
# read fail-loud like the other generated wire assets.
_TERM_ALIASES = json.loads(
    (HERE.parent / "spec" / "term-aliases.json").read_text(encoding="utf-8")
)
assert _TERM_ALIASES and all(set(a) == {"zh", "en"} for a in _TERM_ALIASES), (
    "spec/term-aliases.json is empty or malformed"
)
_TERM_ALIASES_TABLE = (
    "This table lists OffiCraft's own terms in English and in the other languages the user may "
    "write in. When the user writes one of these names to mean the OffiCraft feature or concept, "
    "it means the English term in the same row; "
    "when the same word is used in its everyday sense, read it as usual.\n\n"
    "| OffiCraft term (English) | Chinese |\n| --- | --- |"
    + "".join(f"\n| {a['en']} | {a['zh']} |" for a in _TERM_ALIASES)
)
_USER_LANGUAGE_ZH = (
    "# User Language\n\n"
    "除非是技術專有名詞可以用英文，其餘預設（包含報告）用繁體中文 (台灣)。\n\n"
    + _TERM_ALIASES_TABLE
)
_USER_LANGUAGE_EN = (
    "# User Language\n\n"
    "Use English for everything you write to the user, including reports.\n\n"
    + _TERM_ALIASES_TABLE
)


def _user_language_block(display_language: str) -> str:
    # The shipped user_language default: "" (never set) and "en" share the
    # English text. Every test that edits the document resets it.
    return _USER_LANGUAGE_ZH if display_language == "zh" else _USER_LANGUAGE_EN


def _expected_context(
    client, owner_token, role_key: str, user_text: str, member_id: str = ""
) -> str:
    role = client.get(f"/api/roles/{role_key}", headers=_auth(owner_token)).json()
    insight = client.get(
        f"/api/insight/{role_key}", headers=_auth(owner_token)
    ).json()
    # 🔴 THIS FUNCTION IS THE VERBATIM AUTHORITY. spec/lifecycle.md §2.2 gives
    # the SHAPE — which blocks, in what order — and explicitly delegates the
    # exact titles, string formats, separator and trailing newline here and to
    # buildBootContext. So do not "fix" this to match a prose description:
    # if this file and §2.2 ever disagree about the ORDER, that is a real bug in
    # one of them; if they disagree about FORMATTING, this file wins by design.
    #
    # Order (must match §2.2): 系統互動 → 使用者語言 → 使用者自訂 → 角色定義 →
    # 判準 → 傳承 → 啟動步驟.
    #
    # 使用者語言 is never dropped; which text it carries follows the station's
    # display_language, read off the wire because another file may have set it.
    #
    # 傳承 (T-33) sits between the persona and the recency-authoritative 啟動步驟
    # tail (server/ocserverd/assets.go) and, like 使用者自訂 and 判準, is dropped
    # ENTIRELY — no header, no blank line — when it is empty.
    #
    # 🔴 IT IS KEYED BY `member_id`, AND A BLANK ONE MEANS THE BLOCK IS ABSENT.
    # Since the 2026-09-07 scope collapse the staff fold reads the MEMBER's 傳承,
    # so a role-only POST /api/bootstrap (no member_id) has nothing to key by
    # and emits no block. Callers that assemble that role-only fold pass "" and
    # get the same nothing; callers holding a real member pass its id and get
    # the real fold. Defaulting this parameter to "" is deliberate — the
    # role-only fold is what most of this file exercises — but a caller that HAS a
    # member and forgets to pass it gets a silently weaker comparison.
    #
    # 使用者自訂 and 判準 are each dropped entirely when they fold blank. The
    # gate is the FOLDED TEXT — deliberately not is_default and not has_seed,
    # which answer different questions and would each drop or emit the section
    # for the wrong roles.
    settings = client.get("/api/settings", headers=_auth(owner_token))
    assert settings.status_code == 200, settings.text
    parts = [
        _rendered(_seed("system_interaction.md")).strip(),
        _user_language_block(settings.json()["display_language"]),
    ]
    if user_text.strip():
        parts.append(f"# User additions\n\n{user_text.strip()}")
    parts.append(
        f"# Role: {role['name'] or role['key']}\n\n{role['definition_md'].strip()}"
    )
    if insight["text"].strip():
        parts.append(f"# Insight ({role_key})\n\n{insight['text'].strip()}")
    if lore := _expected_lore_block(client, owner_token, member_id):
        parts.append(lore)
    parts.append(_rendered(_seed("boot_sequence.md")).strip())
    return "\n\n".join(parts) + "\n"


def _bootstrap_context(client, owner_token) -> tuple[str, str]:
    r = client.post("/api/bootstrap", json={}, headers=_auth(owner_token))
    assert r.status_code == 200, r.text
    data = r.json()
    # T-2 removed task_type from BootstrapDTO. Asserted rather than merely
    # not-read: an echo that came back would mean the field survived somewhere.
    assert "task_type" not in data, (
        "the bootstrap receipt still carries task_type — T-2 removed the "
        f"classification axis this field named: {sorted(data)}"
    )
    return data["context"], data["role"]


def test_boot_fold_bytes_with_owner_additions(client, owner_token) -> None:
    """§2.2 normative assembly, WITH the user-custom block: set a known
    global-context overlay, then reproduce the served context byte-for-byte
    from the seed assets + API-visible overlay state."""
    marker = f"conf boot fold marker {uuid.uuid4().hex[:8]}"
    r = client.post(
        "/api/global-context", json={"text": marker}, headers=_auth(owner_token)
    )
    assert r.status_code == 200, r.text
    context, role_key = _bootstrap_context(client, owner_token)
    expected = _expected_context(client, owner_token, role_key, marker)
    assert context == expected, (
        "boot context does not reproduce the §2.2 assembly byte-for-byte "
        f"(len served={len(context)} vs expected={len(expected)})"
    )
    # The recency-authoritative tail: the boot-sequence seed is LAST.
    assert context.rstrip("\n").endswith(_rendered(_seed("boot_sequence.md")).strip())
    assert context.endswith("\n") and not context.endswith("\n\n")


def test_boot_fold_bytes_blank_user_block_skipped(client, owner_token) -> None:
    """The 使用者自訂 block: a blank owner text drops it ENTIRELY — no noise
    header — and the fold is byte-identical to the form without it."""
    r = client.post("/api/global-context/reset", headers=_auth(owner_token))
    assert r.status_code == 200, r.text
    context, role_key = _bootstrap_context(client, owner_token)
    assert "# User additions" not in context, (
        "blank owner text must skip the user-custom header entirely"
    )
    expected = _expected_context(client, owner_token, role_key, "")
    assert context == expected


def test_boot_fold_written_insight_appears_under_its_own_header(
    client, owner_token
) -> None:
    """§2.1: the 判準 fold is overlay-wins — an insight doc written through the
    API appears VERBATIM in the boot context, under its own header.

    🔴 THIS TEST WRITES THE OVERLAY ITSELF, and that is the point rather than
    setup convenience. Coverage that depends on some OTHER file in the suite
    having written first is coverage that vanishes when the suite is reordered
    or that file is deleted, and nothing would say so — the assertion would
    still pass, against a document somebody else happened to fill in.

    The 使用者自訂 overlay is reset first for the same reason: the byte-for-byte
    comparison below asks for the fold with NO user block, so this test puts
    the station into that state instead of inheriting it from the row above.
    """
    r = client.post("/api/global-context/reset", headers=_auth(owner_token))
    assert r.status_code == 200, r.text

    _, role_key = _bootstrap_context(client, owner_token)
    marker = f"conf insight overlay {uuid.uuid4().hex[:8]}"
    r = client.post(
        f"/api/insight/{role_key}",
        json={"text": marker},
        headers=_auth(owner_token),
    )
    assert r.status_code == 200, r.text
    try:
        context, role_key2 = _bootstrap_context(client, owner_token)
        assert role_key2 == role_key
        assert f"# Insight ({role_key})\n\n{marker}" in context, (
            "the insight overlay just written is absent from the boot context, "
            "or is not under its own header — the fold is not overlay-wins. "
            f"Served context: {context!r}"
        )
        expected = _expected_context(client, owner_token, role_key, "")
        assert context == expected, (
            "boot context does not reproduce the §2.2 assembly byte-for-byte "
            f"(len served={len(context)} vs expected={len(expected)})"
        )
    finally:
        # Same cleanup gesture the 使用者自訂 row above uses on its own overlay:
        # put the document back to its factory seed so this marker cannot leak
        # into another file's byte-for-byte comparison.
        reset = client.post(
            f"/api/insight/{role_key}/reset", headers=_auth(owner_token)
        )
        assert reset.status_code == 200, reset.text


def test_member_boot_context_preview_equals_the_member_boot_fold_verbatim(
    client, owner_token
) -> None:
    """The staff preview (GET /api/members/{id}/boot-context) serves exactly
    the text the member's own bootstrap assembles, byte for byte, including
    that member's 傳承 entry, and carries no token."""
    r = client.post("/api/global-context/reset", headers=_auth(owner_token))
    assert r.status_code == 200, r.text
    member_id = hire_member(client, owner_token, f"conf-lc-preview-{uuid.uuid4().hex[:6]}")
    member = client.get(f"/api/members/{member_id}", headers=_auth(owner_token))
    assert member.status_code == 200, member.text
    assert member.json()["runtime"] in ("", "claude"), member.json()
    role_key = member.json()["role_key"]

    lore_title = f"conf preview lore {uuid.uuid4().hex[:8]}"
    member_token = mint_member_token(client, owner_token, member_id, ttl_days=1)
    r = client.post(
        "/api/lore",
        json={"title": lore_title, "body": "conf preview lore body", "lore_type": "other"},
        headers=_auth(member_token),
    )
    assert r.status_code == 200, r.text

    try:
        preview = client.get(
            f"/api/members/{member_id}/boot-context", headers=_auth(owner_token)
        )
        assert preview.status_code == 200, preview.text
        assert set(preview.json()) == {"context"}, preview.json()
        context = preview.json()["context"]

        boot = client.post(
            "/api/bootstrap", json={"member_id": member_id}, headers=_auth(owner_token)
        )
        assert boot.status_code == 200, boot.text
        assert context == boot.json()["context"], (
            "the preview differs from the context the member's bootstrap assembles "
            f"(len preview={len(context)} vs boot={len(boot.json()['context'])})"
        )
        assert f" {lore_title}" in context, context
        expected = _expected_context(client, owner_token, role_key, "", member_id)
        assert context == expected, (
            "the preview does not reproduce the §2.2 assembly byte-for-byte "
            f"(len served={len(context)} vs expected={len(expected)})"
        )
    finally:
        client.delete(f"/api/members/{member_id}", headers=_auth(owner_token))


def test_boot_fold_user_language_follows_display_language(
    client, owner_token, developer_mode_on
) -> None:
    """§2.2 block 2: the 使用者語言 block sits between 系統互動 and 使用者自訂.
    While user_language is unedited it switches with display_language at the
    next assembly — "" (never set) and "en" give the English default, "zh" the
    Chinese one; an edit is used under every language; an edited glossary is
    the table that follows it."""
    original = client.get("/api/settings", headers=_auth(owner_token)).json()[
        "display_language"
    ]
    marker = f"conf language marker {uuid.uuid4().hex[:8]}"
    r = client.post(
        "/api/global-context", json={"text": marker}, headers=_auth(owner_token)
    )
    assert r.status_code == 200, r.text
    sys_block = _rendered(_seed("system_interaction.md")).strip()
    try:
        for lang, block in (
            ("", _USER_LANGUAGE_EN),
            ("zh", _USER_LANGUAGE_ZH),
            ("en", _USER_LANGUAGE_EN),
        ):
            r = client.patch(
                "/api/settings",
                json={"display_language": lang},
                headers=_auth(owner_token),
            )
            assert r.status_code == 200, r.text
            context, role_key = _bootstrap_context(client, owner_token)
            head = (
                f"{sys_block}\n\n{block}\n\n"
                f"# User additions\n\n{marker}\n\n"
            )
            assert context.startswith(head), (
                f"display_language={lang!r}: the language block is missing or not "
                "between 系統互動 and 使用者自訂"
            )
            assert context.count("# User Language") == 1, context
            assert context == _expected_context(client, owner_token, role_key, marker)
            assert (
                client.get("/api/auth/status").json()["display_language"] == lang
            ), f"display_language={lang!r}: the login wall's probe does not carry it"
        r = client.post(
            "/api/boot-docs/user_language/global",
            json={"body": "Reply in Klingon."},
            headers=_auth(owner_token),
        )
        assert r.status_code == 200, r.text
        for lang in ("en", "zh"):
            r = client.patch(
                "/api/settings",
                json={"display_language": lang},
                headers=_auth(owner_token),
            )
            assert r.status_code == 200, r.text
            context, _ = _bootstrap_context(client, owner_token)
            assert context.startswith(
                f"{sys_block}\n\n# User Language\n\nReply in Klingon.\n\n"
                f"{_TERM_ALIASES_TABLE}\n\n# User additions\n\n{marker}\n\n"
            ), f"display_language={lang!r}: the edited User Language is not the block"
        r = client.post(
            "/api/boot-docs/term_glossary/global",
            json={"body": "| a | b |", "allow_shrink": True},
            headers=_auth(owner_token),
        )
        assert r.status_code == 200, r.text
        context, _ = _bootstrap_context(client, owner_token)
        assert context.startswith(
            f"{sys_block}\n\n# User Language\n\nReply in Klingon.\n\n"
            f"| a | b |\n\n# User additions\n\n{marker}\n\n"
        ), "the edited glossary is not the table in the block"
    finally:
        client.post("/api/boot-docs/term_glossary/global/reset", headers=_auth(owner_token))
        client.post("/api/boot-docs/user_language/global/reset", headers=_auth(owner_token))
        client.patch(
            "/api/settings",
            json={"display_language": original},
            headers=_auth(owner_token),
        )
        client.post("/api/global-context/reset", headers=_auth(owner_token))


def test_bootstrap_unknown_role_404(client, owner_token) -> None:
    """§2.1: neither overlay nor seed for the role → the bootstrap endpoint
    fails closed with 404 (the reconcile producer analogue is no-START)."""
    r = client.post(
        "/api/bootstrap",
        json={"role": f"conf-no-such-role-{uuid.uuid4().hex[:6]}"},
        headers=_auth(owner_token),
    )
    assert r.status_code == 404, r.text
    assert r.json()["error"]["code"] == "not_found"


# ── in-memory #2: observed position drives the machine teardown guard ────────


def test_agents_on_machine_blocks_machine_uninstall(
    base_url, client, owner_token, fresh_machine
) -> None:
    """spec/sse.md §5: agents_on_machine projects LIVE agent listeners by their
    token machine_id claim — the teardown guard's input. While a claimed agent
    holds /api/events, uninstalling its machine is a 409; after the disconnect
    the projection empties and the uninstall proceeds."""
    machine_id = fresh_machine()
    member_id = hire_member(client, owner_token, f"conf-lc-guard-{uuid.uuid4().hex[:6]}")
    r = client.post(
        f"/api/members/{member_id}/activate",
        json={"machine_id": machine_id},
        headers=_auth(owner_token),
    )
    assert r.status_code == 200, r.text
    token = client.post(
        "/api/bootstrap", json={"member_id": member_id}, headers=_auth(owner_token)
    ).json()["token"]
    conn = SSEConnection(base_url, token)
    try:
        assert conn.status_code == 200, conn.error_body
        conn.wait_for(lambda ev: ev["comment"] == "connected")
        r = client.post(
            f"/api/machines/{machine_id}/uninstall", headers=_auth(owner_token)
        )
        assert r.status_code == 409, (
            f"live claimed agent must block machine uninstall: {r.status_code} {r.text[:200]}"
        )
        assert r.json()["error"]["code"] == "conflict"
    finally:
        conn.close()
    # Projection must clear with the disconnect (poll — teardown is async).
    deadline = time.monotonic() + 5.0
    while time.monotonic() < deadline:
        r = client.post(
            f"/api/machines/{machine_id}/uninstall", headers=_auth(owner_token)
        )
        if r.status_code == 200:
            break
        time.sleep(0.2)
    assert r.status_code == 200, f"guard did not clear after disconnect: {r.text[:200]}"
    assert r.json()["dispatched"] is False  # warden offline → nothing to command
    client.post(f"/api/members/{member_id}/deactivate", headers=_auth(owner_token))


def test_agents_on_machine_blocks_machine_delete(
    base_url, client, owner_token, fresh_machine
) -> None:
    """Machine delete shares the uninstall gate's ACTUAL-ONLINE criterion: an
    agent whose live SSE claims this machine blocks the delete (409); once it
    disconnects — even though its desired_machine_id still BINDS it here — the
    machine deletes directly."""
    machine_id = fresh_machine()
    member_id = hire_member(client, owner_token, f"conf-lc-delguard-{uuid.uuid4().hex[:6]}")
    r = client.post(
        f"/api/members/{member_id}/activate",
        json={"machine_id": machine_id},
        headers=_auth(owner_token),
    )
    assert r.status_code == 200, r.text
    token = client.post(
        "/api/bootstrap", json={"member_id": member_id}, headers=_auth(owner_token)
    ).json()["token"]
    conn = SSEConnection(base_url, token)
    try:
        assert conn.status_code == 200, conn.error_body
        conn.wait_for(lambda ev: ev["comment"] == "connected")
        r = client.delete(f"/api/machines/{machine_id}", headers=_auth(owner_token))
        assert r.status_code == 409, (
            f"live claimed agent must block machine delete: {r.status_code} {r.text[:200]}"
        )
        assert r.json()["error"]["code"] == "conflict"
    finally:
        conn.close()
    deadline = time.monotonic() + 5.0
    while time.monotonic() < deadline:
        r = client.delete(f"/api/machines/{machine_id}", headers=_auth(owner_token))
        if r.status_code == 200:
            break
        time.sleep(0.2)
    assert r.status_code == 200, f"guard did not clear after disconnect: {r.text[:200]}"
    assert r.json()["removed"] is True
    client.post(f"/api/members/{member_id}/deactivate", headers=_auth(owner_token))


# ── uninstall one-shot intent (lifecycle §4.3 owner-decided semantics) ────────


def _onboard_machine(client, owner_token) -> tuple[str, str]:
    """Onboard a scratch machine, returning (machine_id, warden_token)."""
    r = client.post(
        "/api/machines",
        json={"display_name": f"conf-lc-oneshot-{uuid.uuid4().hex[:8]}"},
        headers=_auth(owner_token),
    )
    assert r.status_code == 200, r.text
    data = r.json()
    return data["machine_id"], data["token"]


def _desired_state_of(client, owner_token, member_id: str) -> str:
    r = client.get(f"/api/members/{member_id}", headers=_auth(owner_token))
    assert r.status_code == 200, r.text
    return r.json()["desired_state"]


def test_uninstall_intent_consumed_when_warden_disconnects(
    base_url, client, owner_token
) -> None:
    """The uninstall intent is ONE-SHOT: armed on an online warden it stays
    live, and the moment the server observes the warden actually offline the
    intent is consumed (desired_state folds back to "offline", record kept) —
    a later re-install can never be answered with a stale UNINSTALL (the
    uninstall→re-install loop incident)."""
    machine_id, warden_token = _onboard_machine(client, owner_token)
    conn = SSEConnection(base_url, warden_token)
    try:
        assert conn.status_code == 200, conn.error_body
        conn.wait_for(lambda ev: ev["comment"] == "connected")
        r = client.post(
            f"/api/machines/{machine_id}/uninstall", headers=_auth(owner_token)
        )
        assert r.status_code == 200, r.text
        assert r.json()["dispatched"] is True
        assert _desired_state_of(client, owner_token, machine_id) == "uninstall"
    finally:
        conn.close()
    deadline = time.monotonic() + 5.0
    state = None
    while time.monotonic() < deadline:
        state = _desired_state_of(client, owner_token, machine_id)
        if state == "offline":
            break
        time.sleep(0.2)
    assert state == "offline", (
        f"disconnect must consume the one-shot uninstall intent, still {state!r}"
    )


def test_boot_command_refetch_clears_residual_uninstall_intent(
    base_url, client, owner_token
) -> None:
    """Every (re-)install path zeroes a residual uninstall intent BEFORE
    installing (先歸零再裝): re-fetching the installer one-liner for a machine
    still carrying desired_state="uninstall" folds the intent back to
    "offline" so the fresh warden never boots into a standing kill order."""
    machine_id, warden_token = _onboard_machine(client, owner_token)
    conn = SSEConnection(base_url, warden_token)
    try:
        assert conn.status_code == 200, conn.error_body
        conn.wait_for(lambda ev: ev["comment"] == "connected")
        r = client.post(
            f"/api/machines/{machine_id}/uninstall", headers=_auth(owner_token)
        )
        assert r.status_code == 200, r.text
        assert _desired_state_of(client, owner_token, machine_id) == "uninstall"
        r = client.get(
            f"/api/machines/{machine_id}/boot-command", headers=_auth(owner_token)
        )
        assert r.status_code == 200, r.text
        assert _desired_state_of(client, owner_token, machine_id) == "offline", (
            "the install path must zero the residual uninstall intent"
        )
    finally:
        conn.close()


# ── DEGRADED / SKIP honesty table ─────────────────────────────────────────────
# Contract points this black-box batch CANNOT verify safely/affordably, each
# with the reason. Mirrors the matrix's DEGRADED discipline: no silent gaps.

DEGRADED: dict[str, str] = {
    "lifecycle §3 restart honest-empty (inventory #3/#5/#6/#7)": (
        "verifying 'in-memory stores are empty after restart' requires "
        "RESTARTING the target; the suite speaks only to an injected "
        "OC_TARGET_URL and must not manage its process. Needs a run.sh "
        "restart mode (owner call) before it can be pinned black-box."
    ),
    "sse §2.1 seq restart rollback (inventory #8)": (
        "same restart limitation: observing the counter reset to 0 requires "
        "bouncing the server process."
    ),
    "sse §1 15s heartbeat period": (
        "a positive observation costs >=15s of wall clock per run; the suite "
        "keeps second-scale budgets. Headers/preamble/delta liveness are "
        "pinned instead."
    ),
    "sse §4 multi-owner fan-out scoping": (
        "the target is single-tenant (one fixed owner id); no API mints a "
        "second owner, so 'a listener never receives another owner's frame' "
        "has no black-box counterexample to fire."
    ),
    "lifecycle §4.4 reconcile timers/backoff/circuit": (
        "start_timeout (WakingTTLSecs) / stop_grace 120s / backoff-circuit windows are "
        "minutes-scale; timers are injectable only white-box. The decision "
        "surface is covered at its observable edges instead (event-driven "
        "START dispatch + target-reachability gate in test_sse.py; "
        "uninstall receipt fold is producer-tick-timing dependent)."
    ),
    "lifecycle §1.2 signing-secret tier resolution": (
        "tier choice (oc.toml secret vs password-derived vs var/jwt_secret) "
        "is not observable through HTTP without knowing the secret; the "
        "cross-implementation token-verify equivalence it exists for is "
        "exercised implicitly (every fixture token round-trips)."
    ),
    "sse §5.2 boot_ts stamp (direct value)": (
        "the context gauge is not exposed over REST; the stamp is verified "
        "INDIRECTLY by the stale-pct guard test (test_sse.py) whose semantics "
        "depend on boot_ts being stamped at connect."
    ),
    "sse §7 queue cap / at-most-once loss semantics": (
        "provoking a lost frame requires killing a connection mid-drain "
        "deterministically; only the FIFO happy drain and the never-broadcast "
        "confidentiality face are pinned."
    ),
}


def test_degraded_rows_carry_reasons() -> None:
    for key, reason in DEGRADED.items():
        assert reason.strip(), f"DEGRADED[{key}] carries no reason"
