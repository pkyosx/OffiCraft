// What one action costs, counted as HTTP requests. Two api methods can be the
// same GET, so a test that counts method calls cannot see the duplicate: here the
// whole console runs on the real http api and only the network is faked.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { components } from "./api/generated/schema";

vi.hoisted(() => {
  vi.stubEnv("VITE_USE_MOCK", "false");
});

import { AuthGate } from "./AuthGate";
import { USE_MOCK } from "./api";
import { TOKEN_KEY } from "./api/auth";
import { handleUnauthorized } from "./api/client";
import { __resetSseDownlinkForTests } from "./api/http";
import { setCredentialRoute } from "./channel/channelCredential";
import { I18nProvider } from "./i18n";

type Schemas = components["schemas"];
type Row = Partial<Schemas["MemberDTO"]> & { id: string; name: string };

class FakeEventSource {
  static last: FakeEventSource;
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  private heartbeats: (() => void)[] = [];
  constructor(readonly url: string) {
    FakeEventSource.last = this;
  }
  addEventListener(type: string, cb: () => void): void {
    if (type === "heartbeat") this.heartbeats.push(cb);
  }
  close(): void {
    this.readyState = 2;
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }
  /** The connection dropped; the browser is retrying it. */
  drop(): void {
    this.readyState = 0;
    this.onerror?.();
  }
  heartbeat(): void {
    this.heartbeats.forEach((cb) => cb());
  }
  /** The server refused the stream; the browser has given up on it. */
  refuse(): void {
    this.readyState = 2;
    this.onerror?.();
  }
  emit(topic: string, payload: Record<string, unknown> | null): void {
    this.onmessage?.({ data: JSON.stringify({ topic, data: { payload } }) } as MessageEvent);
  }
}

const MIRA: Row = {
  id: "mira", name: "Mira", kind: "staff", status: "active", role_key: "assistant",
  presence: "online", desired_state: "online", unread_count: 0,
};
const KYLE: Row = {
  id: "m-kyle", name: "Kyle", kind: "staff", status: "active", role_key: "developer",
  presence: "online", desired_state: "online", unread_count: 0,
};
const worker = (over: Partial<Row>): Row => ({
  id: "ow-7", name: "O-7", kind: "outsource", status: "active", presence: "online",
  desired_state: "online", unread_count: 0, task_id: "T-42", task_no: "T-42",
  task_title: "補上清單", task_status: "in_progress", task_created_ts: 10, ...over,
});

const card = (id: string, from: string, task: { id: string; title: string } | null = null) => ({
  id, from, kind: "decision", status: "waiting", summary: `請示 ${id}`,
  created_ts: 1_790_000_000, answer: null, answered_ts: null as number | null, expired_ts: null, task,
});

/** What the station holds; a test changes it and then sends the event. */
let station: {
  roster: Row[];
  gone: Row[];
  cards: ReturnType<typeof card>[];
  chat: Record<string, unknown>[];
  openTasks: Record<string, number>;
  open: number;
  machines: { machine_id: string; display_name: string; online: boolean }[];
  groups: Record<string, unknown>[];
  taskTypes: { type_key: string; display_name: string }[];
  tasks: Record<string, unknown>[];
};
let requests: string[] = [];
/** Requests the server cannot answer right now. */
let refused: string[] = [];
/** While set, this request is answered only once it is released, with what the
 * station held when it was asked. */
let held: { request: string; until: Promise<void> } | null = null;

function answer(method: string, path: string, query: URLSearchParams, posted: unknown): unknown {
  const unread = station.roster.reduce((n, m) => n + (m.unread_count ?? 0), 0);
  if (method === "GET" && path === "/api/members") return station.roster;
  if (method === "GET" && path.startsWith("/api/members/")) {
    const id = path.split("/")[3];
    return [...station.roster, ...station.gone].find((m) => m.id === id);
  }
  if (method === "GET" && /^\/api\/reply-cards\/rc-/.test(path)) {
    const found = station.cards.find((c) => c.id === path.split("/")[3]);
    return found && { ...found, body: "", options: [], select_mode: "single", attachments: [], chat_message_id: "c-9" };
  }
  if (method === "PATCH" && path.startsWith("/api/machines/")) {
    const [id, name] = [path.split("/")[3], (posted as { display_name: string }).display_name];
    const before = station.machines.find((m) => m.machine_id === id)!.display_name;
    station.machines = station.machines.map((m) => (m.machine_id === id ? { ...m, display_name: name } : m));
    // The server resolves an outsource row's machine to its display name.
    station.roster = station.roster.map((m) => (m.machine === before ? { ...m, machine: name } : m));
    return { id, display_name: name, owner_id: "owner", schema_version: 3 };
  }
  switch (`${method} ${path}`) {
    case "GET /api/machines": return station.machines;
    case "GET /api/monitoring": return { accounts: [{ account: "acc-1", display_name: "帳號甲" }], sessions: [], machines: [] };
    case "PATCH /api/accounts/acc-1": return { id: "acc-1", display_name: "帳號乙", owner_id: "owner", schema_version: 3 };
    case "POST /api/login": return { token: "next-owner-jwt" };
    case "POST /api/chat": {
      const { to, body } = posted as { to: string; body: string };
      const id = `c-${station.chat.length + 1}`;
      station.chat.push({ id, from: "owner", to, body, ts: 1_790_000_000 + station.chat.length });
      return { id, to, ts: 1_790_000_000, attachments: [] };
    }
    case "POST /api/chat/mark-read": {
      const { peer, last_read_ts } = posted as { peer: string; last_read_ts: number };
      for (const m of station.roster) if (m.id === peer) m.unread_count = 0;
      return { peer_id: peer, last_read_ts, advanced: true };
    }
    case "GET /api/auth/status": return { password_set: true, mfa_required: false, password_join_disabled: true };
    case "GET /api/chat/unread-count": return { unread };
    case "GET /api/chat": {
      const peer = query.get("with");
      return { messages: station.chat.filter((m) => m.from === peer || m.to === peer) };
    }
    case "GET /api/chat/reads": return [];
    case "GET /api/chat/suggested-replies": return { lists: [] };
    case "GET /api/reminders": return { reminders: [] };
    case "GET /api/task-manual-suggested-replies": return { lists: [] };
    case "GET /api/task-manuals": return station.taskTypes;
    case "GET /api/tasks": return station.tasks;
    case "GET /api/themes": return [];
    case "GET /api/settings": return { owner_name: "Eva", outsource_max_parallel: 3, task_due_soon_lead_minutes: 1440 };
    case "GET /api/chat/groups": return { groups: station.groups };
    case "GET /api/reply-cards":
      return station.cards.filter((c) => c.status === query.get("status"));
    case "GET /api/reply-cards/count":
      return { waiting: station.cards.length, answered: 0, expired: 0 };
    case "GET /api/tasks/count":
      return { open: station.open, total: station.open, executor_counts: station.openTasks, lanes: [], list_total: 0, now: 1 };
    default: return undefined;
  }
}

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input), "http://station");
  const method = input instanceof Request ? input.method : (init?.method ?? "GET");
  const request = `${method} ${url.pathname}${url.search}`;
  requests.push(request);
  if (refused.includes(request)) return new Response("{}", { status: 500 });
  const sent = input instanceof Request ? await input.text() : String(init?.body ?? "");
  const body = answer(method, url.pathname, url.searchParams, sent ? JSON.parse(sent) : null);
  const text = JSON.stringify(body ?? { error: { code: "not_found", message: "" } });
  if (request === held?.request) await held.until;
  return new Response(text, {
    status: body === undefined ? 404 : 200,
    headers: { "Content-Type": "application/json" },
  });
}

