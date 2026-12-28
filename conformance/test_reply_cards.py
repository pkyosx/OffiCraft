"""Reply-card face — the 等我回覆卡 state machine and pane semantics.

M2 reply-card batch B1. The auth matrix pins WHO may call the six routes and
test_rest_happy pins the happy shapes; this file pins the BEHAVIOUR the SPEC
promises:

  * a card opens WAITING and simultaneously rides the chat stream (one chat
    message, meta.reply_card_id ↔ card.chat_message_id — the jump-to-origin
    link both ways);
  * an ANSWER is the only POSITIVE close: option pick, free text (a
    counter-question included), or an attachment all flip waiting→answered;
    there is NO close/skip surface (probed: no such routes exist). The
    EXPIRE is the sole other exit — waiting→expired, terminal, NOT an answer
    (its own test section below). WHO may press it moved twice and the auth
    matrix owns that question: owner-only at T-1aa4, owner/admin agent from
    T-6020, and from T-1b88 (owner 2026-08-07, card rc-3ff94b116970) also the
    card's OWN AUTHOR — a route floor of `agent` plus an in-handler authorship
    check, so an agent may retire the unanswered card IT opened while a
    stranger's card is 403. The cases below drive it as the owner, which is
    still permitted; answering (answer/reanswer) stayed governance-only, and an
    ALREADY-ANSWERED card is 409 for everyone including the owner;
  * one-shot: a second POST answer is 409 (the agent asks again with a NEW
    card, never a reopen);
  * 重新決定 (PUT re-answer): only on an ANSWERED card (waiting → 409),
    replaces the answer, status STAYS answered;
  * creation limits: kind closed set, options 1..4 non-blank, blank summary
    refused;
  * panes: ?status=waiting sorts longest-waiting first; ?status=answered is
    the recently-answered window carrying the final answer; the badge count
    tracks waiting only;
  * an external card is answered through its link without an account; only the
    owner reads that answer until the owner confirms it, and it stays out of
    ``answer``;
  * the answer reaches the agent WITH the card context: the agent's own SSE
    connection receives the reply_card delta and a card refetch carries the
    original options + the owner's answer (+ attachment round-trip).

DEGRADED (honest): the 24h expiry of the recently-answered pane is time-based
and cannot be observed black-box without a 24h clock or time injection — the
window cutoff (boundary inclusive) is pinned by the server's unit tests
(api_replycards_test.go); this file pins the window's population + ordering.
"""

from __future__ import annotations

import base64
import json
import re
import time

import pytest

from conftest import AgentIdentity, hire_member, mint_member_token
from sse_client import SSEConnection

_PNG_B64 = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8"
    "z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture(scope="module")
def asker(client, owner_token) -> AgentIdentity:
    """This module's OWN initiating agent (keeps SSE usage clear of other
    files' agent fixtures — single-session rule)."""
    member_id = hire_member(client, owner_token, "conf-replycard-asker")
    token = mint_member_token(client, owner_token, member_id, ttl_days=1)
    return AgentIdentity(member_id=member_id, token=token, role_key="")


DEFAULT_OPTIONS = ({"text": "AI pick", "ai_pick": True}, {"text": "other"})


# T-91: POST /api/reply-cards answers replyCardCreateReceiptDTO — the two
# server-minted ids, the timestamp, and the attachment list the server
# resolved from the ids it was handed. The card itself is not on it.
_CARD_CREATE_RECEIPT_KEYS = {"id", "chat_message_id", "created_ts", "attachments", "hold_note", "external_link"}


def _open_card_receipt(client, asker: AgentIdentity, summary="need a call",
                       kind="decision", options=DEFAULT_OPTIONS,
                       select_mode=None) -> dict:
    """Open a card and answer the CREATE RECEIPT, shape pinned.

    Key-set equality, not key presence: asserting only that ``id`` is on the
    response would stay green if the route went back to serving the whole
    card, because a card carries an id too.
    """
    body = {"kind": kind, "summary": summary, "options": list(options),
            "linked_task": None}
    if select_mode is not None:
        body["select_mode"] = select_mode
    r = client.post(
        "/api/reply-cards",
        json=body,
        headers=_auth(asker.token),
    )
    assert r.status_code == 200, f"open card failed: {r.status_code} {r.text}"
    receipt = r.json()
    assert set(receipt) == _CARD_CREATE_RECEIPT_KEYS, receipt
    return receipt


def _open_card(client, asker: AgentIdentity, summary="need a call",
               kind="decision", options=DEFAULT_OPTIONS,
               select_mode=None) -> dict:
    """Open a card and answer the CARD, read back off the read face.

    Every claim the tests below make is about the card that now exists, and the
    create stopped serving it (T-91). Reading it back is strictly stronger than
    the echo was: the echo was assembled from the row the handler had just
    made, so it would have looked right even if nothing were stored.
    """
    receipt = _open_card_receipt(
        client, asker, summary=summary, kind=kind, options=options,
        select_mode=select_mode,
    )
    card = _get_card(client, asker.token, receipt["id"])
    assert card["chat_message_id"] == receipt["chat_message_id"], (card, receipt)
    assert card["created_ts"] == receipt["created_ts"], (card, receipt)
    assert card["attachments"] == receipt["attachments"], (card, receipt)
    return card


def _upload_png(client, token: str, filename: str) -> str:
    """Upload the test PNG through the streaming seam; answers its id."""
    r = client.post(
        f"/api/chat/attachments?filename={filename}",
        content=base64.b64decode(_PNG_B64), headers=_auth(token),
    )
    assert r.status_code == 200, r.text
    return r.json()["id"]


def _answer(client, owner_token, card_id: str, body: dict, method="POST"):
    return client.request(
        method, f"/api/reply-cards/{card_id}/answer",
        json=body, headers=_auth(owner_token),
    )


def _get_card(client, token, card_id: str) -> dict:
    r = client.get(f"/api/reply-cards/{card_id}", headers=_auth(token))
    assert r.status_code == 200, r.text
    return r.json()


def _waiting_count(client, owner_token) -> int:
    r = client.get("/api/reply-cards/count", headers=_auth(owner_token))
    assert r.status_code == 200, r.text
    return r.json()["waiting"]


# ── create: waiting + rides the chat stream ──────────────────────────────────


def test_card_opens_waiting_and_rides_the_chat_stream(client, owner_token, asker):
    card = _open_card(client, asker, summary="ship the release?")
    assert card["status"] == "waiting"
    assert card["from"] == asker.member_id
    # ai_pick — not position — is what marks the AI's recommendation.
    assert card["options"] == [{"text": "AI pick", "ai_pick": True},
                               {"text": "other", "ai_pick": False}]
    assert card["select_mode"] == "single"
    assert card["answer"] is None and card["answered_ts"] is None

    # The companion chat message exists, is FROM the asker TO the owner, and
    # both links hold: card.chat_message_id ↔ message.meta.reply_card_id.
    r = client.get(
        f"/api/chat?with={asker.member_id}&limit=-1", headers=_auth(owner_token)
    )
    assert r.status_code == 200, r.text
    msgs = {m["id"]: m for m in r.json()["messages"]}
    msg = msgs.get(card["chat_message_id"])
    assert msg, f"card's chat message missing: {card['chat_message_id']}"
    assert msg["from"] == asker.member_id and msg["to"] == "owner"
    assert msg["meta"].get("reply_card_id") == card["id"]
    assert msg["body"] == "ship the release?"


def test_create_validation_rules(client, asker):
    def post(body):
        return client.post(
            "/api/reply-cards", json=body, headers=_auth(asker.token))

    base = {"kind": "decision", "summary": "s", "options": [{"text": "a"}, {"text": "b"}],
            "linked_task": None}

    def refused(body, message):
        """400 FOR THE STATED REASON, compared IN FULL.

        linked_task is required since T-18 and its refusal is also a 400, so a
        status-only assertion here would stay green while every rule below went
        untested — drop linked_task from `base` and nothing would notice. A
        substring probe has the same hole one level down: the linked_task
        sentence names task_id and step_id, so a fragment like "options" could
        in principle match the wrong refusal. Pin the whole sentence."""
        r = post(body)
        assert r.status_code == 400, f"{r.status_code} {r.text}"
        assert r.json()["error"]["message"] == message, r.text

    refused({**base, "kind": "poll"}, "kind must be 'decision' or 'action' or 'secret'")
    refused({**base, "summary": "   "}, "summary must not be blank")
    refused({**base, "options": []}, "options must carry at least one choice")
    refused({**base, "options": [{"text": "a"}, {"text": "b"}, {"text": "c"},
                                 {"text": "d"}, {"text": "e"}]},
            "a single-select card may carry at most 4 options")
    # T-43: the cap is per select_mode, so the multi card refuses at ITS OWN
    # number — asserting only the single one would leave 20 unpinned.
    refused({**base, "select_mode": "multi",
             "options": [{"text": str(i)} for i in range(21)]},
            "a multi-select card may carry at most 20 options")
    refused({**base, "options": [{"text": "a"}, {"text": "  "}]},
            "options must not be blank")
    refused({**base, "select_mode": "many"},
            "select_mode must be 'single' or 'multi'")
    # ai_pick replaces the old positional convention, and a single-select card
    # may answer "which does the AI suggest" at most once.
    refused({**base, "options": [{"text": "a", "ai_pick": True},
                                 {"text": "b", "ai_pick": True}]},
            "a single-select card may mark at most one option ai_pick")
    # ...which is a select_mode rule, not a blanket ban: multi takes both.
    assert post({**base, "select_mode": "multi",
                 "options": [{"text": "a", "ai_pick": True},
                             {"text": "b", "ai_pick": True}]}).status_code == 200
    # four options is the inclusive cap on a single card…
    assert post({**base, "options": [{"text": "a"}, {"text": "b"}, {"text": "c"}, {"text": "d"}]}).status_code == 200
    # …and twenty is the inclusive cap on a multi one (T-43).
    assert post({**base, "select_mode": "multi",
                 "options": [{"text": str(i)} for i in range(20)]}).status_code == 200
    # missing required keys are the 422 (decode-layer) face
    assert post({"summary": "s", "options": [{"text": "a"}]}).status_code == 422
    assert post({"kind": "action", "options": [{"text": "a"}]}).status_code == 422
    assert post({"kind": "action", "summary": "s"}).status_code == 422


