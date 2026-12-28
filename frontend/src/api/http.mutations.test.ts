// Pins the mutation-side WIRE contracts of the real-backend adapter that the
// openapi-fetch migration was required to keep shape-identical:
//
//   1. PATCH semantics — patchMember/createRole: an UNSUPPLIED field must NOT
//      ride the body at all (not as null, not as undefined — the server would
//      reject / misread a null). Only supplied fields appear in the JSON.
//   2. activateMember body — always a PRESENT object (MemberActivateDTO):
//      `{}` is the honest "no machine override"; with a machineId it binds
//      `{machine_id}`.
//   3. deleteRole error contract — a 409 (member online) rejects with an
//      ApiError (api/errors.ts) carrying the unified error envelope
//      (`.status`/`.code`/`.serverMessage`); SettingsPage's isHttpStatus(e, 409)
//      branches on `.status` to surface 「有成員在線上，無法刪除」. The message
//      keeps the historical `http 409 for DELETE /api/roles/<key>` format.
//
// openapi-fetch drives a real `Request` through global fetch, so the stub
// returns real `new Response(...)` objects (fresh per call — a body is
// one-shot).

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { httpApi } from "./http";
import { ApiError } from "./errors";
import { codeForStatus } from "./errorCodes";
import { watchSecretValue } from "../test/secretValueWatch";

/** Still the shape `POST /api/roles` answers under `member` — that route was not
 * part of T-91 and still hands back the roster row it just created. */
const WIRE_MEMBER = {
  id: "m-1",
  name: "Mira",
  role: "assistant",
  online: false,
  presence: "offline",
  status: "active",
};

/** The DEFAULT answer for the writes under test here. Since T-91 patchMember and
 * activateMember are answered by a receipt, not a MemberDTO, and a stub that
 * kept handing back the whole row would be a wire the server no longer sends —
 * the one thing this file's `?? false` neighbours (http.pending-response.test)
 * would never catch, because everything here asserts the REQUEST. */
const WIRE_RECEIPT = { id: "m-1" };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const fetchMock = vi.fn(async () => jsonResponse(WIRE_RECEIPT));

async function lastRequest(): Promise<{
  url: string;
  method: string;
  body: string | undefined;
}> {
  const calls = fetchMock.mock.calls as unknown as [Request][];
  const req = calls[calls.length - 1][0];
  const u = new URL(req.url);
  const text = await req.clone().text();
  return {
    url: u.pathname + u.search,
    method: req.method,
    body: text || undefined,
  };
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => jsonResponse(WIRE_RECEIPT));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("httpApi · PATCH bodies carry ONLY the supplied fields", () => {
  it("patchMember {name} sends {name} — no model/effort keys, no nulls", async () => {
    await httpApi.patchMember("m-1", { name: "Ada" });
    const { url, method, body } = await lastRequest();
    expect(url).toBe("/api/members/m-1");
    expect(method).toBe("PATCH");
    expect(JSON.parse(String(body))).toEqual({ name: "Ada" });
  });

  it("patchMember {model, effort} leaves name off the body", async () => {
    await httpApi.patchMember("m-1", { model: "opus", effort: "high" });
    const { body } = await lastRequest();
    expect(JSON.parse(String(body))).toEqual({ model: "opus", effort: "high" });
  });

  it("createRole {name} sends {name} only — member_name/model/effort absent", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({
        role: { key: "r-1", name: "QA", definition_md: "", is_default: false },
        member: WIRE_MEMBER,
      })
    );
    await httpApi.createRole({ name: "QA" });
    const { url, method, body } = await lastRequest();
    expect(url).toBe("/api/roles");
    expect(method).toBe("POST");
    expect(JSON.parse(String(body))).toEqual({ name: "QA" });
  });

  it("patchServerSettings {displaySeasonalTheme: false} sends {display_seasonal_theme: false} only", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({ owner_token_ttl: 86400, agent_token_ttl: 604800, display_seasonal_theme: false })
    );
    const s = await httpApi.patchServerSettings({ displaySeasonalTheme: false });
    const { url, method, body } = await lastRequest();
    expect(url).toBe("/api/settings");
    expect(method).toBe("PATCH");
    expect(JSON.parse(String(body))).toEqual({ display_seasonal_theme: false });
    expect(s.displaySeasonalTheme).toBe(false);
  });

  it("patchServerSettings {logKeepDays: 7} sends {log_keep_days: 7} only", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({ owner_token_ttl: 86400, agent_token_ttl: 604800, log_keep_days: 7 })
    );
    const s = await httpApi.patchServerSettings({ logKeepDays: 7 });
    const { url, method, body } = await lastRequest();
    expect(url).toBe("/api/settings");
    expect(method).toBe("PATCH");
    expect(JSON.parse(String(body))).toEqual({ log_keep_days: 7 });
    expect(s.logKeepDays).toBe(7);
  });

  it("patchServerSettings {updaterAnnounceFeatures: false} sends {updater_announce_features: false} only", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({ owner_token_ttl: 86400, agent_token_ttl: 604800, updater_announce_features: false })
    );
    const s = await httpApi.patchServerSettings({ updaterAnnounceFeatures: false });
    const { url, method, body } = await lastRequest();
    expect(url).toBe("/api/settings");
    expect(method).toBe("PATCH");
    expect(JSON.parse(String(body))).toEqual({ updater_announce_features: false });
    expect(s.updaterAnnounceFeatures).toBe(false);
  });

  it("patchServerSettings {backupIntervalSecs: 21600} sends {backup_interval_secs: 21600} only", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({ owner_token_ttl: 86400, agent_token_ttl: 604800, backup_interval_secs: 21600 })
    );
    const s = await httpApi.patchServerSettings({ backupIntervalSecs: 21600 });
    const { url, method, body } = await lastRequest();
    expect(url).toBe("/api/settings");
    expect(method).toBe("PATCH");
    expect(JSON.parse(String(body))).toEqual({ backup_interval_secs: 21600 });
    expect(s.backupIntervalSecs).toBe(21600);
  });
});