const ALL_OPEN =
  "statuses=not_started&statuses=in_progress&statuses=waiting_owner&statuses=waiting_external&statuses=ready_for_done&statuses=reassigning";
const ROSTER = "GET /api/members";
const UNREAD_TOTAL = "GET /api/chat/unread-count";
const MACHINES = "GET /api/machines";
const thread = (peer: string) => `GET /api/chat?with=${peer}&include_deleted=true&hide_delete_notices=true`;
const RECEIPTS = "GET /api/chat/reads?with=owner";
const TASK_BADGE = "GET /api/tasks/count";
const OPEN_TASKS_BY_MEMBER = `GET /api/tasks/count?${ALL_OPEN}&group_by=none`;
const WAITING_CARDS = "GET /api/reply-cards?status=waiting";
const MIRA_REMINDERS = "GET /api/reminders?recipient_id=mira";
const CARD_BADGE = "GET /api/reply-cards/count";
const CHANNEL_STATUS = "GET /api/channel/status";

/** The whole console on Office with Mira's chat open, caught up after a gap. */
const OFFICE_RESYNC = [
  thread("mira"),
  "GET /api/chat/groups",
  RECEIPTS,
  "GET /api/chat/suggested-replies",
  UNREAD_TOTAL,
  ROSTER,
  MIRA_REMINDERS,
  CARD_BADGE,
  WAITING_CARDS,
  "GET /api/settings",
  "GET /api/task-manual-suggested-replies",
  "GET /api/task-manuals",
  TASK_BADGE,
  OPEN_TASKS_BY_MEMBER,
  "GET /api/themes",
];

const OFFICE_LOAD = [...OFFICE_RESYNC, "GET /api/channel/status", "GET /api/version"];
const ASK_LOAD = [
  "GET /api/channel/status",
  "GET /api/chat/suggested-replies",
  UNREAD_TOTAL,
  ROSTER,
  CARD_BADGE,
  WAITING_CARDS,
  "GET /api/settings",
  "GET /api/task-manual-suggested-replies",
  TASK_BADGE,
  "GET /api/themes",
  "GET /api/version",
];

let clockAhead = 0;
const realNow = Date.now.bind(Date);

function setVisible(visible: boolean) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: visible ? "visible" : "hidden",
  });
}

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });
}

/** The requests `action` caused, sorted. */
async function costOf(action: () => void): Promise<string[]> {
  await settle();
  requests = [];
  await act(async () => action());
  await settle();
  return [...requests].sort();
}

/** What is sent in the next `ms` of fake time, sorted. */
async function costOverFaked(ms: number): Promise<string[]> {
  requests = [];
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  return [...requests].sort();
}

/** Timers advance by hand, and with real time so that `settle` still works. */
const fakeTimers = () =>
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
    shouldAdvanceTime: true,
  });

/** What is sent in the next `ms`, sorted. */
async function costOver(ms: number): Promise<string[]> {
  requests = [];
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
  return [...requests].sort();
}

const go = (hash: string) => () => {
  window.location.hash = hash;
};
const event = (topic: string, payload: Record<string, unknown> | null) => () =>
  FakeEventSource.last.emit(topic, payload);
const leavePage = () => {
  window.dispatchEvent(new Event("blur"));
  setVisible(false);
  document.dispatchEvent(new Event("visibilitychange"));
};
const returnToPage = () => {
  setVisible(true);
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("focus"));
};

async function loadConsole(hash: string) {
  window.location.hash = hash;
  render(
    <I18nProvider>
      <AuthGate />
    </I18nProvider>,
  );
  await settle();
}

async function openConsole(hash: string) {
  await loadConsole(hash);
  act(() => FakeEventSource.last.open());
  await settle();
}

const memberNames = () =>
  [...document.querySelectorAll(".member-card__name")].map((el) => el.textContent);
const presences = () =>
  [...document.querySelectorAll(".member-card .lifecycle-dot")].map((el) => el.className.split("--")[1]);
const workerRow = () => {
  const row = document.querySelector('[data-testid="outsource-row-ow-7"]');
  return {
    task: row?.querySelector('[data-testid="outsource-task-title-ow-7"]')?.textContent,
    unread: row && (row.querySelector(".member-card__unread")?.textContent ?? ""),
  };
};
const panelText = (testId: string) => screen.getByTestId(testId).textContent;
const outsourcePanel = () => ({
  machine: panelText("worker-detail-machine"),
  context: panelText("worker-detail-context"),
  cost: panelText("worker-detail-cost"),
  moving: screen.queryByTestId("worker-detail-machine-pending")?.textContent ?? null,
});
const bubbles = () => [...document.querySelectorAll(".chat__msg-text")].map((el) => el.textContent);
const cardText = (id: string) =>
  document.querySelector(`[data-reply-card-id="${id}"] .person-block__sub`)?.textContent ?? null;

beforeEach(() => {
  expect(USE_MOCK).toBe(false);
  station = {
    roster: [MIRA, KYLE, worker({})],
    gone: [],
    cards: [card("rc-1", "ow-7"), card("rc-2", "ow-7")],
    chat: [],
    openTasks: { mira: 2 },
    open: 1,
    machines: [{ machine_id: "m-1", display_name: "舊書房", online: true }],
    groups: [],
    taskTypes: [],
    tasks: [],
  };
  requests = [];
  refused = [];
  held = null;
  clockAhead = 0;
  vi.stubGlobal("fetch", fakeFetch);
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.spyOn(Date, "now").mockImplementation(() => realNow() + clockAhead);
  vi.spyOn(document, "hasFocus").mockImplementation(() => document.visibilityState === "visible");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  // jsdom has none; the chat scrolls to its newest message.
  Element.prototype.scrollIntoView = () => {};
  setVisible(true);
  localStorage.setItem(TOKEN_KEY, "owner-jwt");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  __resetSseDownlinkForTests();
  setCredentialRoute("direct");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  window.location.hash = "";
});