# ── create: question-side attachments (T-5e8a 開卡帶附件) ────────────────────


def test_card_opens_with_question_attachments(client, owner_token, asker):
    # One blob pre-uploaded through the streaming seam (the {id} ref form)…
    png = base64.b64decode(_PNG_B64)
    up = client.post(
        "/api/chat/attachments?filename=card-shot.png",
        content=png, headers=_auth(asker.token),
    )
    assert up.status_code == 200, up.text
    ref = up.json()
    # …plus one inline data_b64 item, on the SAME create.
    r = client.post(
        "/api/reply-cards",
        json={
            "kind": "decision", "summary": "see the screenshots?",
            "options": [{"text": "go"}, {"text": "hold"}], "linked_task": None,
            "attachments": [
                {"id": ref["id"]},
                {"data_b64": _PNG_B64, "filename": "inline.png",
                 "mime": "image/png"},
            ],
        },
        headers=_auth(asker.token),
    )
    assert r.status_code == 200, r.text
    # T-91: the create receipt carries the RESOLVED attachment list — the ids,
    # names and urls the server minted from what was sent — and nothing else
    # about the card. Key-set equality: only checking that `attachments` is
    # present would stay green if the whole card came back around it.
    card = r.json()
    assert set(card) == _CARD_CREATE_RECEIPT_KEYS, card
    atts = card["attachments"]
    assert len(atts) == 2, atts
    by_name = {a["filename"]: a for a in atts}
    assert set(by_name) == {"card-shot.png", "inline.png"}, atts
    assert by_name["card-shot.png"]["id"] == ref["id"], atts
    for a in atts:
        assert a["url"] == f"/api/chat/attachment/{a['id']}", a
        assert a["mime"] == "image/png" and a["is_image"] is True, a
        # The owner cockpit downloads through the shared chat blob route.
        served = client.get(a["url"], headers=_auth(owner_token))
        assert served.status_code == 200 and served.content == png

    # The full-card read serves the same refs back.
    got = _get_card(client, owner_token, card["id"])
    assert got["attachments"] == atts, got["attachments"]

    # The LIGHT list row stays light: no attachment refs ride the list.
    r = client.get("/api/reply-cards?status=waiting", headers=_auth(owner_token))
    assert r.status_code == 200, r.text
    row = next(x for x in r.json() if x["id"] == card["id"])
    assert "attachments" not in row, row

    # The member gallery (meta-stamped seam) surfaces the card's attachments.
    r = client.get(
        f"/api/chat/attachments?with={asker.member_id}",
        headers=_auth(owner_token),
    )
    assert r.status_code == 200, r.text
    gallery_ids = {e["id"] for e in r.json()}
    assert {a["id"] for a in atts} <= gallery_ids, gallery_ids


def test_card_without_attachments_serves_an_empty_array(client, owner_token, asker):
    """Both faces name the empty list; neither drops the key.

    A field that appears only sometimes forces every reader to distinguish
    "this card has no attachments" from "this server does not know about
    attachments", which are answers to two different questions. T-91 put the
    attachment list on the CREATE RECEIPT as well, so the convention is now
    asserted on both faces — and on the receipt it is asserted against the raw
    response, because that is where "the key is absent" and "the key is an
    empty list" are still two different things.
    """
    receipt = _open_card_receipt(client, asker, summary="no attachments here")
    assert "attachments" in receipt, receipt
    assert receipt["attachments"] == [], receipt
    card = _get_card(client, asker.token, receipt["id"])
    assert card["attachments"] == []


def test_card_attachment_input_validation(client, asker):
    # 🔴 linked_task is REQUIRED (T-18) and its refusal is ALSO a 400. Without it
    # in `base` every assertion below still passed while proving nothing: the
    # create was rejected at the linked_task gate and never reached a single
    # attachment rule. So each case now asserts the REASON, not just the status —
    # a 400 for the wrong reason is indistinguishable from a 400 for the right
    # one, which is the exact failure mode this whole ticket is about.
    base = {"kind": "decision", "summary": "s", "options": [{"text": "a"}],
            "linked_task": None}

    def post(atts):
        return client.post(
            "/api/reply-cards", json={**base, "attachments": atts},
            headers=_auth(asker.token))

    def refused_because(atts, needle):
        r = post(atts)
        assert r.status_code == 400, f"{r.status_code} {r.text}"
        msg = r.json()["error"]["message"]
        assert needle in msg, (
            f"refused for the wrong reason: wanted {needle!r}, got {msg!r}")
        assert "linked_task" not in msg, (
            "this case never reached the attachment rules — it was rejected at "
            f"the linked_task gate: {msg!r}")

    # unknown ref / both id+data_b64 / over the 10-item cap — all 400, each for
    # its own reason (T-5e8a).
    refused_because([{"id": "att-does-not-exist"}], "att-does-not-exist")
    refused_because([{"id": "att-x", "data_b64": _PNG_B64}],
                    "carries both id and data_b64")
    refused_because([{"data_b64": _PNG_B64}] * 11,
                    "at most 10 attachments")


# ── answer: the only close ───────────────────────────────────────────────────


def test_option_answer_closes_the_card_and_decrements_the_badge(
    client, owner_token, asker
):
    card = _open_card(client, asker)
    before = _waiting_count(client, owner_token)
    r = _answer(client, owner_token, card["id"], {"option_idxs": [0]})
    assert r.status_code == 200, r.text
    answered = r.json()
    assert answered["status"] == "answered"
    assert answered["answer"]["option_idxs"] == [0]
    assert answered["answered_ts"]
    assert _waiting_count(client, owner_token) == before - 1


def test_free_text_counter_question_also_closes_the_card(
    client, owner_token, asker
):
    """SPEC: a typed counter-question (「收件人是誰?」) IS an answer — the card
    closes; the agent asks again with a NEW card."""
    card = _open_card(client, asker, summary="send this mail?")
    r = _answer(client, owner_token, card["id"], {"text": "who is the recipient?"})
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "answered"
    assert r.json()["answer"]["option_idxs"] is None
    assert r.json()["answer"]["text"] == "who is the recipient?"


def test_answer_validation_rules(client, owner_token, asker):
    card = _open_card(client, asker)
    assert _answer(client, owner_token, card["id"], {}).status_code == 400
    assert _answer(
        client, owner_token, card["id"], {"option_idxs": [2]}
    ).status_code == 400  # two options → idx 2 out of range
    assert _answer(
        client, owner_token, card["id"], {"option_idxs": [-1]}
    ).status_code == 400
    assert _answer(
        client, owner_token, "rc-conf-missing", {"option_idxs": [0]}
    ).status_code == 404
    over = _answer(client, owner_token, card["id"],
                   {"option_idxs": [0], "reply_excerpt": "段" * 1001})
    assert over.status_code == 400
    assert over.json()["error"]["message"] == (
        "reply_excerpt is 1001 chars, over the 1000-char limit — it is refused "
        "rather than shortened; quote a shorter piece of the card"), over.text
    assert _answer(client, owner_token, card["id"],
                   {"reply_excerpt": "a quote alone"}).status_code == 400
    # the card is untouched by the refused answers
    assert _get_card(client, owner_token, card["id"])["status"] == "waiting"


MULTI_OPTIONS = ({"text": "甲"}, {"text": "乙"}, {"text": "丙"})


def test_empty_option_idxs_list_is_not_an_answer(client, owner_token, asker):
    """``option_idxs: []`` carries no decision and must be refused exactly like
    an empty body.

    Its own test because the guard changed SHAPE: the field used to be one
    nullable integer, where "absent" was the only way to carry no option. As a
    LIST, ``[]`` is present-but-empty — and a server that tested presence rather
    than length would close the card and release its task hold on a decision the
    owner never made, answering 200 with nothing wrong on the wire to see."""
    card = _open_card(client, asker, select_mode="multi", options=MULTI_OPTIONS)

    r = _answer(client, owner_token, card["id"], {"option_idxs": []})

    assert r.status_code == 400, f"{r.status_code} {r.text}"
    assert r.json()["error"]["message"] == (
        "answer must carry an option, text, or an attachment"), r.text
    after = _get_card(client, owner_token, card["id"])
    assert after["status"] == "waiting"
    assert after["answer"] is None and after["answered_ts"] is None


def test_answer_option_idxs_are_stored_deduped_and_ascending(
    client, owner_token, asker
):
    """The owner's CLICK ORDER is not part of the decision: [2,0] and [0,2] say
    the same thing and must come back off the wire identical.

    A reader that could tell them apart once read a re-ordered re-answer as a
    CHANGED one and swallowed a delivery."""
    descending = _open_card(client, asker, summary="order A",
                            select_mode="multi", options=MULTI_OPTIONS)
    ascending = _open_card(client, asker, summary="order B",
                           select_mode="multi", options=MULTI_OPTIONS)

    assert _answer(client, owner_token, descending["id"],
                   {"option_idxs": [2, 0]}).status_code == 200
    assert _answer(client, owner_token, ascending["id"],
                   {"option_idxs": [0, 2]}).status_code == 200

    a = _get_card(client, owner_token, descending["id"])["answer"]
    b = _get_card(client, owner_token, ascending["id"])["answer"]
    assert a["option_idxs"] == [0, 2], a
    assert a["option_idxs"] == b["option_idxs"]

    dup = _open_card(client, asker, summary="dupes",
                     select_mode="multi", options=MULTI_OPTIONS)
    assert _answer(client, owner_token, dup["id"],
                   {"option_idxs": [1, 1, 0]}).status_code == 200
    assert _get_card(client, owner_token, dup["id"])["answer"]["option_idxs"] == [0, 1]