describe("httpApi · secret reply cards", () => {
  it("provideReplyCardSecret posts the value and nothing else, and maps the receipt", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({
        id: "rc-1", status: "answered", answered_ts: 50, expired_ts: null,
        answer: { option_idxs: null, text: "", attachments: [] }, task_id: "", step_id: "",
      })
    );
    const placesHoldingValue = watchSecretValue("dummy-aaaaaaaaaaaa");
    const receipt = await httpApi.provideReplyCardSecret("rc-1", "dummy-aaaaaaaaaaaa");
    expect(placesHoldingValue()).toEqual([]);
    vi.restoreAllMocks();
    const { url, method, body } = await lastRequest();
    expect(url).toBe("/api/reply-cards/rc-1/secret");
    expect(method).toBe("POST");
    expect(JSON.parse(String(body))).toEqual({ value: "dummy-aaaaaaaaaaaa" });
    expect(receipt).toEqual({
      id: "rc-1", status: "answered", answeredTs: 50, expiredTs: null,
      answer: { optionIdxs: null, text: "", attachments: [] },
    });
  });

  it("patchServerSettings sends the two durations under their wire names", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({
        owner_token_ttl: 86400, agent_token_ttl: 604800,
        secret_card_unretrieved_ttl_secs: 120, secret_card_retrieved_retention_secs: 0,
      })
    );
    const s = await httpApi.patchServerSettings({
      secretCardUnretrievedTtlSecs: 120,
      secretCardRetrievedRetentionSecs: 0,
    });
    const { body } = await lastRequest();
    expect(JSON.parse(String(body))).toEqual({
      secret_card_unretrieved_ttl_secs: 120,
      secret_card_retrieved_retention_secs: 0,
    });
    expect(s.secretCardUnretrievedTtlSecs).toBe(120);
    expect(s.secretCardRetrievedRetentionSecs).toBe(0);
  });
});

describe("httpApi · theme schedule wire shape", () => {
  it("patchServerSettings {displayThemeSchedule} sends {display_theme_schedule} only, and [] as []", async () => {
    const schedule = [
      { start: "07:00", theme: "office-light" },
      { start: "19:00", theme: "dusk" },
    ];
    fetchMock.mockImplementation(async () =>
      jsonResponse({ owner_token_ttl: 86400, agent_token_ttl: 604800, display_theme_schedule: schedule })
    );
    const s = await httpApi.patchServerSettings({ displayThemeSchedule: schedule });
    expect(JSON.parse(String((await lastRequest()).body))).toEqual({ display_theme_schedule: schedule });
    expect(s.displayThemeSchedule).toEqual(schedule);

    await httpApi.patchServerSettings({ displayThemeSchedule: [] });
    expect(JSON.parse(String((await lastRequest()).body))).toEqual({ display_theme_schedule: [] });
  });

  it("deleteTheme carries the schedule the server left, and nothing when an older server sends none", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({
        id: "dusk",
        deleted: true,
        display_theme_reset: false,
        display_theme_schedule: [
          { start: "07:00", theme: "office-light" },
          { start: "19:00", theme: "office" },
        ],
      })
    );
    expect(await httpApi.deleteTheme("dusk")).toEqual({
      id: "dusk",
      deleted: true,
      displayThemeReset: false,
      displayThemeSchedule: [
        { start: "07:00", theme: "office-light" },
        { start: "19:00", theme: "office" },
      ],
    });

    fetchMock.mockImplementation(async () =>
      jsonResponse({ id: "dusk", deleted: true, display_theme_reset: false })
    );
    expect(await httpApi.deleteTheme("dusk")).toEqual({
      id: "dusk",
      deleted: true,
      displayThemeReset: false,
    });
  });
});

describe("httpApi · activateMember body (MemberActivateDTO)", () => {
  it("sends the honest {} when no machineId is given", async () => {
    await httpApi.activateMember("m-1");
    const { url, method, body } = await lastRequest();
    expect(url).toBe("/api/members/m-1/activate");
    expect(method).toBe("POST");
    expect(JSON.parse(String(body))).toEqual({});
  });

  it("binds {machine_id} when a machineId is given", async () => {
    await httpApi.activateMember("m-1", "mach-9");
    const { body } = await lastRequest();
    expect(JSON.parse(String(body))).toEqual({ machine_id: "mach-9" });
  });
});