describe("requests per action, whole console", () => {
  it("switching Office between staff and outsource asks for nothing", async () => {
    await openConsole("#office/chat/mira");
    expect(memberNames()).toEqual(["Mira", "Kyle"]);

    expect(await costOf(() => fireEvent.click(screen.getByTestId("office-tab-outsource")))).toEqual([]);
    expect(workerRow()).toEqual({ task: "補上清單", unread: "" });

    expect(await costOf(() => fireEvent.click(screen.getByTestId("office-tab-staff")))).toEqual([]);
    expect(memberNames()).toEqual(["Mira", "Kyle"]);
  });

  it("Office → Ask asks for nothing, and Ask → Office only for what Office itself opens", async () => {
    await openConsole("#office/chat/mira");

    expect(await costOf(go("#replies"))).toEqual([]);
    expect([cardText("rc-1"), cardText("rc-2")]).toEqual([
      "#T-42自由代辦補上清單",
      "#T-42自由代辦補上清單",
    ]);

    expect(await costOf(go("#office/chat/mira"))).toEqual(
      [thread("mira"), RECEIPTS, MIRA_REMINDERS, "GET /api/chat/groups", "GET /api/task-manuals"].sort(),
    );
    expect(memberNames()).toEqual(["Mira", "Kyle"]);
    expect(screen.getByTestId("chat-header-tasks-badge").textContent).toBe("2");
  });

  it.each([
    ["Office", "#office/chat/mira", OFFICE_LOAD],
    ["Ask", "#replies", ASK_LOAD],
  ])("loading %s → one round of reads, sent once the stream is open", async (_page, hash, load) => {
    await loadConsole(hash);
    expect(requests).toEqual([]);

    expect(await costOf(() => FakeEventSource.last.open())).toEqual([...load].sort());
  });

  it("a change right after the stream opened, while the page is still loading → shows", async () => {
    await loadConsole("#office/chat/mira");
    let release = () => {};
    held = { request: ROSTER, until: new Promise((r) => (release = r)) };
    act(() => FakeEventSource.last.open());
    await settle();
    station.roster = [MIRA, { ...KYLE, name: "Kyla" }, worker({})];
    event("member", { id: "m-kyle" })();
    held = null;
    release();
    await settle();
    expect(memberNames()).toEqual(["Mira", "Kyla"]);
  });

  it("the encrypted channel stays pending on a loading page → the roster shows loading with no error and nothing sent, and is asked for once when the channel comes", async () => {
    fakeTimers();
    setCredentialRoute("pending");
    await loadConsole("#office/chat/mira");
    expect(await costOverFaked(60_000)).toEqual([]);
    expect(document.querySelector(".office__error")).toBeNull();
    expect(memberNames()).toEqual([]);
    expect(screen.getByTestId("staff-tab-sub").textContent).toBe("");

    act(() => setCredentialRoute("direct"));
    await settle();
    expect(await costOf(() => FakeEventSource.last.open())).toEqual([...OFFICE_LOAD].sort());
    expect(memberNames()).toEqual(["Mira", "Kyle"]);
    expect(screen.getByTestId("staff-tab-sub").textContent).not.toBe("");
    expect(document.querySelector(".office__error")).toBeNull();
  });

  it("the page gets focus while its stream is still opening → nothing is sent twice", async () => {
    await loadConsole("#office/chat/mira");
    expect(
      await costOf(() => {
        returnToPage();
        FakeEventSource.last.open();
      }),
    ).toEqual([...OFFICE_LOAD].sort());
  });

  it("the stream does not open → the page loads two seconds later, and a change before it opens at last shows", async () => {
    await loadConsole("#office/chat/mira");
    expect(memberNames()).toEqual([]);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 2_100));
    });
    expect([...requests].sort()).toEqual([...OFFICE_LOAD].sort());
    expect(memberNames()).toEqual(["Mira", "Kyle"]);

    station.roster = [MIRA, { ...KYLE, name: "Kyla" }, worker({})];
    station.openTasks = { mira: 5 };
    expect(await costOf(() => FakeEventSource.last.open())).toEqual([...OFFICE_RESYNC].sort());
    expect(memberNames()).toEqual(["Mira", "Kyla"]);
    expect(screen.getByTestId("chat-header-tasks-badge").textContent).toBe("5");
  });

  it.each([
    ["drops", () => FakeEventSource.last.drop()],
    ["is refused", () => FakeEventSource.last.refuse()],
  ])("the stream %s while opening → the page loads at once", async (_how, fail) => {
    await loadConsole("#office/chat/mira");
    expect(await costOf(fail)).toEqual([...OFFICE_LOAD].sort());
    expect(memberNames()).toEqual(["Mira", "Kyle"]);
  });

  it("a change while the stream of a page that loaded without it is on its way back → shows once it is", async () => {
    await loadConsole("#office/chat/mira");
    await costOf(() => FakeEventSource.last.drop());

    station.roster = [MIRA, { ...KYLE, name: "Kyla" }, worker({})];
    expect(await costOf(() => FakeEventSource.last.open())).toEqual([...OFFICE_RESYNC].sort());
    expect(memberNames()).toEqual(["Mira", "Kyla"]);
  });

  it("a read failed under a healthy stream → returning to the page sends that read alone, and it shows", async () => {
    await openConsole("#office/chat/mira");
    station.roster = [MIRA, { ...KYLE, name: "Kyla" }, worker({})];
    refused = [ROSTER];
    await costOf(event("member", { id: "m-kyle" }));
    expect(memberNames()).toEqual(["Mira", "Kyle"]);

    refused = [];
    const leaveAndReturn = () => {
      leavePage();
      returnToPage();
    };
    expect(await costOf(leaveAndReturn)).toEqual([ROSTER]);
    expect(memberNames()).toEqual(["Mira", "Kyla"]);
    expect(await costOf(leaveAndReturn)).toEqual([]);
  });

  it.each([
    ["the task types of the auto-join list", "#office/chat/mira", "task_manual", "GET /api/task-manuals"],
    ["a card opened by its link", "#replies/card/rc-9", "reply_card", "GET /api/reply-cards/rc-9"],
  ])("%s failed to load → returning to the page sends that read alone", async (_what, hash, topic, read) => {
    refused = [read];
    await openConsole(hash);
    await costOf(event(topic, null));
    expect(
      await costOf(() => {
        leavePage();
        returnToPage();
      }),
    ).toEqual([read]);
  });

  it("a card opened by its link that failed to re-read → returning to the page sends that read alone", async () => {
    const read = "GET /api/reply-cards/rc-1";
    await openConsole("#replies/card/rc-1");
    expect(screen.getAllByTestId("reply-card-asker-name").map((el) => el.textContent)).toEqual(["O-7"]);
    refused = [read];
    await costOf(event("reply_card", { id: "rc-1" }));
    refused = [];
    expect(
      await costOf(() => {
        leavePage();
        returnToPage();
      }),
    ).toEqual([read]);
  });

  it("returning to the page under a healthy stream, before the channel status poll is due, asks for nothing", async () => {
    await openConsole("#office/chat/mira");
    const cost = await costOf(() => {
      leavePage();
      clockAhead += 14_000;
      FakeEventSource.last.heartbeat();
      clockAhead += 14_000;
      FakeEventSource.last.heartbeat();
      returnToPage();
    });
    expect(cost).toEqual([]);
    expect(memberNames()).toEqual(["Mira", "Kyle"]);
  });

  it("the channel status is polled only while the page shows: none while hidden, one on return once a poll fell due, none for a short absence", async () => {
    fakeTimers();
    await openConsole("#office/chat/mira");
    const pass = async (ms: number) => {
      const sent: string[] = [];
      for (let left = ms; left > 0; left -= 10_000) {
        clockAhead += 10_000;
        sent.push(...(await costOverFaked(10_000)));
        act(() => FakeEventSource.last.heartbeat());
      }
      return sent.sort();
    };
    expect(await pass(30_000)).toEqual([CHANNEL_STATUS]);

    act(leavePage);
    expect(await pass(120_000)).toEqual([]);
    expect(await costOf(returnToPage)).toEqual([CHANNEL_STATUS]);

    act(leavePage);
    expect(await pass(10_000)).toEqual([]);
    expect(await costOf(returnToPage)).toEqual([]);
    expect(await pass(20_000)).toEqual([CHANNEL_STATUS]);
  });

  it("a thread already marked read → leaving and returning to the page sends no second mark-read; a new message is marked once", async () => {
    station.chat = [{ id: "c-1", from: "mira", to: "owner", body: "早", ts: 1_790_000_001 }];
    await openConsole("#office/chat/mira");
    // Apart, so the chat sees the window go inactive and come back.
    const leaveAndReturn = async () => {
      expect(await costOf(leavePage)).toEqual([]);
      expect(await costOf(returnToPage)).toEqual([]);
    };
    await leaveAndReturn();

    station.chat.push({ id: "c-2", from: "mira", to: "owner", body: "午安", ts: 1_790_000_002 });
    const cost = await costOf(event("chat", { id: "c-2", from: "mira", to: "owner" }));
    expect(cost.filter((r) => r === "POST /api/chat/mark-read")).toEqual(["POST /api/chat/mark-read"]);
    expect(bubbles()).toEqual(["早", "午安"]);
    await leaveAndReturn();
  });

  it.each([
    ["the stream has been silent", () => {}],
    [
      "heartbeats that queued up arrive before the page is told it is back",
      () => {
        FakeEventSource.last.heartbeat();
        FakeEventSource.last.heartbeat();
      },
    ],
  ])("returning to the page after a gap, where %s → one resync, and the missed changes show", async (_how, wake) => {
    await openConsole("#office/chat/mira");
    const cost = await costOf(() => {
      leavePage();
      station.roster = [MIRA, { ...KYLE, name: "Kyla" }, worker({ task_title: "改過的標題" })];
      station.chat = [{ id: "c-1", from: "mira", to: "owner", body: "背景時送來的", ts: 1_790_000_001 }];
      station.openTasks = { mira: 5 };
      clockAhead += 600_000;
      wake();
      returnToPage();
    });
    // Reading the thread on screen marks it read; the channel status poll fell
    // due while the page was hidden.
    expect(cost).toEqual([...OFFICE_RESYNC, "POST /api/chat/mark-read", CHANNEL_STATUS].sort());
    expect(memberNames()).toEqual(["Mira", "Kyla"]);
    expect(bubbles()).toEqual(["背景時送來的"]);
    expect(screen.getByTestId("chat-header-tasks-badge").textContent).toBe("5");
  });

  it("one member event on Office → one roster read and the badge total", async () => {
    await openConsole("#office/chat/mira");
    station.roster = [MIRA, { ...KYLE, name: "Kyla" }, worker({})];
    expect(await costOf(event("member", { id: "m-kyle" }))).toEqual([UNREAD_TOTAL, ROSTER].sort());
    expect(memberNames()).toEqual(["Mira", "Kyla"]);
  });

  it("several member events at once → one roster read", async () => {
    await openConsole("#office/chat/mira");
    station.roster = [{ ...MIRA, name: "Mirai" }, { ...KYLE, name: "Kyla" }, worker({})];
    expect(
      await costOf(() => {
        event("member", { id: "mira" })();
        event("member", { id: "m-kyle" })();
        event("member", { id: "ow-7" })();
      }),
    ).toEqual([UNREAD_TOTAL, ROSTER].sort());
    expect(memberNames()).toEqual(["Mirai", "Kyla"]);
  });

  it("member events while the roster is being read → one more read of each after it, which shows the last change", async () => {
    await openConsole("#office/chat/mira");
    let release = () => {};
    held = { request: ROSTER, until: new Promise((r) => (release = r)) };
    const cost = await costOf(() => {
      void (async () => {
        for (const name of ["Kyla", "Kylie", "Kyra"]) {
          station.roster = [MIRA, { ...KYLE, name }, worker({})];
          event("member", { id: "m-kyle" })();
          await new Promise((r) => setTimeout(r, 5));
        }
        held = null;
        release();
      })();
    });
    expect(cost).toEqual([UNREAD_TOTAL, ROSTER].sort());
    expect(await costOver(2_000)).toEqual([UNREAD_TOTAL, ROSTER].sort());
    expect(memberNames()).toEqual(["Mira", "Kyra"]);
  });

  it("fifteen members dropping together and back over the next seconds → three rounds of two reads, and all show online", async () => {
    const fleet: Row[] = Array.from({ length: 15 }, (_, i) => ({ ...KYLE, id: `m-${i}`, name: `K${i}` }));
    station.roster = [...fleet];
    await openConsole("#office/chat/m-0");
    requests = [];
    const become = (i: number, presence: string) => {
      station.roster = station.roster.map((m) => (m.id === `m-${i}` ? { ...m, presence } : m));
      event("member", { id: `m-${i}` })();
    };
    await act(async () => {
      for (let i = 0; i < 15; i++) {
        become(i, "offline");
        await new Promise((r) => setTimeout(r, 5));
      }
      await new Promise((r) => setTimeout(r, 1_000));
      for (let i = 0; i < 15; i++) {
        become(i, "online");
        await new Promise((r) => setTimeout(r, 100));
      }
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 2_100));
    });
    expect([...requests].sort()).toEqual(
      [UNREAD_TOTAL, UNREAD_TOTAL, UNREAD_TOTAL, ROSTER, ROSTER, ROSTER].sort(),
    );
    expect(presences()).toEqual(Array(15).fill("online-awake"));
  }, 15_000);

  it("going to another page while a member event waits for its read → that page reads at once and shows it", async () => {
    await openConsole("#office/chat/mira");
    await costOf(event("member", { id: "m-kyle" }));
    station.roster = [MIRA, KYLE, worker({ task_title: "改過的標題" })];
    expect(await costOf(event("member", { id: "ow-7" }))).toEqual([]);

    expect(await costOf(go("#replies"))).toEqual([ROSTER]);
    expect(cardText("rc-1")).toBe("#T-42自由代辦改過的標題");
  });

  it("a roster read lost with the connection → read again as soon as the stream is back, without waiting for it", async () => {
    await openConsole("#office/chat/mira");
    held = { request: ROSTER, until: new Promise(() => {}) };
    await costOf(event("member", { id: "m-kyle" }));
    act(() => FakeEventSource.last.drop());
    held = null;
    station.roster = [MIRA, { ...KYLE, name: "Kyla" }, worker({})];
    expect(await costOf(() => FakeEventSource.last.open())).toEqual(
      [...OFFICE_RESYNC, "GET /api/version"].sort(),
    );
    expect(memberNames()).toEqual(["Mira", "Kyla"]);
  });

  it("one member event on Ask → one roster read and the badge total, however many cards the member has", async () => {
    await openConsole("#replies");
    station.roster = [MIRA, KYLE, worker({ task_id: "T-43", task_no: "T-43", task_title: "下一張" })];
    expect(await costOf(event("member", { id: "ow-7" }))).toEqual([UNREAD_TOTAL, ROSTER].sort());
    expect([cardText("rc-1"), cardText("rc-2")]).toEqual(["#T-43自由代辦下一張", "#T-43自由代辦下一張"]);
  });

  it("the member event of a release on Ask → one read by id on top, and the cards drop the task", async () => {
    await openConsole("#replies");
    station.roster = [MIRA, KYLE];
    station.gone = [worker({ status: "released" })];
    expect(await costOf(event("member", { id: "ow-7" }))).toEqual(
      [UNREAD_TOTAL, ROSTER, "GET /api/members/ow-7"].sort(),
    );
    expect([cardText("rc-1"), cardText("rc-2")]).toEqual([null, null]);
    expect(screen.getAllByTestId("reply-card-asker-name").map((el) => el.textContent)).toEqual(["O-7", "O-7"]);
  });

  it("one task event on Ask → one roster read for every card of that member", async () => {
    await openConsole("#replies");
    station.roster = [MIRA, KYLE, worker({ task_title: "改過的標題" })];
    // Neither card is about this task, so the cards are not read.
    expect(await costOf(event("task", { id: "T-42", status: "in_progress" }))).toEqual(
      [ROSTER, TASK_BADGE].sort(),
    );
    expect([cardText("rc-1"), cardText("rc-2")]).toEqual([
      "#T-42自由代辦改過的標題",
      "#T-42自由代辦改過的標題",
    ]);
  });

  it("five task events within two seconds on Ask → each is read at once, and each new title shows", async () => {
    await openConsole("#replies");
    for (const title of ["一", "二", "三", "四", "五"]) {
      station.roster = [MIRA, KYLE, worker({ task_title: title })];
      expect(await costOf(event("task", { id: "T-42", status: "in_progress" }))).toEqual([ROSTER, TASK_BADGE].sort());
      expect(cardText("rc-1")).toBe(`#T-42自由代辦${title}`);
    }
  });

  it("one event of a task a waiting card is about → the cards are read too, and the new title shows", async () => {
    station.cards = [card("rc-1", "m-kyle", { id: "T-50", title: "舊標題" })];
    await openConsole("#replies");
    station.cards = [card("rc-1", "m-kyle", { id: "T-50", title: "新標題" })];
    // No card is an outsource member's, so Ask shows no worker's task: the
    // roster is not read, though ow-7 is on it.
    expect(await costOf(event("task", { id: "T-50", status: "in_progress" }))).toEqual(
      [TASK_BADGE, WAITING_CARDS, CARD_BADGE].sort(),
    );
    expect(document.querySelector('[data-reply-card-id="rc-1"]')?.textContent).toContain("新標題");
  });

  // The trial site: no outsource member, and the waiting cards are staff asks
  // about the tasks being edited. Each event costs the task badge and the cards.
  const staffCards = () =>
    ["T-2", "T-3", "T-4", "T-5", "T-6"].map((id, i) =>
      card(`rc-${i + 1}`, i % 2 ? "m-kyle" : "mira", { id, title: `${id} 舊` }),
    );
  const retitle = (id: string) => {
    station.cards = station.cards.map((c) => (c.task?.id === id ? { ...c, task: { id, title: `${id} 新` } } : c));
  };
  const cardTitles = () =>
    station.cards.map((c) => document.querySelector(`[data-reply-card-id="${c.id}"]`)?.textContent?.includes(`${c.task!.id} 新`));

  it("five task events one after another on Ask with no outsource member → no roster read, three reads each", async () => {
    station.roster = [MIRA, KYLE];
    station.cards = staffCards();
    await openConsole("#replies");
    for (const id of ["T-2", "T-3", "T-4", "T-5", "T-6"]) {
      retitle(id);
      expect(await costOf(event("task", { id, status: "in_progress" }))).toEqual(
        [TASK_BADGE, WAITING_CARDS, CARD_BADGE].sort(),
      );
    }
    expect(cardTitles()).toEqual([true, true, true, true, true]);
  });

  it("five task events at once on Ask with no outsource member → no roster read; the badge and the cards once", async () => {
    station.roster = [MIRA, KYLE];
    station.cards = staffCards();
    await openConsole("#replies");
    const ids = ["T-2", "T-3", "T-4", "T-5", "T-6"];
    ids.forEach(retitle);
    expect(await costOf(() => ids.forEach((id) => event("task", { id, status: "in_progress" })()))).toEqual(
      [TASK_BADGE, WAITING_CARDS, CARD_BADGE].sort(),
    );
    expect(cardTitles()).toEqual([true, true, true, true, true]);
  });

  it("five task events one after another on Office with no outsource member → no roster read", async () => {
    station.roster = [MIRA, KYLE];
    station.cards = staffCards();
    await openConsole("#office/chat/mira");
    for (const id of ["T-2", "T-3", "T-4", "T-5", "T-6"]) {
      expect(await costOf(event("task", { id, status: "in_progress" }))).toEqual(
        [TASK_BADGE, OPEN_TASKS_BY_MEMBER, WAITING_CARDS, CARD_BADGE].sort(),
      );
    }
  });

  it("a task event while the read that brings the first outsource row is in flight → one more read after it, which shows the change", async () => {
    station.roster = [MIRA, KYLE];
    await openConsole("#office/chat/mira");
    fireEvent.click(screen.getByTestId("office-tab-outsource"));
    let release = () => {};
    held = { request: ROSTER, until: new Promise((r) => (release = r)) };
    const cost = await costOf(() => {
      void (async () => {
        station.roster = [MIRA, KYLE, worker({ task_title: "指派時" })];
        event("member", { id: "ow-7" })();
        await new Promise((r) => setTimeout(r, 5));
        station.roster = [MIRA, KYLE, worker({ task_title: "讀取途中改的" })];
        event("task", { id: "T-42", status: "in_progress" })();
        await new Promise((r) => setTimeout(r, 5));
        held = null;
        release();
      })();
    });
    expect(cost).toEqual([UNREAD_TOTAL, ROSTER, ROSTER, TASK_BADGE, OPEN_TASKS_BY_MEMBER].sort());
    expect(workerRow().task).toBe("讀取途中改的");
  });

  it("an outsource member on the roster asks nothing on Ask → a task event reads no roster; once their card arrives it does", async () => {
    station.cards = [card("rc-1", "m-kyle")];
    await openConsole("#replies");
    expect(await costOf(event("task", { id: "T-42", status: "in_progress" }))).toEqual([TASK_BADGE]);
    // Their card arrives: the task they now show was changed unseen, so it is read.
    station.cards = [card("rc-1", "m-kyle"), card("rc-2", "ow-7")];
    station.roster = [MIRA, KYLE, worker({ task_title: "沒看到的改動" })];
    expect(await costOf(event("reply_card", { id: "rc-2" }))).toEqual([ROSTER, WAITING_CARDS, CARD_BADGE].sort());
    expect(cardText("rc-2")).toBe("#T-42自由代辦沒看到的改動");
    station.roster = [MIRA, KYLE, worker({ task_title: "再改" })];
    expect(await costOf(event("task", { id: "T-42", status: "in_progress" }))).toEqual([ROSTER, TASK_BADGE].sort());
    expect(cardText("rc-2")).toBe("#T-42自由代辦再改");
  });

  it("the outsource member assigned while no row existed → the member event brings the row, and the next task event is read", async () => {
    station.roster = [MIRA, KYLE];
    await openConsole("#office/chat/mira");
    fireEvent.click(screen.getByTestId("office-tab-outsource"));
    expect(await costOf(event("task", { id: "T-42", status: "in_progress" }))).toEqual(
      [TASK_BADGE, OPEN_TASKS_BY_MEMBER].sort(),
    );
    station.roster = [MIRA, KYLE, worker({})];
    expect(await costOf(event("member", { id: "ow-7" }))).toEqual([UNREAD_TOTAL, ROSTER].sort());
    expect(workerRow().task).toBe("補上清單");
    station.roster = [MIRA, KYLE, worker({ task_title: "改名了" })];
    expect(await costOf(event("task", { id: "T-42", status: "in_progress" }))).toEqual(
      [ROSTER, TASK_BADGE, OPEN_TASKS_BY_MEMBER].sort(),
    );
    expect(workerRow().task).toBe("改名了");
  });

  it("the read that should bring the first outsource row fails → the next task event reads the roster again, and the row shows", async () => {
    station.roster = [MIRA, KYLE];
    await openConsole("#office/chat/mira");
    fireEvent.click(screen.getByTestId("office-tab-outsource"));
    station.roster = [MIRA, KYLE, worker({ task_title: "指派時" })];
    refused = [ROSTER];
    expect(await costOf(event("member", { id: "ow-7" }))).toEqual([UNREAD_TOTAL, ROSTER].sort());
    expect(workerRow().task).toBeUndefined();
    refused = [];
    station.roster = [MIRA, KYLE, worker({ task_title: "失敗後改的" })];
    expect(await costOf(event("task", { id: "T-42", status: "in_progress" }))).toEqual(
      [ROSTER, TASK_BADGE, OPEN_TASKS_BY_MEMBER].sort(),
    );
    expect(workerRow().task).toBe("失敗後改的");
  });

  it("one message sent to an outsource member and answered → that member is read once per change of the badge", async () => {
    await openConsole("#office/chat/ow-7");
    fireEvent.click(screen.getByTestId("office-tab-outsource"));
    const box = document.querySelector<HTMLTextAreaElement>(".chat__input")!;

    fireEvent.change(box, { target: { value: "進度如何？" } });
    expect(await costOf(() => fireEvent.click(document.querySelector(".chat__send")!))).toEqual(
      ["POST /api/chat", thread("ow-7"), RECEIPTS, "POST /api/chat/mark-read"].sort(),
    );
    // The read after the send already went out after the message was stored.
    expect(await costOf(event("chat", { id: "c-1", from: "owner", to: "ow-7" }))).toEqual([]);
    expect(bubbles()).toEqual(["進度如何？"]);

    station.chat.push({ id: "c-2", from: "ow-7", to: "owner", body: "快好了", ts: 1_790_000_009 });
    station.roster = [MIRA, KYLE, worker({ unread_count: 1 })];
    expect(await costOf(event("chat", { id: "c-2", from: "ow-7", to: "owner" }))).toEqual(
      [
        thread("ow-7"),
        RECEIPTS,
        UNREAD_TOTAL,
        "GET /api/members/ow-7",
        "POST /api/chat/mark-read",
      ].sort(),
    );
    expect(bubbles()).toEqual(["進度如何？", "快好了"]);

    expect(
      await costOf(event("chat_read", { reader: "owner", peer: "ow-7", last_read_ts: 1_790_000_009 })),
    ).toEqual([UNREAD_TOTAL, "GET /api/members/ow-7"].sort());
    expect(workerRow().unread).toBe("");
  });

  it("a message arriving on Ask reads no member, and Office opens on the right badges", async () => {
    await openConsole("#office/chat/mira");
    await costOf(go("#replies"));
    station.roster = [MIRA, { ...KYLE, unread_count: 3 }, worker({ unread_count: 1 })];
    expect(await costOf(event("chat", { id: "c-1", from: "m-kyle", to: "owner" }))).toEqual([UNREAD_TOTAL]);

    expect(await costOf(go("#office/chat/mira"))).toEqual(
      [
        ROSTER,
        thread("mira"),
        RECEIPTS,
        MIRA_REMINDERS,
        "GET /api/chat/groups",
        "GET /api/task-manuals",
      ].sort(),
    );
    expect(
      [...document.querySelectorAll(".member-card")].map((el) => el.querySelector(".member-card__unread-slot")?.textContent),
    ).toEqual(["", "3"]);
  });

  it("with no panel open, members reporting usage cost nothing; the panel opened next reads it once and then follows it", async () => {
    const reports = (context_pct: number, cost: number) => {
      station.roster = [MIRA, KYLE, worker({ context_pct, cost, machine: "舊書房" })];
      event("context", null)();
      event("monitoring", null)();
    };
    station.roster = [MIRA, KYLE, worker({ context_pct: 40, cost: 1, machine: "舊書房" })];
    await openConsole("#office/chat/mira");
    expect(await costOf(() => reports(55, 2))).toEqual([]);
    expect(await costOf(() => reports(60, 3))).toEqual([]);

    expect((await costOf(go("#office/worker/ow-7"))).filter((r) => r === ROSTER)).toEqual([ROSTER]);
    expect(outsourcePanel()).toEqual({ machine: "舊書房", context: "60%", cost: "$3", moving: null });

    expect(await costOf(() => [85, 90, 92].forEach((pct) => reports(pct, 10)))).toEqual([]);
    expect(await costOver(2_000)).toEqual([ROSTER]);
    expect(outsourcePanel()).toEqual({ machine: "舊書房", context: "92%", cost: "$10", moving: null });

    await costOf(go("#office/chat/mira"));
    expect(await costOf(() => reports(95, 11))).toEqual([]);
  }, 15_000);

  it("an outsource member reports its context, which sends only a context event, while its panel is open → the panel shows it", async () => {
    station.roster = [MIRA, KYLE, worker({ context_pct: 40, cost: 1, machine: "舊書房" })];
    await openConsole("#office/worker/ow-7");
    expect(outsourcePanel()).toEqual({ machine: "舊書房", context: "40%", cost: "$1", moving: null });

    station.roster = [MIRA, KYLE, worker({ context_pct: 85, cost: 1, machine: "舊書房" })];
    expect(await costOf(event("context", null))).toEqual([ROSTER]);
    expect(outsourcePanel()).toEqual({ machine: "舊書房", context: "85%", cost: "$1", moving: null });
  });

  it("a task event naming no bound task while the open panel's roster read is unanswered → no second roster read", async () => {
    await openConsole("#office/worker/ow-7");
    let release = () => {};
    held = { request: ROSTER, until: new Promise((r) => (release = r)) };
    expect(await costOf(event("context", null))).toEqual([ROSTER]);
    held = null;
    expect((await costOf(event("task", { id: "T-99", status: "in_progress" }))).filter((r) => r === ROSTER)).toEqual([]);
    expect(await costOf(release)).toEqual([]);
  });

  it("a staff member's model call succeeds while its panel is open → the panel says so", async () => {
    const lastSuccess = (secondsAgo: number) => {
      station.roster = [MIRA, { ...KYLE, model_call_last_success_ts: Date.now() / 1000 - secondsAgo }, worker({})];
    };
    lastSuccess(7_230);
    await openConsole("#office/member/m-kyle");
    expect(panelText("mp-model-call-last-success")).toBe("2h 前");
    lastSuccess(70);
    expect(await costOf(event("monitoring", null))).toEqual([ROSTER]);
    expect(panelText("mp-model-call-last-success")).toBe("1m 前");
  });

  it("entering Tasks while a roster read is in flight, after a task event no view on screen followed → the @ list shows the new task title", async () => {
    station.tasks = [{
      id: "t-1", task_no: "T-1", title: "可傳話的", status: "in_progress", priority: "mid",
      executor_kind: "staff", executor_id: "mira", progress_done: 0, progress_total: 0,
    }];
    await openConsole("#lore");
    let release = () => {};
    held = { request: ROSTER, until: new Promise((r) => (release = r)) };
    expect(await costOf(event("member", { id: "m-kyle" }))).toContain(ROSTER);
    held = null;
    station.roster = [MIRA, KYLE, worker({ task_title: "改過的標題" })];
    expect(await costOf(event("task", { id: "T-42", status: "in_progress" }))).not.toContain(ROSTER);
    expect(await costOf(go("#tasks"))).not.toContain(ROSTER);

    expect(await costOf(release)).toEqual([ROSTER]);
    fireEvent.change(screen.getByTestId("task-msg-input"), { target: { value: "@T-42" } });
    expect([...document.querySelectorAll('[role="option"]')].map((o) => o.textContent)).toEqual([
      "O-7T-42改過的標題",
    ]);
  });

  it("entering Tasks after a task event no view on screen followed, where the roster read fails under a healthy stream → returning to the page reads it, and the @ list shows the new task title", async () => {
    station.tasks = [{
      id: "t-1", task_no: "T-1", title: "可傳話的", status: "in_progress", priority: "mid",
      executor_kind: "staff", executor_id: "mira", progress_done: 0, progress_total: 0,
    }];
    await openConsole("#lore");
    station.roster = [MIRA, KYLE, worker({ task_title: "改過的標題" })];
    expect(await costOf(event("task", { id: "T-42", status: "in_progress" }))).not.toContain(ROSTER);
    refused = [ROSTER];
    expect(await costOf(go("#tasks"))).toContain(ROSTER);
    refused = [];
    const leaveAndReturn = () => {
      leavePage();
      returnToPage();
    };

    expect(await costOf(leaveAndReturn)).toEqual([ROSTER]);
    fireEvent.change(screen.getByTestId("task-msg-input"), { target: { value: "@T-42" } });
    expect([...document.querySelectorAll('[role="option"]')].map((o) => o.textContent)).toEqual([
      "O-7T-42改過的標題",
    ]);
    expect(await costOf(leaveAndReturn)).toEqual([]);
  });

  it("a task event on Office naming a task no outsource member is bound to → no roster read; their own task's event still reads it and shows", async () => {
    await openConsole("#office/chat/mira");
    fireEvent.click(screen.getByTestId("office-tab-outsource"));
    await settle();
    expect(await costOf(event("task", { id: "T-99", status: "in_progress" }))).toEqual(
      [TASK_BADGE, OPEN_TASKS_BY_MEMBER].sort(),
    );
    expect(workerRow().task).toBe("補上清單");
    station.roster = [MIRA, KYLE, worker({ task_title: "改過的標題" })];
    expect(await costOf(event("task", { id: "T-42", status: "in_progress" }))).toEqual(
      [ROSTER, TASK_BADGE, OPEN_TASKS_BY_MEMBER].sort(),
    );
    expect(workerRow().task).toBe("改過的標題");
    // A task event that names nothing (the due-soon lead) cannot be ruled out,
    // by the roster or by the cards.
    station.roster = [MIRA, KYLE, worker({ task_title: "再改" })];
    expect(await costOf(event("task", null))).toEqual(
      [ROSTER, TASK_BADGE, OPEN_TASKS_BY_MEMBER, WAITING_CARDS, CARD_BADGE].sort(),
    );
    expect(workerRow().task).toBe("再改");
  });

  it("the event of a sent message arriving before its POST returns → no read of its own; the read after the send shows it", async () => {
    await openConsole("#office/chat/ow-7");
    const box = document.querySelector<HTMLTextAreaElement>(".chat__input")!;
    fireEvent.change(box, { target: { value: "先到的事件" } });
    let release = () => {};
    held = { request: "POST /api/chat", until: new Promise((r) => (release = r)) };
    expect(await costOf(() => fireEvent.click(document.querySelector(".chat__send")!))).toEqual(["POST /api/chat"]);
    held = null;
    expect(await costOf(event("chat", { id: "c-1", from: "owner", to: "ow-7" }))).toEqual([]);
    expect(await costOf(release)).toEqual([thread("ow-7"), RECEIPTS, "POST /api/chat/mark-read"].sort());
    expect(bubbles()).toEqual(["先到的事件"]);
  });

  it("近期已回覆 opened on Ask, then another page → reply_card events read no handled list; Ask opens it afresh", async () => {
    const ANSWERED = "GET /api/reply-cards?status=answered";
    const EXPIRED = "GET /api/reply-cards?status=expired";
    await openConsole("#replies");
    expect(await costOf(() => fireEvent.click(screen.getByTestId("replies-tab-answered")))).toEqual(
      [ANSWERED, EXPIRED].sort(),
    );
    expect(await costOf(event("reply_card", { id: "rc-1" }))).toEqual(
      [WAITING_CARDS, CARD_BADGE, ANSWERED, EXPIRED].sort(),
    );

    await costOf(go("#office/chat/mira"));
    expect(await costOf(event("reply_card", { id: "rc-1" }))).toEqual([WAITING_CARDS, CARD_BADGE].sort());

    station.cards = [
      ...station.cards,
      { ...card("rc-3", "m-kyle"), status: "answered", answered_ts: Math.floor(Date.now() / 1000) - 60 },
    ];
    await costOf(go("#replies"));
    expect(await costOf(() => fireEvent.click(screen.getByTestId("replies-tab-answered")))).toEqual(
      [ANSWERED, EXPIRED].sort(),
    );
    expect(document.querySelector('[data-reply-card-id="rc-3"]')).not.toBeNull();
  });

  it("a handled-list read that failed on Ask, then another page → returning to the page does not bring the handled reads back", async () => {
    const ANSWERED = "GET /api/reply-cards?status=answered";
    await openConsole("#replies");
    await costOf(() => fireEvent.click(screen.getByTestId("replies-tab-answered")));
    refused = [ANSWERED];
    await costOf(event("reply_card", { id: "rc-1" }));
    refused = [];

    await costOf(go("#office/chat/mira"));
    expect(
      await costOf(() => {
        leavePage();
        returnToPage();
      }),
    ).toEqual([]);
    expect(await costOf(event("reply_card", { id: "rc-1" }))).toEqual([WAITING_CARDS, CARD_BADGE].sort());
  });

  it("Ask entered again after leaving it, and 近期已回覆's read fails → returning to the page reads it again", async () => {
    const ANSWERED = "GET /api/reply-cards?status=answered";
    const EXPIRED = "GET /api/reply-cards?status=expired";
    await openConsole("#replies");
    await costOf(() => fireEvent.click(screen.getByTestId("replies-tab-answered")));
    await costOf(go("#office/chat/mira"));

    station.cards = [
      ...station.cards,
      { ...card("rc-3", "m-kyle"), status: "answered", answered_ts: Math.floor(Date.now() / 1000) - 60 },
    ];
    await costOf(go("#replies"));
    refused = [ANSWERED];
    await costOf(() => fireEvent.click(screen.getByTestId("replies-tab-answered")));
    refused = [];
    expect(document.querySelector('[data-reply-card-id="rc-3"]')).toBeNull();

    expect(
      await costOf(() => {
        leavePage();
        returnToPage();
      }),
    ).toEqual([ANSWERED, EXPIRED].sort());
    expect(document.querySelector('[data-reply-card-id="rc-3"]')).not.toBeNull();
  });

  it("a handled-list read still unanswered when Ask is left → its answer does not bring the handled reads back", async () => {
    const ANSWERED = "GET /api/reply-cards?status=answered";
    await openConsole("#replies");
    await costOf(() => fireEvent.click(screen.getByTestId("replies-tab-answered")));
    let release = () => {};
    held = { request: ANSWERED, until: new Promise((r) => (release = r)) };
    await costOf(event("reply_card", { id: "rc-1" }));
    held = null;

    await costOf(go("#office/chat/mira"));
    expect(await costOf(release)).toEqual([]);
    expect(await costOf(event("reply_card", { id: "rc-1" }))).toEqual([WAITING_CARDS, CARD_BADGE].sort());
  });

  it("a task type renamed → the outsource list shows the new name", async () => {
    const taskType = () => screen.getByTestId("outsource-type-ow-7").textContent;
    station.roster = [MIRA, KYLE, worker({ task_type_key: "tm-1", task_type_name: "類型甲" })];
    await openConsole("#office/chat/mira");
    fireEvent.click(screen.getByTestId("office-tab-outsource"));
    await settle();
    expect(taskType()).toBe("類型甲");
    station.roster = [MIRA, KYLE, worker({ task_type_key: "tm-1", task_type_name: "類型乙" })];
    expect(await costOf(event("task_manual", { id: "tm-1" }))).toEqual([ROSTER, "GET /api/task-manuals"].sort());
    expect(taskType()).toBe("類型乙");
  });

  it("two task-type reads whose answers arrive in the wrong order → the auto-join list keeps the newer names", async () => {
    station.groups = [{ id: "g-1", tab: "outsource", name: "審查", member_ids: ["ow-7"], task_type_keys: [] }];
    station.taskTypes = [{ type_key: "tm-1", display_name: "類型甲" }];
    await openConsole("#office/chat/mira");
    fireEvent.click(screen.getByTestId("office-tab-outsource"));
    fireEvent.click(screen.getByTestId("chat-group-more-g-1"));
    fireEvent.click(screen.getByTestId("chat-group-menu-autojoin"));
    const choices = () => [...screen.getByTestId("chat-group-autojoin").querySelectorAll("[role='checkbox']")].map((el) => el.textContent);
    expect(choices()).toEqual(["類型甲"]);

    let release = () => {};
    held = { request: "GET /api/task-manuals", until: new Promise((r) => (release = r)) };
    station.taskTypes = [{ type_key: "tm-1", display_name: "類型乙" }];
    await costOf(event("task_manual", { id: "tm-1" }));
    held = null;
    station.taskTypes = [{ type_key: "tm-1", display_name: "類型丙" }];
    await costOf(event("task_manual", { id: "tm-1" }));
    expect(choices()).toEqual(["類型丙"]);
    release();
    await settle();
    expect(choices()).toEqual(["類型丙"]);
  });

  const ON_THE_MACHINE = { machine: "舊書房", actual_machine: "m-1", desired_machine_id: "m-1", context_pct: 40, cost: 1 };

  it("a machine renamed on Monitor → that member's panel shows the new name and nobody moving", async () => {
    station.roster = [MIRA, KYLE, worker(ON_THE_MACHINE)];
    await openConsole("#monitor");
    fireEvent.click(screen.getByRole("button", { name: "機器操作（舊書房）" }));
    fireEvent.click(screen.getByTestId("mon-rename-btn"));
    const field = screen.getByRole("textbox", { name: "機器改名" });
    fireEvent.change(field, { target: { value: "新書房" } });
    expect(await costOf(() => fireEvent.keyDown(field, { key: "Enter" }))).toEqual(
      ["PATCH /api/machines/m-1", MACHINES, ROSTER].sort(),
    );

    await costOf(go("#office/worker/ow-7"));
    expect(outsourcePanel()).toEqual({ machine: "新書房", context: "40%", cost: "$1", moving: null });
  });

  it("an account renamed on Monitor → the roster, which names the account of each outsource member, is read again", async () => {
    await openConsole("#monitor");
    fireEvent.click(screen.getByRole("button", { name: "帳號改名" }));
    const field = screen.getByRole("textbox", { name: "帳號改名" });
    fireEvent.change(field, { target: { value: "帳號乙" } });
    expect(await costOf(() => fireEvent.keyDown(field, { key: "Enter" }))).toEqual(
      ["PATCH /api/accounts/acc-1", "GET /api/monitoring", ROSTER].sort(),
    );
  });

  it("a machine renamed in another tab, which no event says → the panel opened next shows the new name and nobody moving, and follows a later rename", async () => {
    const renamedElsewhere = (name: string) => {
      station.machines = [{ machine_id: "m-1", display_name: name, online: true }];
      station.roster = [MIRA, KYLE, worker({ ...ON_THE_MACHINE, machine: name })];
    };
    station.roster = [MIRA, KYLE, worker(ON_THE_MACHINE)];
    await openConsole("#office/chat/mira");
    renamedElsewhere("新書房");
    expect(await costOf(go("#office/worker/ow-7"))).not.toContain(ROSTER);
    expect(outsourcePanel()).toEqual({ machine: "新書房", context: "40%", cost: "$1", moving: null });

    renamedElsewhere("大書房");
    expect(await costOf(event("monitoring", null))).toEqual([ROSTER]);
    expect(outsourcePanel().moving).toBeNull();
    // The machine list follows telemetry at most every five seconds.
    await costOver(5_000);
    expect(outsourcePanel()).toEqual({ machine: "大書房", context: "40%", cost: "$1", moving: null });
  }, 15_000);

  it("a task event while the badge's read is unanswered → one more read once it is, and the badge shows the newer total", async () => {
    await openConsole("#office/chat/mira");
    const badge = () => document.querySelector('[data-testid="tasks-badge"]')?.textContent;
    expect(badge()).toBe("1");
    let release = () => {};
    station.open = 4;
    held = { request: TASK_BADGE, until: new Promise((r) => (release = r)) };
    await costOf(event("task", { id: "T-1", status: "in_progress" }));
    held = null;
    station.open = 7;
    expect(await costOf(event("task", { id: "T-2", status: "in_progress" }))).toEqual([OPEN_TASKS_BY_MEMBER]);
    expect(badge()).toBe("1");
    expect(await costOf(release)).toEqual([TASK_BADGE]);
    expect(badge()).toBe("7");
  });

  it("a roster read that is never answered → a page opened meanwhile still gets its members, and later events still show", async () => {
    await openConsole("#office/chat/mira");
    held = { request: ROSTER, until: new Promise(() => {}) };
    await costOf(event("member", { id: "m-kyle" }));
    held = null;
    station.roster = [MIRA, { ...KYLE, name: "Kyla" }, worker({})];
    await costOf(go("#replies"));
    await costOf(go("#office/chat/mira"));
    await costOver(5_000);
    expect(memberNames()).toEqual(["Mira", "Kyla"]);

    station.roster = [MIRA, { ...KYLE, name: "Kylie" }, worker({})];
    await costOf(event("member", { id: "m-kyle" }));
    await costOver(2_000);
    expect(memberNames()).toEqual(["Mira", "Kylie"]);
  }, 15_000);

  it("signing in as somebody else shows none of the previous session's members", async () => {
    await openConsole("#office/chat/mira");
    expect(memberNames()).toEqual(["Mira", "Kyle"]);
    await act(async () => handleUnauthorized());
    await settle();

    station.roster = [{ ...MIRA, name: "Nora" }];
    fireEvent.change(document.querySelector('input[type="password"]')!, { target: { value: "pw" } });
    requests = [];
    const seen: string[] = [];
    const watch = new MutationObserver(() => seen.push(document.body.textContent ?? ""));
    watch.observe(document.body, { childList: true, subtree: true, characterData: true });
    await act(async () => {
      fireEvent.submit(document.querySelector("form")!);
    });
    await settle();
    act(() => FakeEventSource.last.open());
    await settle();
    watch.disconnect();

    expect(memberNames()).toEqual(["Nora"]);
    expect(seen.filter((text) => text.includes("Kyle"))).toEqual([]);
    expect([...requests].sort()).toEqual(
      // GET / is the sign-in page finding out whether this station has the channel.
      [...OFFICE_LOAD, "GET /", "POST /api/login"].sort(),
    );
    expect(FakeEventSource.last.url).toBe("/api/events?token=next-owner-jwt");
  });
});