def test_single_select_card_refuses_two_indices(client, owner_token, asker):
    """A single-select card takes ONE circled option. Quietly keeping the first
    of two would record a decision the owner did not make, on a card that looks
    perfectly well-formed afterwards."""
    card = _open_card(client, asker, options=MULTI_OPTIONS)  # select_mode defaults to single
    assert card["select_mode"] == "single"

    r = _answer(client, owner_token, card["id"], {"option_idxs": [0, 2]})

    assert r.status_code == 400, f"{r.status_code} {r.text}"
    assert r.json()["error"]["message"] == (
        "this card is single-select: option_idxs may carry at most one index"), r.text
    assert _get_card(client, owner_token, card["id"])["status"] == "waiting"

    # One index is fine on the same card...
    assert _answer(client, owner_token, card["id"],
                   {"option_idxs": [2]}).status_code == 200
    assert _get_card(client, owner_token, card["id"])["answer"]["option_idxs"] == [2]

    # ...and a MULTI card of the same shape takes both, so the refusal above is
    # the select_mode gate rather than a blanket ban on two indices.
    multi = _open_card(client, asker, summary="multi twin",
                       select_mode="multi", options=MULTI_OPTIONS)
    assert _answer(client, owner_token, multi["id"],
                   {"option_idxs": [0, 2]}).status_code == 200
    answered = _get_card(client, owner_token, multi["id"])
    assert answered["answer"]["option_idxs"] == [0, 2]


def test_multi_select_digest_carries_every_circled_option(
    client, owner_token, asker
):
    """The LIGHT list row is the agent-facing contract, so a multi-select answer
    must show EVERY circled option there — reporting only the first would tell
    the asker the owner chose less than it did, with nothing malformed to
    notice."""
    card = _open_card(client, asker, summary="multi digest",
                      select_mode="multi", options=MULTI_OPTIONS)
    assert _answer(client, owner_token, card["id"],
                   {"option_idxs": [2, 0]}).status_code == 200

    pane = client.get("/api/reply-cards?status=answered",
                      headers=_auth(owner_token)).json()
    row = {c["id"]: c for c in pane}[card["id"]]
    assert row["answer"]["option_idxs"] == [0, 2]
    assert row["answer"]["options"] == ["甲", "丙"]


def test_second_answer_is_refused_one_card_one_shot(client, owner_token, asker):
    card = _open_card(client, asker)
    assert _answer(client, owner_token, card["id"], {"option_idxs": [0]}).status_code == 200
    r = _answer(client, owner_token, card["id"], {"option_idxs": [1]})
    assert r.status_code == 409, f"second POST answer must 409, got {r.status_code}"
    # the stored answer did not change
    assert _get_card(client, owner_token, card["id"])["answer"]["option_idxs"] == [0]


def test_no_close_or_skip_surface_exists(client, owner_token, asker):
    """SPEC: 沒有純關閉/略過 — probed by construction: no DELETE, no close/skip
    route; the card keeps waiting."""
    card = _open_card(client, asker)
    h = _auth(owner_token)
    assert client.delete(f"/api/reply-cards/{card['id']}", headers=h).status_code == 405
    assert client.post(
        f"/api/reply-cards/{card['id']}/close", headers=h).status_code == 404
    assert client.post(
        f"/api/reply-cards/{card['id']}/skip", headers=h).status_code == 404
    assert _get_card(client, owner_token, card["id"])["status"] == "waiting"


# ── 重新決定 (re-answer) ─────────────────────────────────────────────────────


def test_reanswer_replaces_answer_and_stays_answered(client, owner_token, asker):
    card = _open_card(client, asker)
    assert _answer(client, owner_token, card["id"],
                   {"option_idxs": [0], "reply_excerpt": "  the first part \n"}).status_code == 200
    first = _get_card(client, owner_token, card["id"])
    assert first["answer"]["reply_excerpt"] == "the first part"
    r = _answer(client, owner_token, card["id"],
                {"option_idxs": [1], "text": "changed my mind"}, method="PUT")
    assert r.status_code == 200, r.text
    revised = r.json()
    assert revised["status"] == "answered"  # never reopens
    assert revised["answer"]["option_idxs"] == [1]
    assert revised["answer"]["text"] == "changed my mind"
    # the revision replaces the whole answer: quoting nothing clears the quote
    assert "reply_excerpt" not in revised["answer"], revised
    assert "reply_excerpt" not in _get_card(client, owner_token, card["id"])["answer"]
    assert revised["answered_ts"] >= first["answered_ts"]  # re-enters the 24h window
    # the badge never re-counts a revised card
    waiting_ids = {
        c["id"] for c in client.get(
            "/api/reply-cards?status=waiting", headers=_auth(owner_token)
        ).json()
    }
    assert card["id"] not in waiting_ids


def test_reanswer_requires_an_answered_card(client, owner_token, asker):
    card = _open_card(client, asker)
    r = _answer(client, owner_token, card["id"], {"option_idxs": [0]}, method="PUT")
    assert r.status_code == 409, f"PUT on a waiting card must 409, got {r.status_code}"
    assert _get_card(client, owner_token, card["id"])["status"] == "waiting"


# ── panes + badge ────────────────────────────────────────────────────────────


def test_waiting_pane_sorts_longest_waiting_first(client, owner_token, asker):
    first = _open_card(client, asker, summary="older ask")
    second = _open_card(client, asker, summary="newer ask")
    cards = client.get(
        "/api/reply-cards?status=waiting", headers=_auth(owner_token)
    ).json()
    ids = [c["id"] for c in cards]
    assert ids.index(first["id"]) < ids.index(second["id"]), (
        "waiting pane must order longest-waiting first"
    )
    assert all(c["status"] == "waiting" for c in cards)


def test_answered_pane_carries_the_decision_digest_and_skips_waiting(
    client, owner_token, asker
):
    waiting = _open_card(client, asker, summary="still waiting")
    answered = _open_card(client, asker, summary="answered ask")
    assert _answer(
        client, owner_token, answered["id"], {"option_idxs": [1]}
    ).status_code == 200
    pane = client.get(
        "/api/reply-cards?status=answered", headers=_auth(owner_token)
    ).json()
    by_id = {c["id"]: c for c in pane}
    assert answered["id"] in by_id
    row = by_id[answered["id"]]
    # The decision DIGEST (T-3f31): the picked index AND its original wording
    # ride the light row; the full option list does NOT (查看當初選項 is a
    # get_reply_card pull now).
    assert row["answer"]["option_idxs"] == [1]
    assert row["answer"]["options"] == ["other"]
    assert "options" not in row and "body" not in row
    assert waiting["id"] not in by_id
    # newest answer first
    ts = [c["answered_ts"] for c in pane]
    assert ts == sorted(ts, reverse=True)
    # unknown pane value is refused
    r = client.get("/api/reply-cards?status=closed", headers=_auth(owner_token))
    assert r.status_code == 400


def test_list_rows_are_light_title_plus_decision_only(client, owner_token, asker):
    """T-3f31 owner ruling (卡只需要 title+決策): the list wire carries the
    summary + the decision digest, NEVER the body / options full text — the
    boot-context hog was every card's full interior riding the 24h pane. The
    digest truncates a long answer text to a preview and folds attachments to
    a COUNT; the full card stays one get_reply_card away."""
    card = _open_card(client, asker, summary="light row ask")
    # Give the card a heavy interior via the create body.
    heavy = client.post(
        "/api/reply-cards",
        json={"kind": "decision", "summary": "heavy ask", "linked_task": None,
              "body": "細" * 3000, "options": [{"text": "A" * 400}, {"text": "B" * 400}]},
        headers=_auth(asker.token),
    ).json()
    long_text = "答" * 400
    assert _answer(client, owner_token, heavy["id"], {
        "option_idxs": [0], "text": long_text,
        "attachments": [{"id": _upload_png(client, owner_token, "p.png")}],
    }).status_code == 200

    waiting_pane = client.get(
        "/api/reply-cards?status=waiting", headers=_auth(owner_token)).json()
    row = {c["id"]: c for c in waiting_pane}[card["id"]]
    assert row["summary"] == "light row ask" and row["status"] == "waiting"
    assert row["answer"] is None and row["answered_ts"] is None
    for gone in ("body", "options", "chat_message_id"):
        assert gone not in row, row

    answered_pane = client.get(
        "/api/reply-cards?status=answered", headers=_auth(owner_token)).json()
    row = {c["id"]: c for c in answered_pane}[heavy["id"]]
    # body/options never ride; the answer digest is bounded.
    assert "body" not in row and "options" not in row
    assert row["answer"]["option_idxs"] == [0]
    assert row["answer"]["options"] == ["A" * 400]  # the original wording
    assert row["answer"]["text"].endswith("…")
    assert len(row["answer"]["text"]) < len(long_text)
    assert row["answer"]["attachments"] == 1  # a COUNT, not refs
    # The full interior still rides the single-card read.
    full = _get_card(client, owner_token, heavy["id"])
    assert full["body"] == "細" * 3000
    assert full["options"] == [{"text": "A" * 400, "ai_pick": False},
                               {"text": "B" * 400, "ai_pick": False}]
    assert full["answer"]["text"] == long_text
    assert full["answer"]["attachments"][0]["filename"] == "p.png"


def test_list_limit_caps_rows_after_pane_ordering(client, owner_token, asker):
    """?limit=N keeps the pane's FIRST N rows (waiting: longest-waiting first;
    answered: newest answer first); absent / non-positive = the whole pane."""
    first = _open_card(client, asker, summary="limit older")
    second = _open_card(client, asker, summary="limit newer")

    def waiting(query=""):
        r = client.get(f"/api/reply-cards?status=waiting{query}",
                       headers=_auth(owner_token))
        assert r.status_code == 200, r.text
        return [c["id"] for c in r.json()]

    everything = waiting()
    assert first["id"] in everything and second["id"] in everything
    capped = waiting("&limit=1")
    assert capped == everything[:1]
    # Non-positive = uncapped (the whole pane).
    assert waiting("&limit=0") == everything
    assert waiting("&limit=-1") == everything

    # The answered pane caps too, after its newest-answer-first order.
    assert _answer(client, owner_token, first["id"],
                   {"text": "ok"}).status_code == 200
    assert _answer(client, owner_token, second["id"],
                   {"text": "ok"}).status_code == 200
    r = client.get("/api/reply-cards?status=answered&limit=1",
                   headers=_auth(owner_token))
    assert r.status_code == 200
    pane = r.json()
    assert len(pane) == 1 and pane[0]["id"] == second["id"]


def test_badge_counts_waiting_only(client, owner_token, asker):
    before = _waiting_count(client, owner_token)
    card = _open_card(client, asker)
    assert _waiting_count(client, owner_token) == before + 1
    _answer(client, owner_token, card["id"], {"text": "ok"})
    assert _waiting_count(client, owner_token) == before


# ── the answer reaches the agent, with context ───────────────────────────────