describe("httpApi · owner avatar mutations", () => {
  it("PUT sends the File bytes raw with source metadata in the query", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({
        member_id: "m-1",
        avatar_url: "/api/chat/attachment/ava-1",
        mime: "image/png",
        filename: "臉.png",
      })
    );
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const file = new File([bytes], "臉.png", { type: "image/png" });

    await expect(httpApi.updateMemberAvatar("m-1", file)).resolves.toBe(
      "/api/chat/attachment/ava-1"
    );

    const calls = fetchMock.mock.calls as unknown as [Request][];
    const req = calls[calls.length - 1][0];
    const url = new URL(req.url);
    expect(req.method).toBe("PUT");
    expect(url.pathname).toBe("/api/members/m-1/avatar");
    expect(url.searchParams.get("filename")).toBe("臉.png");
    expect(url.searchParams.get("mime")).toBe("image/png");
    expect(req.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(new Uint8Array(await req.clone().arrayBuffer())).toEqual(bytes);
    expect(url.searchParams.has("state")).toBe(false);
  });

  it("PUT and DELETE name the activity state when one is given", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({ member_id: "m-1", avatar_url: "/api/chat/attachment/ava-2", state: "busy" })
    );
    const file = new File([new Uint8Array([0x47, 0x49, 0x46])], "wave.gif", { type: "image/gif" });

    await expect(httpApi.updateMemberAvatar("m-1", file, "busy")).resolves.toBe(
      "/api/chat/attachment/ava-2"
    );
    const calls = fetchMock.mock.calls as unknown as [Request][];
    const put = new URL(calls[calls.length - 1][0].url);
    expect(put.pathname).toBe("/api/members/m-1/avatar");
    expect(put.searchParams.get("state")).toBe("busy");

    await httpApi.removeMemberAvatar("m-1", "waiting");
    const { url, method } = await lastRequest();
    expect(url).toBe("/api/members/m-1/avatar?state=waiting");
    expect(method).toBe("DELETE");
  });

  it("DELETE uses the same stable member id and sends no body", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({
        member_id: "m-1",
        avatar_url: null,
        mime: "",
        filename: "",
      })
    );
    await httpApi.removeMemberAvatar("m-1");
    const { url, method, body } = await lastRequest();
    expect(url).toBe("/api/members/m-1/avatar");
    expect(method).toBe("DELETE");
    expect(body).toBeUndefined();
  });

  it("the owner's own avatar PUTs the File bytes raw to /api/owner/avatar with source metadata, and DELETE sends no body", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({ avatar_url: "/api/chat/attachment/ava-9", mime: "image/png", filename: "me.png" })
    );
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

    await expect(httpApi.updateOwnerAvatar(new File([bytes], "me.png", { type: "image/png" }))).resolves.toBe(
      "/api/chat/attachment/ava-9"
    );
    const calls = fetchMock.mock.calls as unknown as [Request][];
    const req = calls[calls.length - 1][0];
    const url = new URL(req.url);
    expect([req.method, url.pathname, url.searchParams.get("filename"), url.searchParams.get("mime")]).toEqual([
      "PUT", "/api/owner/avatar", "me.png", "image/png",
    ]);
    expect(req.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(new Uint8Array(await req.clone().arrayBuffer())).toEqual(bytes);

    fetchMock.mockImplementation(async () => jsonResponse({ avatar_url: "" }));
    await httpApi.removeOwnerAvatar();
    const { url: deleted, method, body } = await lastRequest();
    expect([deleted, method, body]).toEqual(["/api/owner/avatar", "DELETE", undefined]);
  });
});