def test_answer_reaches_the_agent_with_card_context(
    base_url, client, owner_token, asker
):
    """The agent-side loop: the asker holds its own SSE connection; the owner's
    answer fans a reply_card delta onto it; the agent refetches the card and
    gets the FULL context back — summary, the original option wording, and the
    owner's answer with attachment."""
    with SSEConnection(base_url, asker.token) as agent_sse:
        assert agent_sse.status_code == 200, agent_sse.error_body
        card = _open_card(client, asker, summary="context ride-back")
        agent_sse.wait_for_frame("reply_card")  # the create delta

        r = _answer(client, owner_token, card["id"], {
            "option_idxs": [1],
            "text": "see the screenshot",
            "attachments": [{"id": _upload_png(client, owner_token, "proof.png")}],
        })
        assert r.status_code == 200, r.text

        frame = agent_sse.wait_for_frame("reply_card")["frame"]
        assert frame["op"] == "patch"
        payload = frame["data"]["payload"]
        assert payload["id"] == card["id"]
        assert payload["from"] == asker.member_id
        assert payload["status"] == "answered"

        # the pull path: the AGENT's own token reads the full card back.
        full = _get_card(client, asker.token, card["id"])
        assert full["summary"] == "context ride-back"
        assert full["options"] == [{"text": "AI pick", "ai_pick": True},
                                   {"text": "other", "ai_pick": False}]
        assert full["answer"]["option_idxs"] == [1]
        assert full["answer"]["text"] == "see the screenshot"
        atts = full["answer"]["attachments"]
        assert len(atts) == 1 and atts[0]["filename"] == "proof.png"
        blob = client.get(atts[0]["url"], headers=_auth(asker.token))
        assert blob.status_code == 200
        assert blob.content == base64.b64decode(_PNG_B64)


def _task_with_steps(client, executor: AgentIdentity, title: str, n_steps: int):
    h = _auth(executor.token)
    r = client.post("/api/tasks", json={"title": title, "executor_member_id": executor.member_id},
                    headers=h)
    assert r.status_code == 200, r.text
    task_id = r.json()["task_id"]
    steps = [{"name": f"step {i}", "dod": "done"} for i in range(n_steps)]
    assert client.post(f"/api/tasks/{task_id}/plan", json={"steps": steps},
                       headers=h).status_code == 200
    step_ids = [s["id"] for s in client.get(f"/api/tasks/{task_id}", headers=h).json()["steps"]]
    assert client.post(f"/api/tasks/{task_id}/steps/{step_ids[0]}/status",
                       json={"status": "in_progress"}, headers=h).status_code == 200
    return task_id, step_ids


def test_card_about_another_members_task_holds_nothing_and_reaches_its_executor(
    base_url, client, owner_token, asker
):
    """A member that is not the executor names the task with about_task_id: no
    step waits, the receipt says so, and the executor's own stream receives the
    card's deltas — the answer included — naming itself as task_executor."""
    author_id = hire_member(client, owner_token, "conf-replycard-other")
    author = AgentIdentity(member_id=author_id, role_key="",
                           token=mint_member_token(client, owner_token, author_id, ttl_days=1))
    task_id, step_ids = _task_with_steps(client, asker, "conf about-task card", 1)

    with SSEConnection(base_url, asker.token) as executor_sse:
        assert executor_sse.status_code == 200, executor_sse.error_body
        r = client.post(
            "/api/reply-cards",
            json={"kind": "decision", "summary": "route?", "options": [{"text": "A"}],
                  "linked_task": None, "about_task_id": task_id},
            headers=_auth(author.token),
        )
        assert r.status_code == 200, r.text
        receipt = r.json()
        assert set(receipt) == _CARD_CREATE_RECEIPT_KEYS, receipt
        assert receipt["hold_note"] == (
            f"This card is about task '{task_id}' but holds none of its steps, so that task "
            f"keeps running and will NOT wait for this answer. When the owner answers, whoever "
            f"executes the task at that moment is told as well as you (right now '{asker.member_id}').")
        card_id = receipt["id"]

        created = executor_sse.wait_for_frame("reply_card")["frame"]["data"]["payload"]
        assert created == {"id": card_id, "from": author_id, "status": "waiting",
                           "task_executor": asker.member_id}
        task = client.get(f"/api/tasks/{task_id}", headers=_auth(owner_token)).json()
        assert task["status"] == "in_progress"
        assert task["steps"][0]["status"] == "in_progress"

        assert _answer(client, owner_token, card_id, {"option_idxs": [0]}).status_code == 200
        answered = executor_sse.wait_for_frame("reply_card")["frame"]["data"]["payload"]
        assert answered == {"id": card_id, "from": author_id, "status": "answered",
                            "task_executor": asker.member_id}

        full = _get_card(client, asker.token, card_id)
        assert full["task"]["id"] == task_id
        assert full["task_executor"] == asker.member_id


def test_a_task_waiting_externally_on_one_step_takes_a_card_on_another(
    client, owner_token, asker
):
    task_id, step_ids = _task_with_steps(client, asker, "conf external + card", 2)
    h = _auth(asker.token)
    assert client.post(f"/api/tasks/{task_id}/steps/{step_ids[0]}/status",
                       json={"status": "waiting_external", "waiting_reason": "CI"},
                       headers=h).status_code == 200
    assert client.post(f"/api/tasks/{task_id}/steps/{step_ids[1]}/status",
                       json={"status": "in_progress"}, headers=h).status_code == 200

    r = client.post(
        "/api/reply-cards",
        json={"kind": "decision", "summary": "go?", "options": [{"text": "go"}],
              "linked_task": {"task_id": task_id, "step_id": step_ids[1]}},
        headers=h,
    )
    assert r.status_code == 200, r.text
    assert r.json()["hold_note"] == ""
    task = client.get(f"/api/tasks/{task_id}", headers=_auth(owner_token)).json()
    assert task["status"] == "waiting_owner"
    assert [s["status"] for s in task["steps"]] == ["waiting_external", "waiting_owner"]


# ── expired (T-1aa4): the terminal exit that is NOT an answer ──────────────
# Not a governance-only verb any more: T-1b88 (owner 2026-08-07, card
# rc-3ff94b116970) opened it to the card's own author as well. These cases press
# it as the owner (still allowed); the per-caller matrix lives in
# test_auth_matrix.py.


def _expire(client, owner_token, card_id: str):
    return client.post(
        f"/api/reply-cards/{card_id}/expire", headers=_auth(owner_token))


def test_expire_closes_a_waiting_card_without_an_answer(
    client, owner_token, asker
):
    card = _open_card(client, asker, summary="stale ask?")
    before = _waiting_count(client, owner_token)
    r = _expire(client, owner_token, card["id"])
    assert r.status_code == 200, r.text
    expired = r.json()
    assert expired["status"] == "expired"
    assert expired["expired_ts"]
    assert expired["answer"] is None and expired["answered_ts"] is None
    assert _waiting_count(client, owner_token) == before - 1

    # The card left the waiting pane and shows on the expired pane (24h,
    # expired_ts-keyed) with NO decision digest; the count carries `expired`.
    h = _auth(owner_token)
    waiting_ids = {
        c["id"] for c in client.get(
            "/api/reply-cards?status=waiting", headers=h).json()
    }
    assert card["id"] not in waiting_ids
    expired_rows = client.get(
        "/api/reply-cards?status=expired", headers=h).json()
    row = next(c for c in expired_rows if c["id"] == card["id"])
    assert row["status"] == "expired" and row["expired_ts"]
    assert row["answer"] is None
    counts = client.get("/api/reply-cards/count", headers=h).json()
    assert counts["expired"] >= 1


def test_expire_is_terminal_no_reopen_no_answer(client, owner_token, asker):
    card = _open_card(client, asker)
    assert _expire(client, owner_token, card["id"]).status_code == 200
    # one-shot terminal: a second expire, an answer, and a re-answer all 409.
    assert _expire(client, owner_token, card["id"]).status_code == 409
    assert _answer(
        client, owner_token, card["id"], {"option_idxs": [0]}
    ).status_code == 409
    assert _answer(
        client, owner_token, card["id"], {"text": "late"}, method="PUT"
    ).status_code == 409
    got = _get_card(client, owner_token, card["id"])
    assert got["status"] == "expired" and got["answer"] is None


def test_expire_refused_on_answered_or_missing_cards(
    client, owner_token, asker
):
    card = _open_card(client, asker)
    assert _answer(client, owner_token, card["id"], {"option_idxs": [0]}).status_code == 200
    assert _expire(client, owner_token, card["id"]).status_code == 409
    assert _get_card(client, owner_token, card["id"])["status"] == "answered"
    assert _expire(client, owner_token, "rc-conf-missing").status_code == 404


def test_expiring_a_gate_card_resumes_the_task_and_step(
    client, owner_token, asker
):
    """The expire twin of the answer's server-driven 答卡→回前態: the bound
    step and task return to in_progress; the agent then advances itself."""
    h_agent = _auth(asker.token)
    r = client.post(
        "/api/tasks",
        json={"title": "conf expire gate", "executor_member_id": asker.member_id},
        headers=h_agent,
    )
    assert r.status_code == 200, r.text
    # T-91: create answers taskCreateResultDTO — the minted id, not the task.
    task_id = r.json()["task_id"]
    r = client.post(
        f"/api/tasks/{task_id}/plan",
        json={"steps": [{"name": "approve", "dod": "go", "is_gate": True}]},
        headers=h_agent,
    )
    assert r.status_code == 200, r.text
    # submit_plan answers with a bounded receipt (T-a98d); read the rows back.
    step_id = client.get(f"/api/tasks/{task_id}", headers=h_agent).json()["steps"][0]["id"]
    # Task status is DERIVED (T-9ca5): report the step in_progress so the task
    # derives in_progress — a card can only bind an in_progress task.
    assert client.post(
        f"/api/tasks/{task_id}/steps/{step_id}/status",
        json={"status": "in_progress"}, headers=h_agent,
    ).status_code == 200
    r = client.post(
        "/api/reply-cards",
        json={"kind": "decision", "summary": "go?", "options": [{"text": "go"}, {"text": "hold"}],
              "linked_task": {"task_id": task_id, "step_id": step_id}},
        headers=h_agent,
    )
    assert r.status_code == 200, r.text
    card_id = r.json()["id"]

    task = client.get(f"/api/tasks/{task_id}", headers=_auth(owner_token)).json()
    assert task["status"] == "waiting_owner"

    assert _expire(client, owner_token, card_id).status_code == 200
    task = client.get(f"/api/tasks/{task_id}", headers=_auth(owner_token)).json()
    assert task["status"] == "in_progress"
    assert task["steps"][0]["status"] == "in_progress"