describe("httpApi · perf-light query contracts (T-2b9d/cf91/ec2c)", () => {
  it("listChat pulls the peer's window and sends NO peek parameter (T-48), NOT the whole history", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ messages: [] }));
    await httpApi.listChat("m-1");
    const { url, method } = await lastRequest();
    const q = new URLSearchParams(url.split("?")[1] ?? "");
    expect(method).toBe("GET");
    expect(url.split("?")[0]).toBe("/api/chat");
    // LOAD-BEARING: scoped to the peer, and the recent window is the SERVER's
    // default (no `limit` on the wire) — never the old whole-company
    // `limit=-1` pull. MUTANT: give this call `{ limit: -1 }` and these go red.
    expect(q.get("with")).toBe("m-1");
    expect(q.get("limit")).toBeNull();
    // The owner's thread shows deleted rows as 「此訊息已刪除」, and the server
    // lists them only on request.
    expect(q.get("include_deleted")).toBe("true");
    // …and leaves out the system notice a delete sends to the member.
    expect(q.get("hide_delete_notices")).toBe("true");
    // T-48 removed ?peek= from the wire: GET /api/chat marks nothing read on
    // any path, so the opt-out has nothing to opt out of — which is also why
    // the `peekChat` twin of this method is gone. Asserting the parameter's
    // ABSENCE rather than deleting the check keeps a re-added parameter —
    // which would now be silently ignored by the server — from going unnoticed.
    expect(q.get("peek")).toBeNull();
    // caller_only went the same way with T-48 (owner ruling rc-09f6d801b2b8),
    // and this route now REFUSES a parameter it does not declare with a 400
    // naming it — so a re-added one would break the cockpit rather than be
    // quietly ignored. Asserting its absence here is what catches that before
    // a user does.
    expect(q.get("caller_only")).toBeNull();
  });

  it("a scrollback page (listChat with `before`) still asks for deleted rows", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ messages: [] }));
    await httpApi.listChat("m-1", 30, { beforeTs: 12.5, beforeId: "c-7" });
    const { url } = await lastRequest();
    const q = new URLSearchParams(url.split("?")[1] ?? "");
    expect(q.get("before_ts")).toBe("12.5");
    expect(q.get("before_id")).toBe("c-7");
    expect(q.get("include_deleted")).toBe("true");
    expect(q.get("hide_delete_notices")).toBe("true");
  });

  it("listChatWindow asks for deleted rows too, like every owner thread load", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ messages: [] }));
    await httpApi.listChatWindow("m-1", { startId: "c-1" }, 30);
    const { url } = await lastRequest();
    const q = new URLSearchParams(url.split("?")[1] ?? "");
    expect(q.get("start_id")).toBe("c-1");
    expect(q.get("include_deleted")).toBe("true");
    expect(q.get("hide_delete_notices")).toBe("true");
  });

  it("the unread probe asks for neither deleted rows nor hidden notices (the server refuses both pairs)", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ messages: [] }));
    await httpApi.getFirstUnreadChat("m-1");
    const { url } = await lastRequest();
    const q = new URLSearchParams(url.split("?")[1] ?? "");
    expect(q.get("unread")).toBe("true");
    expect(q.get("include_deleted")).toBeNull();
    expect(q.get("hide_delete_notices")).toBeNull();
  });

  it("listChat reads `messages` out of the T-48 envelope and ignores next_cursor", async () => {
    // The wire answers an OBJECT since T-48. This pins that the adapter reads
    // the envelope rather than the old bare array — and that a next_cursor it
    // does not use cannot leak into the rows. MUTANT: `return wire.messages`
    // →`return wire` and the shape assertion below goes red.
    fetchMock.mockImplementation(async () =>
      jsonResponse({
        messages: [
          {
            id: "c-9",
            from: "m-1",
            from_name: "",
            to: "owner",
            to_name: "",
            body: "hi",
            ts: 1,
            ts_display: "",
            meta: {},
            reply_card_id: "",
            reply_card_status: "",
            reply_to: "",
            body_omitted_chars: 0,
          },
        ],
        next_cursor: "b3wAMQBjLTk",
      }),
    );
    const got = await httpApi.listChat("m-1");
    expect(got.map((m) => m.id)).toEqual(["c-9"]);
  });

  it("searchChat sends with, q, limit 30 and no cursor on the first page, leaves deleted and member-to-member messages unsearched, and reads the whole-conversation match_count", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({
        messages: [
          {
            id: "c-9",
            from: "m-1",
            from_name: "",
            to: "owner",
            to_name: "",
            body: "deploy 完成",
            ts: 1,
            ts_display: "",
            meta: {},
            reply_card_id: "",
            reply_card_status: "",
            reply_to: "",
            body_omitted_chars: 0,
          },
        ],
        next_cursor: "b3wAMQBjLTk",
        match_count: 7,
      }),
    );
    const got = await httpApi.searchChat("m-1", "deploy");
    const { url, method } = await lastRequest();
    expect(method).toBe("GET");
    expect(url.split("?")[0]).toBe("/api/chat");
    expect([...new URLSearchParams(url.split("?")[1] ?? "")].sort()).toEqual([
      ["exclude_inter_agent", "true"],
      ["hide_delete_notices", "true"],
      ["limit", "30"],
      ["q", "deploy"],
      ["with", "m-1"],
    ]);
    expect(got.messages.map((m) => [m.id, m.body])).toEqual([["c-9", "deploy 完成"]]);
    expect(got.nextCursor).toBe("b3wAMQBjLTk");
    expect(got.matchCount).toBe(7);
  });

  it("searchChat hands the cursor back for an older page, and a page without next_cursor has none", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ messages: [], match_count: 7 }));
    const got = await httpApi.searchChat("m-1", "deploy", "b3wAMQBjLTk");
    const q = new URLSearchParams((await lastRequest()).url.split("?")[1] ?? "");
    expect(q.get("cursor")).toBe("b3wAMQBjLTk");
    expect(q.get("exclude_inter_agent")).toBe("true");
    expect(q.get("q")).toBe("deploy");
    expect(q.get("with")).toBe("m-1");
    expect(got).toEqual({ messages: [], matchCount: 7 });
  });

  it("searchChat turns a failed search into an ApiError carrying the server's code", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({ error: { code: codeForStatus(422), message: "q requires with" } }, 422),
    );
    const err = await httpApi.searchChat("m-1", "deploy").catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect([err.status, err.code]).toEqual([422, codeForStatus(422)]);
  });

  it("listChat(-1) still asks for the WHOLE history (the gallery path)", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ messages: [] }));
    await httpApi.listChat("m-1", -1);
    const q = new URLSearchParams(
      (await lastRequest()).url.split("?")[1] ?? "",
    );
    expect(q.get("with")).toBe("m-1");
    expect(q.get("limit")).toBe("-1");
  });

  it("getFirstUnreadChat 問的是那位成員的第一則未讀:GET /api/chat?unread=true&with=<id>&limit=1,回那一則", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({
        messages: [
          {
            id: "c-3",
            from: "m-1",
            from_name: "Mira",
            to: "owner",
            to_name: "",
            body: "第一則未讀",
            ts: 1003,
            ts_display: "",
            meta: {},
            reply_card_id: "",
            reply_card_status: "",
            reply_to: "",
            body_omitted_chars: 0,
          },
        ],
        next_cursor: "b3wAMQBjLTM",
      }),
    );
    const got = await httpApi.getFirstUnreadChat("m-1");
    const { url, method, body } = await lastRequest();
    expect(method).toBe("GET");
    expect(url.split("?")[0]).toBe("/api/chat");
    expect(
      Object.fromEntries(new URLSearchParams(url.split("?")[1] ?? "")),
    ).toEqual({ unread: "true", with: "m-1", limit: "1" });
    expect(body).toBeUndefined();
    expect(got).toEqual({
      id: "c-3",
      from: "m-1",
      fromName: "Mira",
      to: "owner",
      toName: "",
      body: "第一則未讀",
      bodyOmittedChars: 0,
      ts: 1003,
      tsDisplay: "",
      attachments: [],
      card: null,
      replyCardId: null,
      replyCardStatus: null,
      replyCardExternal: false,
      replyTo: null,
      replyToChat: null,
      deletedTs: 0,
      taskId: null,
    });
  });

  it("getFirstUnreadChat 在伺服器回空頁(沒有未讀)時回 null", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ messages: [] }));
    expect(await httpApi.getFirstUnreadChat("m-1")).toBeNull();
    // 有一則時回的是那一則(上一支),所以這裡的 null 來自空頁。
  });

  it("listMembers reads the full roster and keeps the outsource projection on outsource rows only", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse([
        { id: "m-1", name: "Mira", kind: "staff", status: "active" },
        { id: "ow-1", name: "O-7", kind: "outsource", status: "active", task_id: "T-9", task_title: "補上" },
      ])
    );
    const rows = await httpApi.listMembers();
    expect((await lastRequest()).url).toBe("/api/members");
    expect(rows.map((m) => [m.id, m.name, m.outsource?.codename, m.outsource?.taskTitle])).toEqual([
      ["m-1", "Mira", undefined, undefined],
      ["ow-1", "O-7", "O-7", "補上"],
    ]);
  });

  it("listTasks({open}) sends open=true; default omits it (full population)", async () => {
    fetchMock.mockImplementation(async () => jsonResponse([]));
    await httpApi.listTasks({ open: true });
    expect(
      new URLSearchParams((await lastRequest()).url.split("?")[1] ?? "").get(
        "open"
      )
    ).toBe("true");
    await httpApi.listTasks();
    expect((await lastRequest()).url).toBe("/api/tasks");
  });

  it("listTaskTypes asks for the manuals plainly — the light shape is the DEFAULT now", async () => {
    fetchMock.mockImplementation(async () => jsonResponse([]));
    await httpApi.listTaskTypes();
    // T-1170 retired `?view=list`. The directory IS the answer, so sending a
    // flag would be asking for a shape the route no longer offers — and the
    // flag was itself the defect: an opt-in escape hatch leaves the expensive
    // shape pointed at every caller that does not know to ask.
    expect((await lastRequest()).url).toBe("/api/task-manuals");
  });
});