def test_closing_a_task_retires_its_waiting_card(client, owner_token, asker):
    """T-4166: a card must not outlive the task it waits on. The owner
    terminates a task under a still-waiting card; the SERVER retires the card
    (expired) in the same breath, so it leaves the 等我回覆 pane instead of
    sitting there unanswerable — answering it is 409 either way (T-f571), which
    is exactly why it must not still be listed. The closed task stays closed."""
    h_agent = _auth(asker.token)
    r = client.post(
        "/api/tasks",
        json={"title": "conf orphan expire", "executor_member_id": asker.member_id},
        headers=h_agent,
    )
    assert r.status_code == 200, r.text
    # T-91: create answers taskCreateResultDTO — the minted id, not the task.
    task_id = r.json()["task_id"]
    r = client.post(
        f"/api/tasks/{task_id}/plan",
        json={"steps": [{"name": "approve", "dod": "go", "is_gate": True}]},
        headers=h_agent,
    )
    assert r.status_code == 200, r.text
    # submit_plan answers with a bounded receipt (T-a98d); read the rows back.
    step_id = client.get(f"/api/tasks/{task_id}", headers=h_agent).json()["steps"][0]["id"]
    # Task status is DERIVED (T-9ca5): lift the task to in_progress via the step
    # report so the card can bind.
    assert client.post(
        f"/api/tasks/{task_id}/steps/{step_id}/status",
        json={"status": "in_progress"}, headers=h_agent,
    ).status_code == 200
    r = client.post(
        "/api/reply-cards",
        json={"kind": "decision", "summary": "go?", "options": [{"text": "go"}],
              "linked_task": {"task_id": task_id, "step_id": step_id}},
        headers=h_agent,
    )
    assert r.status_code == 200, r.text
    card_id = r.json()["id"]
    # The owner terminates the task under the still-waiting card → orphan.
    assert client.post(
        f"/api/tasks/{task_id}/mark-terminated", headers=_auth(owner_token)
    ).status_code == 200

    # The close swept it: expired, off the waiting pane, unanswerable.
    assert _get_card(client, owner_token, card_id)["status"] == "expired"
    waiting = client.get("/api/reply-cards?status=waiting",
                         headers=_auth(owner_token)).json()
    assert card_id not in [c["id"] for c in waiting]
    r = _answer(client, owner_token, card_id, {"option_idxs": [0]})
    assert r.status_code == 409, r.text
    assert "expired" in r.json()["error"]["message"], r.text
    # A second expire is refused (terminal, no re-close) …
    assert _expire(client, owner_token, card_id).status_code == 409
    # … and the terminated task was never re-touched by the sweep.
    task = client.get(f"/api/tasks/{task_id}", headers=_auth(owner_token)).json()
    assert task["status"] == "terminated"


def test_expired_delta_reaches_the_initiating_agent(
    base_url, client, owner_token, asker
):
    """The expiry rides the same reply_card downlink as an answer: op patch,
    payload {id, from, status:"expired"} — the agent refetches and reads the
    terminal state (no answer to read)."""
    with SSEConnection(base_url, asker.token) as agent_sse:
        assert agent_sse.status_code == 200, agent_sse.error_body
        card = _open_card(client, asker, summary="expiry ride-back")
        agent_sse.wait_for_frame("reply_card")  # the create delta

        assert _expire(client, owner_token, card["id"]).status_code == 200

        frame = agent_sse.wait_for_frame("reply_card")["frame"]
        assert frame["op"] == "patch"
        payload = frame["data"]["payload"]
        assert payload["id"] == card["id"]
        assert payload["from"] == asker.member_id
        assert payload["status"] == "expired"

        full = _get_card(client, asker.token, card["id"])
        assert full["status"] == "expired" and full["expired_ts"]
        assert full["answer"] is None


# ── the named task's priority and due date, read live ────────────────────────


def _task_standing(ref: dict) -> tuple:
    return (ref["priority"], ref["due_ts"], ref["due_soon_lead_minutes"])


def _set_task(client, owner_token, task_id: str, path: str, body: dict):
    r = client.post(f"/api/tasks/{task_id}/{path}", json=body, headers=_auth(owner_token))
    assert r.status_code == 200, r.text


def _waiting_rows(client, owner_token) -> dict:
    r = client.get("/api/reply-cards?status=waiting", headers=_auth(owner_token))
    assert r.status_code == 200, r.text
    return {row["id"]: row for row in r.json()}


def test_a_card_naming_a_task_carries_the_tasks_current_priority_and_due(client, owner_token, asker):
    task_id, step_ids = _task_with_steps(client, asker, "conf card standing", 1)
    _set_task(client, owner_token, task_id, "priority", {"priority": "high"})
    _set_task(client, owner_token, task_id, "due", {"due_ts": 1800000000, "due_soon_lead_minutes": 90})
    h = _auth(asker.token)
    bound = client.post("/api/reply-cards", json={
        "kind": "decision", "summary": "bound", "options": [{"text": "A"}],
        "linked_task": {"task_id": task_id, "step_id": step_ids[0]}}, headers=h).json()["id"]
    about = client.post("/api/reply-cards", json={
        "kind": "decision", "summary": "about", "options": [{"text": "A"}],
        "linked_task": None, "about_task_id": task_id}, headers=h).json()["id"]
    plain = _open_card(client, asker, summary="names no task")["id"]

    rows = _waiting_rows(client, owner_token)
    for card_id in (bound, about):
        assert _task_standing(rows[card_id]["task"]) == ("high", 1800000000, 90), rows[card_id]
        assert _task_standing(_get_card(client, owner_token, card_id)["task"]) == ("high", 1800000000, 90)
    assert rows[plain]["task"] is None
    assert _get_card(client, owner_token, plain)["task"] is None

    _set_task(client, owner_token, task_id, "priority", {"priority": "low"})
    _set_task(client, owner_token, task_id, "due", {"due_ts": None})
    rows = _waiting_rows(client, owner_token)
    for card_id in (bound, about):
        assert _task_standing(rows[card_id]["task"]) == ("low", None, None), rows[card_id]
        assert _task_standing(_get_card(client, owner_token, card_id)["task"]) == ("low", None, None)
    for card_id in (bound, about, plain):
        assert _expire(client, owner_token, card_id).status_code == 200


# ── 稍後再看: the owner's snooze ──────────────────────────────────────────────


def _snooze(client, token, card_id: str, until):
    return client.put(f"/api/reply-cards/{card_id}/snooze",
                      json={"snoozed_until_ts": until}, headers=_auth(token))


def _counts(client, owner_token) -> dict:
    r = client.get("/api/reply-cards/count", headers=_auth(owner_token))
    assert r.status_code == 200, r.text
    return r.json()


def test_a_snoozed_card_stays_waiting_in_place_but_leaves_the_badge(client, owner_token, asker):
    task_id, step_ids = _task_with_steps(client, asker, "conf snooze task", 1)
    bound = client.post("/api/reply-cards", json={
        "kind": "decision", "summary": "bound snooze", "options": [{"text": "A"}],
        "linked_task": {"task_id": task_id, "step_id": step_ids[0]}},
        headers=_auth(asker.token)).json()["id"]
    plain = _open_card(client, asker, summary="plain snooze")["id"]
    now = int(time.time())
    before = _counts(client, owner_token)
    order_before = list(_waiting_rows(client, owner_token))

    r = _snooze(client, owner_token, bound, now + 7200)
    assert r.status_code == 200, r.text
    assert r.json() == {"id": bound, "snoozed_until_ts": now + 7200}
    assert _snooze(client, owner_token, plain, now + 3600).status_code == 200

    rows = _waiting_rows(client, owner_token)
    assert list(rows) == order_before
    assert rows[bound]["snoozed_until_ts"] == now + 7200
    assert rows[plain]["snoozed_until_ts"] == now + 3600
    assert _get_card(client, owner_token, bound)["snoozed_until_ts"] == now + 7200
    after = _counts(client, owner_token)
    assert after["waiting"] == before["waiting"] - 2
    assert after["waiting_next_change_ts"] == now + 3600
    task = client.get(f"/api/tasks/{task_id}", headers=_auth(owner_token)).json()
    assert task["status"] == "waiting_owner"
    assert task["steps"][0]["status"] == "waiting_owner"

    r = _snooze(client, owner_token, plain, None)
    assert r.status_code == 200 and r.json() == {"id": plain, "snoozed_until_ts": None}, r.text
    assert _waiting_rows(client, owner_token)[plain]["snoozed_until_ts"] is None
    assert _counts(client, owner_token)["waiting_next_change_ts"] == now + 7200

    assert _answer(client, owner_token, bound, {"option_idxs": [0]}).status_code == 200
    answered = {row["id"]: row for row in client.get(
        "/api/reply-cards?status=answered", headers=_auth(owner_token)).json()}
    assert answered[bound]["snoozed_until_ts"] is None
    assert _get_card(client, owner_token, bound)["snoozed_until_ts"] is None
    final = _counts(client, owner_token)
    assert final["waiting"] == before["waiting"] - 1
    assert final["waiting_next_change_ts"] == before["waiting_next_change_ts"]
    assert _expire(client, owner_token, plain).status_code == 200


def test_snooze_refusals(client, owner_token, asker):
    card = _open_card(client, asker, summary="snooze refusals")["id"]
    now = time.time()
    for until in (now - 60, now + 7776000 + 3600):
        r = _snooze(client, owner_token, card, until)
        assert r.status_code == 422, (until, r.text)
        assert r.json()["error"]["code"] == "validation_error"
    for body in ({}, {"snoozed_until_ts": None, "id": card}):
        r = client.put(f"/api/reply-cards/{card}/snooze", json=body, headers=_auth(owner_token))
        assert r.status_code == 422, (body, r.text)
    assert _snooze(client, asker.token, card, now + 3600).status_code == 403
    assert _snooze(client, owner_token, "rc-conf-no-such-card", now + 3600).status_code == 404
    assert _get_card(client, owner_token, card)["snoozed_until_ts"] is None

    assert _expire(client, owner_token, card).status_code == 200
    assert _snooze(client, owner_token, card, now + 3600).status_code == 409
    answered = _open_card(client, asker, summary="snooze an answered card")["id"]
    assert _answer(client, owner_token, answered, {"text": "ok"}).status_code == 200
    assert _snooze(client, owner_token, answered, None).status_code == 409