describe("httpApi · chat groups wire shape", () => {
  const WIRE = {
    groups: [
      { id: "cg-1", tab: "staff", name: "核心", member_ids: ["mira"], task_type_keys: [] },
      { id: "cg-2", tab: "outsource", name: "審查", member_ids: ["ow-1"], task_type_keys: ["review"] },
    ],
  };

  it("getChatGroups GETs /api/chat/groups and maps every group", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(WIRE));
    expect(await httpApi.getChatGroups()).toEqual([
      { id: "cg-1", tab: "staff", name: "核心", memberIds: ["mira"], taskTypeKeys: [] },
      { id: "cg-2", tab: "outsource", name: "審查", memberIds: ["ow-1"], taskTypeKeys: ["review"] },
    ]);
    expect(await lastRequest()).toEqual({ url: "/api/chat/groups", method: "GET", body: undefined });
  });

  it("putChatGroups PUTs the whole state with snake_case fields and a null id for a new group", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(WIRE));
    await httpApi.putChatGroups([
      { id: "cg-1", tab: "staff", name: "核心", memberIds: ["mira", "beto"], taskTypeKeys: [] },
      { id: null, tab: "outsource", name: "審查", memberIds: ["ow-1"], taskTypeKeys: ["review"] },
    ]);
    expect(await lastRequest()).toEqual({
      url: "/api/chat/groups",
      method: "PUT",
      body:
        '{"groups":[{"id":"cg-1","tab":"staff","name":"核心","member_ids":["mira","beto"],"task_type_keys":[]},' +
        '{"id":null,"tab":"outsource","name":"審查","member_ids":["ow-1"],"task_type_keys":["review"]}]}',
    });
  });
});

describe("httpApi · deleteRole 409 error contract (unified envelope)", () => {
  it("rejects with an ApiError carrying the envelope on member-online", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse(
        { error: { code: "conflict", message: "role 'qa' has online member(s)" } },
        409
      )
    );
    const err = await httpApi.deleteRole("qa").then(
      () => null,
      (e: unknown) => e
    );
    // The exact predicate SettingsPage.tsx keys 有成員在線上 off (isHttpStatus).
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(409);
    expect((err as ApiError).code).toBe("conflict");
    expect((err as ApiError).serverMessage).toBe("role 'qa' has online member(s)");
    expect((err as ApiError).message).toBe("http 409 for DELETE /api/roles/qa");
  });
});

// ── T-e271 描述更正的 wire 形狀 ─────────────────────────────────────────────
describe("httpApi · updateTaskDescription wire shape", () => {
  const WIRE_TASK = {
    id: "t-1",
    task_no: "T-0001",
    status: "in_progress",
    priority: "high",
    executor_kind: "staff",
    closed_ts: null,
    deps: [],
    steps: [],
    progress_done: 0,
    progress_total: 0,
    description: "corrected",
  };

  it("POSTs the task's description route with the text in the body", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(WIRE_TASK));
    await httpApi.updateTaskDescription("t-1", "corrected");
    const { url, method, body } = await lastRequest();
    expect(url).toBe("/api/tasks/t-1/description");
    expect(method).toBe("POST");
    expect(JSON.parse(String(body))).toEqual({ description: "corrected" });
  });

  it("sends an EXPLICIT empty string when clearing — never an absent field", async () => {
    // The wire reads an ABSENT `description` as "change nothing" and an
    // explicit "" as "clear it". If this seam ever dropped the empty value
    // (the shape patchMember deliberately uses for its optional fields), a
    // clear would answer 200 and leave the old text standing — a write the
    // owner is told succeeded and did not happen.
    fetchMock.mockImplementation(async () =>
      jsonResponse({ ...WIRE_TASK, description: "" })
    );
    await httpApi.updateTaskDescription("t-1", "");
    const { body } = await lastRequest();
    expect(JSON.parse(String(body))).toEqual({ description: "" });
    expect(Object.keys(JSON.parse(String(body)))).toContain("description");
  });
});

// ── T-2ebe 標題更正的 wire 形狀 ─────────────────────────────────────────────
describe("httpApi · updateTaskTitle wire shape", () => {
  const WIRE_TASK = {
    id: "t-1",
    task_no: "T-0001",
    title: "corrected",
    status: "in_progress",
    priority: "high",
    executor_kind: "staff",
    closed_ts: null,
    deps: [],
    steps: [],
    progress_done: 0,
    progress_total: 0,
    description: "",
  };

  it("POSTs the task's title route with the text in the body", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(WIRE_TASK));
    // T-91: the write answers a receipt and this seam returns nothing — what
    // this test pins is the REQUEST it sends, which is all it ever really
    // measured (the old `task.title` assertion just read back the fixture the
    // fetch mock had been handed).
    await httpApi.updateTaskTitle("t-1", "corrected");
    const { url, method, body } = await lastRequest();
    expect(url).toBe("/api/tasks/t-1/title");
    expect(method).toBe("POST");
    expect(JSON.parse(String(body))).toEqual({ title: "corrected" });
  });

  it("rejects a blank title with the server's 400 rather than refusing locally", async () => {
    // The seam does NOT pre-empt the refusal by trimming to a no-op: the
    // cockpit's job is to surface which door said no, and a locally invented
    // success would be a lie. The 400 arrives as an ApiError carrying the
    // unified envelope, which is what the card's editor branches on.
    fetchMock.mockImplementation(async () =>
      jsonResponse(
        { error: { code: codeForStatus(400), message: "title must not be blank" } },
        400
      )
    );
    const err = await httpApi.updateTaskTitle("t-1", "   ").catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(400);
    expect((err as ApiError).serverMessage).toBe("title must not be blank");
    // And the blank really went out — a seam that swallowed it would never
    // learn the server's verdict at all.
    expect(JSON.parse(String((await lastRequest()).body))).toEqual({
      title: "   ",
    });
  });
});

// 🔴 `custom_months` (T-49e7 round 2) is the ONE scheduled-message field whose
// ABSENCE means something on the wire: omitted = every month (that is what a
// client written before round 2 always meant), `[]` = a schedule that never
// fires, which the server answers with 422. So the http seam has to keep
// `undefined` and `[]` apart all the way to the socket — a `?? []` anywhere on
// this path would turn every omitted-months create into a refusal, and a
// `?? allMonths()` would turn a refusable request into a silently different one.
//
// The two body types in http.ts are hand-written inline unions with no import
// from the generated schema, so nothing but this file notices a field that was
// added to one and not the other.
describe("httpApi · reminders wire shape", () => {
  const row = {
    id: "rm-1", member_id: null, task_id: "T-1", task_title: "Ship it", recipient_id: "mira", body: "Ask", remind_ts: 1793375999,
    created_by: "owner", created_ts: 1,
  };

  it.each([
    [{ recipientId: "mira" }, "/api/reminders?recipient_id=mira"],
    [{ taskIds: ["T-1", "T-2"] }, "/api/reminders?task_ids=T-1&task_ids=T-2"],
  ])("asks the server for the reminders of %j, in the app's shape", async (filter, url) => {
    fetchMock.mockImplementation(async () => jsonResponse({ reminders: [row] }));
    expect(await httpApi.listReminders(filter)).toEqual([
      {
        id: "rm-1", memberId: null, taskId: "T-1", taskTitle: "Ship it", recipientId: "mira", body: "Ask", remindTs: 1793375999,
        createdBy: "owner", createdTs: 1,
      },
    ]);
    expect((await lastRequest()).url).toBe(url);
  });

  it.each([
    ["a member's", { memberId: "mira" }, { member_id: "mira" }],
    ["a task's", { taskId: "T-1" }, { task_id: "T-1" }],
  ])("creates %s reminder with only that target", async (_name, target, wire) => {
    fetchMock.mockImplementation(async () => jsonResponse(row));
    await httpApi.createReminder({ ...target, body: "Ask", remindTs: 1793375999 } as never);
    const { url, method, body } = await lastRequest();
    expect([url, method]).toEqual(["/api/reminders", "POST"]);
    expect(JSON.parse(String(body))).toEqual({ ...wire, body: "Ask", remind_ts: 1793375999 });
  });

  it("patches only the fields that change, and deletes by id", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(row));
    await httpApi.updateReminder("rm-1", { remindTs: 1793376000 });
    const patch = await lastRequest();
    expect([patch.url, patch.method]).toEqual(["/api/reminders/rm-1", "PATCH"]);
    expect(JSON.parse(String(patch.body))).toEqual({ remind_ts: 1793376000 });
    fetchMock.mockImplementation(async () => jsonResponse({ id: "rm-1", deleted: true }));
    await httpApi.deleteReminder("rm-1");
    const del = await lastRequest();
    expect([del.url, del.method]).toEqual(["/api/reminders/rm-1", "DELETE"]);
  });
});

describe("httpApi · setTaskDue wire shape", () => {
  it("POSTs the due route with epoch seconds in the body", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({ task_id: "t-1", due_ts: 1793375999 })
    );
    await httpApi.setTaskDue("t-1", 1793375999);
    const { url, method, body } = await lastRequest();
    expect(url).toBe("/api/tasks/t-1/due");
    expect(method).toBe("POST");
    expect(JSON.parse(String(body))).toEqual({ due_ts: 1793375999 });
  });

  it("sends the lead only when one is given, null included", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({ task_id: "t-1", due_ts: 1793375999, due_soon_lead_minutes: 90 })
    );
    await httpApi.setTaskDue("t-1", 1793375999, 90);
    expect(JSON.parse(String((await lastRequest()).body))).toEqual({
      due_ts: 1793375999,
      due_soon_lead_minutes: 90,
    });
    await httpApi.setTaskDue("t-1", 1793375999, null);
    expect(JSON.parse(String((await lastRequest()).body))).toEqual({
      due_ts: 1793375999,
      due_soon_lead_minutes: null,
    });
  });

  it("sends an explicit null to clear the due date", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({ task_id: "t-1", due_ts: null })
    );
    await httpApi.setTaskDue("t-1", null);
    const { body } = await lastRequest();
    expect(JSON.parse(String(body))).toEqual({ due_ts: null });
  });

  it("rejects with the server's 409 on a closed task", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse(
        { error: { code: codeForStatus(409), message: "task 't-1' is closed" } },
        409
      )
    );
    const err = await httpApi.setTaskDue("t-1", 1793375999).then(
      () => null,
      (e: unknown) => e
    );
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(409);
  });
});