def test_the_snooze_delta_reaches_the_owner_cockpit_but_not_the_author(
    base_url, client, owner_token, asker
):
    with SSEConnection(base_url, owner_token) as cockpit, \
            SSEConnection(base_url, asker.token) as agent_sse:
        assert cockpit.status_code == 200, cockpit.error_body
        assert agent_sse.status_code == 200, agent_sse.error_body
        card = _open_card(client, asker, summary="snooze delta")["id"]
        cockpit.wait_for_frame("reply_card")
        agent_sse.wait_for_frame("reply_card")

        assert _snooze(client, owner_token, card, int(time.time()) + 3600).status_code == 200
        frame = cockpit.wait_for_frame("reply_card")["frame"]
        assert frame["op"] == "patch"
        assert frame["data"]["payload"] == {"id": card, "from": asker.member_id,
                                            "status": "waiting", "task_executor": ""}

        assert _expire(client, owner_token, card).status_code == 200
        first = agent_sse.wait_for_frame("reply_card")["frame"]["data"]["payload"]
        assert first["status"] == "expired", first


# ── secret cards ────────────────────────────────────────────────────────────

_SECRET_VALUE = "dummy-aaaaaaaaaaaa"
_REVEAL = "/api/self/secrets/reveal"


def _open_secret_card(client, asker: AgentIdentity, summary="the deploy key") -> str:
    r = client.post(
        "/api/reply-cards",
        json={"kind": "secret", "summary": summary, "body": "where it goes",
              "options": [], "linked_task": None},
        headers=_auth(asker.token),
    )
    assert r.status_code == 200, r.text
    return r.json()["id"]


def _provide(client, owner_token, card_id, value=_SECRET_VALUE):
    return client.post(f"/api/reply-cards/{card_id}/secret", json={"value": value},
                       headers=_auth(owner_token))


def _reveal(client, token, *ids):
    return client.post(_REVEAL, json={"ids": list(ids)}, headers=_auth(token))


def test_secret_card_create_rules(client, asker):
    r = client.post("/api/reply-cards",
                    json={"kind": "secret", "summary": "s", "options": [{"text": "a"}],
                          "linked_task": None},
                    headers=_auth(asker.token))
    assert r.status_code == 400 and r.json()["error"]["message"] == "a secret card must not carry options", r.text

    card = _get_card(client, asker.token, _open_secret_card(client, asker))
    assert card["kind"] == "secret"
    assert card["options"] == []
    assert card["secret"] == {"state": "waiting", "provided_ts": None, "retrieved_ts": None,
                              "expires_ts": None}


def test_other_kinds_carry_no_secret_block(client, asker):
    assert "secret" not in _open_card(client, asker)


def test_secret_card_provide_then_retrieve(client, owner_token, asker):
    card_id = _open_secret_card(client, asker)
    r = _provide(client, owner_token, card_id)
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "answered"
    assert r.json()["answer"]["text"] == ""

    card = _get_card(client, owner_token, card_id)
    assert card["status"] == "answered"
    assert card["secret"]["state"] == "provided"
    assert card["secret"]["expires_ts"] > card["secret"]["provided_ts"]

    # Every read that carries the card, and the positive control below it.
    for path in (f"/api/reply-cards/{card_id}", "/api/reply-cards?status=answered",
                 f"/api/chat?with={asker.member_id}"):
        got = client.get(path, headers=_auth(owner_token))
        assert got.status_code == 200 and card_id in got.text, got.text
        assert _SECRET_VALUE not in got.text, path
    resume = client.get("/api/resume-summary", headers=_auth(asker.token))
    assert resume.status_code == 200 and _SECRET_VALUE not in resume.text

    r = _reveal(client, asker.token, card_id)
    assert r.status_code == 200, r.text
    retrieved = _get_card(client, owner_token, card_id)["secret"]
    assert retrieved["state"] == "retrieved"
    assert retrieved["retrieved_ts"] and retrieved["expires_ts"]
    revealed = {"secrets": [{"id": card_id, "name": "the deploy key", "note": "",
                             "value": _SECRET_VALUE, "expires_ts": retrieved["expires_ts"]}]}
    assert r.json() == revealed

    r = _reveal(client, asker.token, card_id)
    assert r.status_code == 200, r.text
    assert r.json() == revealed
    assert _get_card(client, owner_token, card_id)["secret"] == retrieved


def test_secret_card_provide_refusals_never_echo_the_value(client, owner_token, asker):
    card_id = _open_secret_card(client, asker)
    over = "a" * 65537
    for body, status in (({"value": ""}, 400), ({"value": over}, 400), ({}, 422),
                         ({"value": _SECRET_VALUE, "note": "x"}, 422)):
        r = client.post(f"/api/reply-cards/{card_id}/secret", json=body, headers=_auth(owner_token))
        assert r.status_code == status, f"{body.keys()} {r.status_code}"
        assert _SECRET_VALUE not in r.text and over not in r.text
    assert _get_card(client, owner_token, card_id)["status"] == "waiting"

    assert _provide(client, asker.token, card_id).status_code == 403
    plain = _open_card(client, asker)["id"]
    assert _provide(client, owner_token, plain).status_code == 409


def test_secret_card_reveal_refusals_are_all_or_nothing(client, owner_token, asker):
    card_id = _open_secret_card(client, asker)
    assert _provide(client, owner_token, card_id).status_code == 200
    plain = _open_card(client, asker)["id"]

    r = _reveal(client, asker.token, card_id, "rc-000000000000", plain)
    assert r.status_code == 404, r.text
    assert "rc-000000000000" in r.text and plain in r.text and _SECRET_VALUE not in r.text
    assert _get_card(client, owner_token, card_id)["secret"]["retrieved_ts"] is None

    waiting = _open_secret_card(client, asker)
    r = _reveal(client, asker.token, card_id, waiting)
    assert r.status_code == 409, r.text
    assert r.json() == {"error": {"code": "conflict",
                                  "message": f"the owner has not provided a value on {waiting} yet"}}
    assert _get_card(client, owner_token, card_id)["secret"]["retrieved_ts"] is None

    assert _reveal(client, owner_token, card_id).status_code == 403
    r = _reveal(client, asker.token, "rc-NOTHEX")
    assert r.status_code == 400, r.text


def test_secret_card_answer_expire_and_reanswer(client, owner_token, asker):
    replied = _open_secret_card(client, asker)
    assert _answer(client, owner_token, replied, {"text": "which one?"}).status_code == 200
    assert _get_card(client, owner_token, replied)["secret"]["state"] == "replied"
    r = _reveal(client, asker.token, replied)
    assert r.status_code == 409, r.text
    assert r.json() == {"error": {"code": "conflict",
                                  "message": f"{replied} was answered with a message, not a value"}}
    assert _provide(client, owner_token, replied).status_code == 409
    r = client.put(f"/api/reply-cards/{replied}/answer", json={"text": "that one"},
                   headers=_auth(owner_token))
    assert r.status_code == 200, r.text

    unretrieved = _open_secret_card(client, asker)
    assert _provide(client, owner_token, unretrieved).status_code == 200
    r = client.put(f"/api/reply-cards/{unretrieved}/answer", json={"text": "x"},
                   headers=_auth(owner_token))
    assert r.status_code == 409, r.text
    r = client.post(f"/api/reply-cards/{unretrieved}/expire", headers=_auth(owner_token))
    assert r.status_code == 200 and r.json()["status"] == "expired", r.text
    r = _reveal(client, asker.token, unretrieved)
    assert r.status_code == 409, r.text
    assert set(r.json()) == {"error"} and r.json()["error"]["code"] == "conflict", r.text
    # No controlled clock over HTTP: the instant is checked for shape only.
    assert re.fullmatch(
        rf"the value of {unretrieved} was destroyed at \d{{4}}-\d\d-\d\dT\d\d:\d\d:\d\dZ",
        r.json()["error"]["message"]), r.text

    retained = _open_secret_card(client, asker)
    assert _provide(client, owner_token, retained).status_code == 200
    assert _reveal(client, asker.token, retained).status_code == 200
    r = client.post(f"/api/reply-cards/{retained}/expire", headers=_auth(asker.token))
    assert r.status_code == 200 and r.json()["status"] == "answered", r.text
    assert _get_card(client, owner_token, retained)["secret"]["expires_ts"] is None
    r = _reveal(client, asker.token, retained)
    assert r.status_code == 409, r.text
    assert set(r.json()) == {"error"} and r.json()["error"]["code"] == "conflict", r.text
    assert re.fullmatch(
        rf"the value of {retained} was destroyed at \d{{4}}-\d\d-\d\dT\d\d:\d\d:\d\dZ, "
        r"when its author expired the card",
        r.json()["error"]["message"]), r.text
    assert client.post(f"/api/reply-cards/{retained}/expire",
                       headers=_auth(asker.token)).status_code == 409


def test_secret_card_settings_refuse_out_of_range(client, owner_token):
    for field, bad in (("secret_card_unretrieved_ttl_secs", 59),
                       ("secret_card_unretrieved_ttl_secs", 2592001),
                       ("secret_card_retrieved_retention_secs", -1),
                       ("secret_card_retrieved_retention_secs", 86401)):
        r = client.patch("/api/settings", json={field: bad}, headers=_auth(owner_token))
        assert r.status_code == 422, r.text
        assert field in r.json()["error"]["message"], r.text
    got = client.get("/api/settings", headers=_auth(owner_token)).json()
    assert got["secret_card_unretrieved_ttl_secs"] == 86400
    assert got["secret_card_retrieved_retention_secs"] == 600


# ── external cards ───────────────────────────────────────────────────────────


def _set_external_base_url(client, owner_token) -> None:
    r = client.put(
        "/api/external-base-url",
        json={"base_url": "https://studio.example.com"},
        headers=_auth(owner_token),
    )
    assert r.status_code == 200, r.text