describe("httpApi · scheduled-message custom_months keeps undefined ≠ []", () => {
  const BASE = {
    body: "巡檢",
    cadence: "custom" as const,
    timezone: "Asia/Taipei",
    customDays: [1],
    customHours: [9],
    customMinutes: [0],
  };

  it("POSTs custom_months when the caller states it — including the empty set", async () => {
    await httpApi.createScheduledMessage("mira", {
      ...BASE,
      customMonths: [3, 6, 9, 12],
    });
    expect(JSON.parse((await lastRequest()).body!).custom_months).toEqual([
      3, 6, 9, 12,
    ]);

    await httpApi.createScheduledMessage("mira", { ...BASE, customMonths: [] });
    const emptied = JSON.parse((await lastRequest()).body!);
    // Present-and-empty, not absent: the server owes this request a 422, and it
    // can only give one if the field arrives.
    expect("custom_months" in emptied).toBe(true);
    expect(emptied.custom_months).toEqual([]);
  });

  it("leaves custom_months OFF the POST body when the caller omits it", async () => {
    await httpApi.createScheduledMessage("mira", BASE);
    const sent = JSON.parse((await lastRequest()).body!);
    expect("custom_months" in sent).toBe(false);
    // The control: the sets that were supplied really did ride, so "absent"
    // above is about this one field and not about a body that carried nothing.
    expect(sent.custom_days).toEqual([1]);
  });

  it("PATCHes custom_months only when the patch carries it", async () => {
    await httpApi.updateScheduledMessage("mira", "sch-1", {
      customMonths: [2],
    });
    expect(JSON.parse((await lastRequest()).body!).custom_months).toEqual([2]);

    await httpApi.updateScheduledMessage("mira", "sch-1", { label: "改名" });
    const renamed = JSON.parse((await lastRequest()).body!);
    // Absent means "leave the stored months alone" — sending [] here would ask
    // the server to refuse a rename.
    expect("custom_months" in renamed).toBe(false);
    expect(renamed.label).toBe("改名");
  });
});

// T-4e95 r16 — the WRITE half of the reply link, which nothing was standing on.
//
// r15 found the READ half (`mappers.ts`) had no witness and pinned it. The
// write half is the mirror image and had none either: change this one line to
// send `""` and 「回覆這則」 is gone in the real app — the banner still shows,
// the send still succeeds, and the server stores an ordinary message. All 2258
// tests stayed green on that change.
//
// Nothing else in the jsdom suite covers it, and that is a measured claim, not
// an impression:
// ChatArea's tests mock the whole `useChat` seam; `mock.reply-to.test.ts` drives
// the MOCK adapter, which never reaches this file; conformance drives real HTTP
// from Python, which proves the SERVER is right and says nothing about what the
// browser sends.
describe("httpApi · postChat carries the reply link (T-4e95)", () => {
  const WIRE_MSG = {
    id: "c-2",
    from: "owner",
    to: "m1",
    body: "回你這句",
    ts: 2,
    meta: {},
    reply_card_id: "",
    reply_card_status: "",
    reply_to: "c-1",
    body_omitted_chars: 0,
  };

  it("sends reply_to when the composer is aimed at a message, and reply_excerpt when it is aimed at a piece of one", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(WIRE_MSG));
    await httpApi.postChat({ to: "m1", body: "回你這句", replyTo: "c-1" });
    const { url, method, body } = await lastRequest();
    expect(url).toBe("/api/chat");
    expect(method).toBe("POST");
    expect(JSON.parse(String(body)).reply_to).toBe("c-1");
    expect(JSON.parse(String(body)).reply_excerpt).toBe("");

    await httpApi.postChat({
      to: "m1",
      body: "回你這段",
      replyTo: "c-1",
      replyExcerpt: "被選的\n兩行",
    });
    const excerpted = JSON.parse(String((await lastRequest()).body));
    expect(excerpted.reply_to).toBe("c-1");
    expect(excerpted.reply_excerpt).toBe("被選的\n兩行");
  });

  it("sends uploaded attachments as id references and answers the stored message's id", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({ id: "c-9", ts: 3, to: "m1", attachments: [] }),
    );
    expect(
      await httpApi.postChat({
        to: "m1",
        body: "附檔",
        attachments: [{ id: "att-000000000001" }, { id: "att-000000000002" }],
      }),
    ).toBe("c-9");
    expect(JSON.parse(String((await lastRequest()).body))).toEqual({
      to: "m1",
      body: "附檔",
      reply_to: "",
      reply_excerpt: "",
      attachments: [{ id: "att-000000000001" }, { id: "att-000000000002" }],
    });
  });

  it("sends the empty string — the wire's 'replies to nothing' — otherwise", async () => {
    // Both directions matter: always-"" and always-a-target are each a way to
    // break this, and one assertion alone cannot tell them apart.
    fetchMock.mockImplementation(async () =>
      jsonResponse({ ...WIRE_MSG, reply_to: "" }),
    );
    await httpApi.postChat({ to: "m1", body: "普通訊息" });
    expect(JSON.parse(String((await lastRequest()).body)).reply_to).toBe("");
  });

  // T-33: the 傳承 box sends `meta.lore_entry_id` so an agent knows WHICH ENTRY
  // the message is about without parsing the human-facing 「[LoreID=…]」 prefix.
  // The component-level spec asserts what LorePage hands the client; this one
  // asserts the byte that leaves the browser — the layer in between is exactly
  // where a field gets silently dropped, and nothing else in this repo watches
  // it (the mock adapter never reaches this file, and conformance drives the
  // server from Python).
  it("passes an arbitrary meta object straight through to the wire", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(WIRE_MSG));
    await httpApi.postChat({
      to: "m1",
      body: "[LoreID=L-7] 這條還適用嗎",
      meta: { lore_entry_id: "L-7" },
    });
    expect(JSON.parse(String((await lastRequest()).body)).meta).toEqual({
      lore_entry_id: "L-7",
    });
  });

  it("omits meta entirely when the caller sends none", async () => {
    // Not `{}` and not null: an ordinary post's body stays byte-identical to
    // what it was before meta existed. `undefined` would vanish in JSON either
    // way, so the assertion is on the KEY, not on the value.
    fetchMock.mockImplementation(async () => jsonResponse(WIRE_MSG));
    await httpApi.postChat({ to: "m1", body: "普通訊息" });
    expect(
      Object.prototype.hasOwnProperty.call(
        JSON.parse(String((await lastRequest()).body)),
        "meta",
      ),
    ).toBe(false);
  });
});