def _link_token(link: str) -> str:
    base, _, token = link.partition("/ask#")
    card_id, _, signature = token.partition(".")
    assert base == "https://studio.example.com", link
    assert card_id.startswith("rc-") and len(signature) == 32, link
    return token


def _open_external_card(client, owner_token, asker, **extra) -> tuple[str, str]:
    """An external card and the token of its link."""
    _set_external_base_url(client, owner_token)
    r = client.post(
        "/api/reply-cards",
        json={"kind": "decision", "summary": "conf external ask",
              "options": [{"text": "Monday"}, {"text": "Friday"}], "linked_task": None,
              "external": True, "external_waiting_for": "Mailed to Amy", **extra},
        headers=_auth(asker.token),
    )
    assert r.status_code == 200, r.text
    return r.json()["id"], _link_token(r.json()["external_link"])


def _answered_ts(client, bearer, card_id):
    return _get_card(client, bearer, card_id)["external"]["answered_ts"]


def _confirm_external(client, owner_token, card_id):
    """The owner confirms the outside answer as it is now."""
    return client.post(
        f"/api/reply-cards/{card_id}/external-answer/confirm",
        json={"answered_ts": _answered_ts(client, owner_token, card_id)},
        headers=_auth(owner_token),
    )


def _badge(client, owner_token) -> int:
    return client.get("/api/reply-cards/count", headers=_auth(owner_token)).json()["waiting"]


def test_external_answer_reaches_members_only_once_confirmed(client, owner_token, asker):
    _set_external_base_url(client, owner_token)
    waiting = _badge(client, owner_token)
    card_id, token = _open_external_card(client, owner_token, asker)
    assert _badge(client, owner_token) == waiting

    other = hire_member(client, owner_token, "conf-external-bystander")
    bystander = mint_member_token(client, owner_token, other, ttl_days=1)
    link = f"https://studio.example.com/ask#{token}"
    for reader, want in ((owner_token, link), (asker.token, link), (bystander, None)):
        assert _get_card(client, reader, card_id)["external"] == {
            "link": want, "answered_ts": None, "external_waiting_for": "Mailed to Amy",
            "external_allow_attachments": False,
        }

    seen = client.get(f"/api/external-cards/{token}")
    assert seen.status_code == 200 and seen.json()["state"] == "open", seen.text
    assert "Amy" not in seen.text and asker.member_id not in seen.text

    said = "do as I say"
    r = client.post(f"/api/external-cards/{token}/answer", json={"text": said})
    assert r.status_code == 200 and r.json()["state"] == "review", r.text
    assert r.json()["external_answer"] == client.get(f"/api/external-cards/{token}").json()["external_answer"]
    assert client.post(
        f"/api/external-cards/{token}/answer", json={"text": "again"}
    ).status_code == 409
    assert _badge(client, owner_token) == waiting + 1
    assert _get_card(client, owner_token, card_id)["external_answer"]["text"] == said
    for reader in (asker.token, bystander):
        card = _get_card(client, reader, card_id)
        assert card["status"] == "waiting" and "external_answer" not in card, card
        assert card["external"]["answered_ts"], card
        assert said not in client.get("/api/reply-cards", headers=_auth(reader)).text

    r = _confirm_external(client, owner_token, card_id)
    assert r.status_code == 200, r.text
    card = _get_card(client, asker.token, card_id)
    assert card["status"] == "answered" and card["answer"] is None, card
    assert card["external_answer"]["text"] == said and card["external_answer"]["notice"], card
    assert "notice" not in card["external"], card
    shown = client.get(f"/api/external-cards/{token}").json()
    assert shown["state"] == "handled" and shown["external_answer"]["text"] == said, shown

    r = client.put(
        f"/api/reply-cards/{card_id}/answer", json={"text": "Monday"}, headers=_auth(owner_token)
    )
    assert r.status_code == 200, r.text
    card = _get_card(client, asker.token, card_id)
    assert card["answer"]["text"] == "Monday" and "external_answer" not in card, card
    assert "Owner's own answer" in card["external"]["notice"], card
    assert "That person had answered too, and the Owner did not use it." in card["external"]["notice"], card
    assert card["external"]["owner_answered_instead"] is True and card["external"]["answered_ts"] is None, card
    for path in (f"/api/reply-cards/{card_id}", "/api/reply-cards?status=answered"):
        assert said not in client.get(path, headers=_auth(asker.token)).text
    assert "external_answer" not in _get_card(client, owner_token, card_id)
    decided = client.get(f"/api/external-cards/{token}").json()
    assert decided == {**shown, "state": "replaced", "external_answer": None}, decided


def test_the_owner_adds_to_the_outside_answer_he_confirms(client, owner_token, asker):
    card_id, token = _open_external_card(client, owner_token, asker)
    said = "Friday, for twelve of us"
    r = client.post(f"/api/external-cards/{token}/answer", json={"option_idxs": [1], "text": said})
    assert r.status_code == 200, r.text
    file_id = _upload_png(client, owner_token, "seats.png")

    def confirm(**addition):
        body = {"answered_ts": _answered_ts(client, owner_token, card_id), **addition}
        return client.post(
            f"/api/reply-cards/{card_id}/external-answer/confirm", json=body, headers=_auth(owner_token)
        )

    assert confirm(reply_excerpt="ask").status_code == 400
    assert confirm(text="x", attachments=[{"id": "att-none"}]).status_code == 400
    assert confirm(text="x", option_idxs=[0]).status_code == 422
    assert _get_card(client, asker.token, card_id)["status"] == "waiting"

    r = confirm(text="10 chairs at most", reply_excerpt="ask", attachments=[{"id": file_id}])
    assert r.status_code == 200 and r.json()["answer"]["text"] == "10 chairs at most", r.text
    card = _get_card(client, asker.token, card_id)
    answer = card["answer"]
    assert answer["option_idxs"] is None and answer["reply_excerpt"] == "ask", card
    assert answer["text"] == "10 chairs at most" and [a["id"] for a in answer["attachments"]] == [file_id], card
    assert card["external_answer"]["text"] == said and card["external_answer"]["option_idxs"] == [1], card
    assert card["external"]["owner_added"] is True, card
    assert card["external"]["notice"] == (
        "The Owner confirmed the external person's answer and added this. "
        "Follow both; where they differ, follow what the Owner added."
    ), card
    r = client.get(f"/api/chat/attachment/{file_id}", headers=_auth(asker.token))
    assert r.status_code == 200 and r.content == base64.b64decode(_PNG_B64)
    seen = client.get(f"/api/external-cards/{token}")
    assert seen.json()["state"] == "handled" and "chairs" not in seen.text, seen.text


def test_the_owner_sees_an_outside_secret_only_until_confirming_it(client, owner_token, asker):
    card_id, token = _open_external_card(client, owner_token, asker, kind="secret", options=[])

    def look(bearer: str = owner_token):
        return client.post(
            f"/api/reply-cards/{card_id}/external-answer/secret/reveal", headers=_auth(bearer)
        )

    assert look().status_code == 409
    r = client.post(f"/api/external-cards/{token}/secret", json={"value": _SECRET_VALUE})
    assert r.status_code == 200, r.text
    before = _get_card(client, owner_token, card_id)
    r = _reveal(client, asker.token, card_id)
    assert r.status_code == 409, r.text
    assert r.json() == {"error": {"code": "conflict",
                                  "message": f"no value on {card_id} has been confirmed by the owner yet"}}
    r = look()
    assert r.status_code == 200 and r.json() == {"value": _SECRET_VALUE}, r.text
    assert r.headers["cache-control"] == "no-store"
    assert _get_card(client, owner_token, card_id) == before
    r = look(asker.token)
    assert r.status_code == 403 and _SECRET_VALUE not in r.text, r.text

    r = _confirm_external(client, owner_token, card_id)
    assert r.status_code == 200, r.text
    r = look()
    assert r.status_code == 409 and _SECRET_VALUE not in r.text, r.text


def test_an_outside_answer_is_replaced_until_the_owner_confirms_the_version_he_read(client, owner_token, asker):
    card_id, token = _open_external_card(client, owner_token, asker)
    path = f"/api/external-cards/{token}/answer"
    assert client.post(path, json={"text": "x", "replaces": 5}).status_code == 409
    r = client.post(path, json={"option_idxs": [0], "text": "from January"})
    assert r.status_code == 200, r.text
    first = r.json()["external_answer"]["answered_ts"]

    def told():
        """What the asker reads; all that may change under review is the time."""
        card = _get_card(client, asker.token, card_id)
        assert card["external"].pop("answered_ts"), card
        return card

    before = told()

    assert client.post(path, json={"text": "Friday"}).status_code == 409
    r = client.post(path, json={"text": "Friday", "replaces": first})
    assert r.status_code == 200, r.text
    second = r.json()["external_answer"]
    assert second["answered_ts"] > first and second["option_idxs"] is None and second["text"] == "Friday", second
    assert client.post(path, json={"text": "x", "replaces": first}).status_code == 409
    seen = client.get(f"/api/external-cards/{token}").json()
    assert seen["state"] == "review" and seen["external_answer"] == second, seen
    assert _get_card(client, owner_token, card_id)["external_answer"]["text"] == "Friday"
    assert told() == before

    confirm = f"/api/reply-cards/{card_id}/external-answer/confirm"
    assert client.post(confirm, headers=_auth(owner_token)).status_code == 422
    r = client.post(confirm, json={"answered_ts": first}, headers=_auth(owner_token))
    assert r.status_code == 409, r.text
    assert told() == before
    assert _confirm_external(client, owner_token, card_id).status_code == 200
    card = _get_card(client, asker.token, card_id)
    assert card["external_answer"]["text"] == "Friday"
    assert card["external"]["answered_ts"] == second["answered_ts"], card
    r = client.post(path, json={"text": "x", "replaces": second["answered_ts"]})
    assert r.status_code == 409, r.text