describe("httpApi · reply-card answer body (ReplyCardAnswerPostDTO)", () => {
  const WIRE_CARD = {
    id: "rc-1",
    from: "mira",
    kind: "decision",
    summary: "這批要走哪幾條線？",
    body: "",
    options: [
      { text: "走海運", ai_pick: false },
      { text: "走空運", ai_pick: true },
      { text: "先擱著", ai_pick: false },
    ],
    select_mode: "multi",
    status: "answered",
    attachments: [],
    created_ts: 1,
    answered_ts: 2,
    expired_ts: null,
    chat_message_id: "cm-1",
    answer: { option_idxs: [0, 2], text: "", attachments: [] },
    task: null,
  };

  it("sends the circled indices deduped and ascending, whichever order they arrive in", async () => {
    // Two owners who ticked the same boxes in different orders must produce a
    // byte-identical body. The server dedupes and sorts too, but the two
    // requests would still differ on the wire, and one decision must not be two
    // payloads.
    fetchMock.mockImplementation(async () => jsonResponse(WIRE_CARD));
    await httpApi.answerReplyCard("rc-1", { optionIdxs: [2, 0, 2] });
    const first = await lastRequest();
    expect(first.url).toBe("/api/reply-cards/rc-1/answer");
    expect(first.method).toBe("POST");
    expect(JSON.parse(String(first.body))).toEqual({
      option_idxs: [0, 2],
      text: "",
      reply_excerpt: "",
    });

    await httpApi.answerReplyCard("rc-1", { optionIdxs: [0, 2] });
    expect(JSON.parse(String((await lastRequest()).body))).toEqual({
      option_idxs: [0, 2],
      text: "",
      reply_excerpt: "",
    });
  });

  it("sends null — the wire's 'circled nothing' — for a text-only answer", async () => {
    // Both directions matter, and the wrong one here is not silent-but-equal:
    // `option_idxs: []` is a 400 server-side, deliberately, so a seam that
    // flattened an absent list to `[]` would turn every typed answer into an
    // error.
    fetchMock.mockImplementation(async () =>
      jsonResponse({
        ...WIRE_CARD,
        answer: { option_idxs: null, text: "收件人是誰？", attachments: [] },
      }),
    );
    await httpApi.answerReplyCard("rc-1", { text: "收件人是誰？" });
    expect(JSON.parse(String((await lastRequest()).body))).toEqual({
      option_idxs: null,
      text: "收件人是誰？",
      reply_excerpt: "",
    });
  });

  it("maps an answer's quoted passage on the card read and on the write receipt", async () => {
    const answer = {
      option_idxs: [0, 2],
      text: "",
      reply_excerpt: "哪幾條線",
      attachments: [],
    };
    fetchMock.mockImplementation(async () =>
      jsonResponse({ ...WIRE_CARD, answer }),
    );
    expect((await httpApi.getReplyCard("rc-1")).answer).toEqual({
      optionIdxs: [0, 2],
      text: "",
      replyExcerpt: "哪幾條線",
      attachments: [],
    });
    fetchMock.mockImplementation(async () =>
      jsonResponse({
        id: "rc-1",
        status: "answered",
        answered_ts: 2,
        expired_ts: null,
        answer,
        task_id: "",
        step_id: "",
      }),
    );
    expect((await httpApi.answerReplyCard("rc-1", { optionIdxs: [0] })).answer).toEqual({
      optionIdxs: [0, 2],
      text: "",
      replyExcerpt: "哪幾條線",
      attachments: [],
    });
  });

  it("revises through PUT with the exact same body shape, quoted passage and uploaded attachments included", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(WIRE_CARD));
    await httpApi.reanswerReplyCard("rc-1", {
      optionIdxs: [2, 0],
      replyExcerpt: "哪幾條線",
      attachments: [{ id: "att-000000000001" }],
    });
    const { url, method, body } = await lastRequest();
    expect(url).toBe("/api/reply-cards/rc-1/answer");
    expect(method).toBe("PUT");
    expect(JSON.parse(String(body))).toEqual({
      option_idxs: [0, 2],
      text: "",
      reply_excerpt: "哪幾條線",
      attachments: [{ id: "att-000000000001" }],
    });
  });

  it("snoozes with PUT …/snooze carrying the absolute time, and unsnoozes with null", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({ id: "rc-1", snoozed_until_ts: 1793000000 }),
    );
    expect(await httpApi.snoozeReplyCard("rc-1", 1793000000)).toEqual({
      id: "rc-1",
      snoozedUntilTs: 1793000000,
    });
    const snoozed = await lastRequest();
    expect([snoozed.url, snoozed.method]).toEqual(["/api/reply-cards/rc-1/snooze", "PUT"]);
    expect(JSON.parse(String(snoozed.body))).toEqual({ snoozed_until_ts: 1793000000 });

    fetchMock.mockImplementation(async () => jsonResponse({ id: "rc-1", snoozed_until_ts: null }));
    expect(await httpApi.snoozeReplyCard("rc-1", null)).toEqual({ id: "rc-1", snoozedUntilTs: null });
    expect(JSON.parse(String((await lastRequest()).body))).toEqual({ snoozed_until_ts: null });
  });
});