def test_a_replaced_outside_answer_keeps_only_the_files_it_names(client, owner_token, asker):
    card_id, token = _open_external_card(client, owner_token, asker, external_allow_attachments=True)
    path = f"/api/external-cards/{token}/answer"

    def send(answer: dict, *files):
        return client.post(path, files=[
            ("answer", (None, json.dumps(answer))), *(("files", (name, b"x")) for name in files)
        ])

    r = send({}, "a.txt", "b.txt")
    assert r.status_code == 200, r.text
    first = r.json()["external_answer"]
    assert first["attachments"] == [
        {"filename": "a.txt", "size_bytes": 1}, {"filename": "b.txt", "size_bytes": 1}
    ], first
    stored = _get_card(client, owner_token, card_id)["external_answer"]["attachments"]
    dropped, kept = (a["id"] for a in stored)
    replaces = {"replaces": first["answered_ts"]}
    assert send({**replaces, "keep_attachment_idxs": [2]}, "c.txt").status_code == 400
    assert send({**replaces, "keep_attachment_idxs": [1]}, *["c.txt"] * 5).status_code == 400
    r = send({**replaces, "keep_attachment_idxs": [1]}, "c.txt")
    assert r.status_code == 200, r.text
    assert [a["filename"] for a in r.json()["external_answer"]["attachments"]] == ["b.txt", "c.txt"], r.text
    for att_id, want in ((dropped, 404), (kept, 200)):
        r = client.get(f"/api/chat/attachment/{att_id}", headers=_auth(owner_token))
        assert r.status_code == want, r.text


def test_an_outside_secret_and_a_message_take_each_others_place(client, owner_token, asker):
    card_id, token = _open_external_card(client, owner_token, asker, kind="secret", options=[])
    reveal = f"/api/reply-cards/{card_id}/external-answer/secret/reveal"
    r = client.post(f"/api/external-cards/{token}/secret", json={"value": "dummy-first"})
    assert r.status_code == 200, r.text
    replaces = {"replaces": r.json()["external_answer"]["answered_ts"]}
    assert client.post(f"/api/external-cards/{token}/secret", json={"value": "dummy-x"}).status_code == 409
    r = client.post(f"/api/external-cards/{token}/answer", json={"text": "ask Bo", **replaces})
    assert r.status_code == 200, r.text
    assert client.post(reveal, headers=_auth(owner_token)).status_code == 409
    replaces = {"replaces": r.json()["external_answer"]["answered_ts"]}
    r = client.post(f"/api/external-cards/{token}/secret", json={"value": _SECRET_VALUE, **replaces})
    assert r.status_code == 200 and _SECRET_VALUE not in r.text, r.text
    assert r.json()["external_answer"]["text"] == ""
    r = client.post(reveal, headers=_auth(owner_token))
    assert r.status_code == 200 and r.json() == {"value": _SECRET_VALUE}, r.text


def test_a_card_the_owner_answers_first_still_shows_its_question_outside(client, owner_token, asker):
    card_id, token = _open_external_card(client, owner_token, asker)
    before = client.get(f"/api/external-cards/{token}").json()
    assert before["state"] == "open" and before["summary"], before
    r = client.post(
        f"/api/reply-cards/{card_id}/answer", json={"text": "Monday"}, headers=_auth(owner_token)
    )
    assert r.status_code == 200, r.text
    assert client.get(f"/api/external-cards/{token}").json() == {**before, "state": "taken"}
    r = client.post(f"/api/external-cards/{token}/answer", json={"option_idxs": [0]})
    assert r.status_code == 409, r.text
    assert r.json()["error"]["message"] == "someone has already answered this question", r.text


def test_whom_an_external_card_waits_for_changes_before_and_after_the_card_is_settled(client, owner_token, asker):
    card_id, token = _open_external_card(client, owner_token, asker)
    path = f"/api/reply-cards/{card_id}/external"

    def change(body: dict, bearer: str = asker.token) -> int:
        return client.patch(path, json=body, headers=_auth(bearer)).status_code

    def waiting_for() -> str:
        return _get_card(client, asker.token, card_id)["external"]["external_waiting_for"]

    other = hire_member(client, owner_token, "conf-external-waiting")
    assert change({"waiting_for": "x"}, mint_member_token(client, owner_token, other, ttl_days=1)) == 403
    assert change({}) == 400
    assert change({"waiting_for": " ", "allow_attachments": True}) == 400
    assert waiting_for() == "Mailed to Amy"
    assert change({"waiting_for": "Line one\nline two"}) == 200
    assert waiting_for() == "Line one line two"
    assert change({"waiting_for": "Bo"}, owner_token) == 200
    assert waiting_for() == "Bo"
    assert change({"waiting_for": " \n "}, owner_token) == 400
    assert waiting_for() == "Bo"
    r = client.post(f"/api/external-cards/{token}/answer", json={"option_idxs": [0]})
    assert r.status_code == 200, r.text
    assert change({"waiting_for": "Under review"}) == 200
    assert waiting_for() == "Under review"
    r = _confirm_external(client, owner_token, card_id)
    assert r.status_code == 200, r.text
    assert change({"waiting_for": "Answered on Friday"}) == 200
    assert waiting_for() == "Answered on Friday"


def test_files_from_outside_reach_members_only_once_confirmed(client, owner_token, asker):
    card_id, token = _open_external_card(client, owner_token, asker)

    def limits():
        return client.get(f"/api/external-cards/{token}").json()["attachment_limits"]

    def allow(value: bool) -> int:
        return client.patch(
            f"/api/reply-cards/{card_id}/external", json={"allow_attachments": value}, headers=_auth(asker.token)
        ).status_code

    def send(*files):
        return client.post(
            f"/api/external-cards/{token}/answer",
            files=[("answer", (None, "{}")), *(("files", (name, content)) for name, content in files)],
        )

    assert limits() is None
    assert send(("plan.pdf", b"x")).status_code == 409
    assert allow(True) == 200
    assert limits() == {"max_count": 5, "max_bytes": 20 * 1024 * 1024}
    assert send(*[(f"{n}.txt", b"x") for n in range(6)]).status_code == 400
    assert send().status_code == 400
    r = send(("floor-plan.pdf", b"x"), ("notes.txt", b"hello"))
    assert r.status_code == 200 and r.json()["state"] == "review", r.text
    assert allow(False) == 200
    assert limits() is None
    seen = client.get(f"/api/external-cards/{token}").json()["external_answer"]["attachments"]
    assert [(a["filename"], a["size_bytes"]) for a in seen] == [("floor-plan.pdf", 1), ("notes.txt", 5)], seen

    read = _get_card(client, owner_token, card_id)["external_answer"]["attachments"]
    assert [a["filename"] for a in read] == ["floor-plan.pdf", "notes.txt"], read
    for path in (f"/api/reply-cards/{card_id}", "/api/reply-cards"):
        body = client.get(path, headers=_auth(asker.token)).text
        assert "floor-plan" not in body and read[0]["id"] not in body, body

    r = _confirm_external(client, owner_token, card_id)
    assert r.status_code == 200, r.text
    assert _get_card(client, asker.token, card_id)["external_answer"]["attachments"] == read
    r = client.get(f"/api/chat/attachment/{read[1]['id']}", headers=_auth(asker.token))
    assert r.status_code == 200 and r.content == b"hello", r.text


def test_the_external_look_follows_the_setting(client, owner_token, asker):
    _, token = _open_external_card(client, owner_token, asker)
    look = client.get(f"/api/external-cards/{token}").json()["look"]
    assert set(look) == {"theme", "schedule", "seasonal", "custom_themes"}, look

    def choose(value: str) -> int:
        return client.patch(
            "/api/settings", json={"external_card_look": value}, headers=_auth(owner_token)
        ).status_code

    assert choose("neon") == 422
    assert choose("pastel") == 200
    try:
        assert client.get(f"/api/external-cards/{token}").json()["look"] is None
        assert client.get(f"/api/external-cards/{token}/backgrounds/0").status_code == 404
    finally:
        assert choose("theme") == 200
    assert client.get(f"/api/external-cards/{token}").json()["look"] == look


def test_an_external_link_ends_with_its_card(client, owner_token, asker):
    card_id, token = _open_external_card(client, owner_token, asker)
    path = f"/api/reply-cards/{card_id}/external"
    assert client.delete(path, headers=_auth(owner_token)).status_code == 200
    assert client.get(f"/api/external-cards/{token}").status_code == 404
    assert client.post(path, json={}, headers=_auth(owner_token)).status_code == 400
    r = client.post(path, json={"waiting_for": "Amy"}, headers=_auth(owner_token))
    assert r.status_code == 200, r.text
    assert _link_token(r.json()["link"]) == token
    assert client.get(f"/api/external-cards/{token}").json()["state"] == "open"
    r = client.post(f"/api/reply-cards/{card_id}/expire", headers=_auth(asker.token))
    assert r.status_code == 200, r.text
    assert client.get(f"/api/external-cards/{token}").json()["state"] == "closed"


def test_after_the_answer_only_the_link_can_be_stopped(client, owner_token, asker):
    card_id, token = _open_external_card(client, owner_token, asker)
    link_path = f"/api/reply-cards/{card_id}/external-link"
    assert client.delete(link_path, headers=_auth(owner_token)).status_code == 409
    r = client.post(f"/api/external-cards/{token}/answer", json={"text": "Friday"})
    assert r.status_code == 200, r.text
    r = client.delete(f"/api/reply-cards/{card_id}/external", headers=_auth(owner_token))
    assert r.status_code == 409, r.text
    r = client.delete(link_path, headers=_auth(owner_token))
    assert r.status_code == 200 and r.json()["status"] == "waiting", r.text
    assert client.get(f"/api/external-cards/{token}").status_code == 404
    card = _get_card(client, owner_token, card_id)
    assert card["external"]["link"] is None and card["external_answer"]["text"] == "Friday", card
    r = _confirm_external(client, owner_token, card_id)
    assert r.status_code == 200, r.text
    assert _get_card(client, asker.token, card_id)["external_answer"]["text"] == "Friday"


def test_refusals_of_whom_an_external_card_waits_for(client, owner_token, asker):
    _set_external_base_url(client, owner_token)
    for body in (
        {"external_waiting_for": "Mailed to Amy"},
        {"external_allow_attachments": True},
        {"external": True, "external_waiting_for": "a" * 201},
        {"external": True},
        {"external": True, "external_waiting_for": " \n "},
    ):
        r = client.post(
            "/api/reply-cards",
            json={"kind": "decision", "summary": "s", "options": [{"text": "a"}],
                  "linked_task": None, **body},
            headers=_auth(asker.token),
        )
        assert r.status_code == 400, r.text
