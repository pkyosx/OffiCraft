// Inter-agent (agent↔agent) chat rendering.
//
// Three requirements are locked here:
//   1. VISIBLE TO BOTH PARTIES + correct attribution: an A→B message shown in a
//      window whose peer is B must be labeled with its TRUE sender (A), not the
//      window peer. (The backend `?with=<id>` filter already returns the message
//      to both A's and B's threads; the FE must attribute it honestly.)
//   2. COLLAPSED BY DEFAULT: consecutive inter-agent messages fold into one
//      collapsible block, collapsed on first render (owner opts in to expand).
//      Owner↔agent messages stay expanded/normal.
//   3. DIRECTION LABEL: when a message's RECIPIENT is not the owner (both
//      directions of an agent↔agent exchange), the sender label spells out
//      "Sender → Recipient" — members message DIFFERENT agents, so the plain
//      sender name is ambiguous. Recipient-is-owner messages keep the plain
//      sender name; an id missing from the roster falls back to the raw id.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, fireEvent, act } from "@testing-library/react";
import { toChatMessage } from "../api/mappers";
import { I18nProvider } from "../i18n";
import { ChatArea } from "./ChatArea";
import type { Member } from "../types";
import type { ChatMessage, OutsourceWorkerView } from "../api/adapter";

// Window peer = agent "b" (Beto). Owner id is "owner".
let messages: ChatMessage[] = [];
let peerLastReadTs = 0;

// Unlisted-identity cache: the REAL hook lazily fetches
// GET /api/members/{id}; here it is a fixed map (the hook has its
// own tests) — "ow-rel" is a RELEASED worker and "m-left" a dismissed staff
// member, each resolvable only through it.
const UNLISTED_NAMES: Record<string, string> = { "ow-rel": "R-2", "m-left": "阿哲" };
// Every id the thread hands to the per-id read.
const lookedUp = new Set<string>();
vi.mock("../hooks/useWorkerCodenames", () => ({
  useWorkerCodenames: (ids: readonly string[]) => {
    ids.forEach((id) => lookedUp.add(id));
    return new Map(ids.filter((id) => id in UNLISTED_NAMES).map((id) => [id, UNLISTED_NAMES[id]]));
  },
}));
// Stable across renders like the real hook's useCallbacks: a fresh function per
// render would re-run the jump effect on its own and hide a missing dependency.
const chatFns = vi.hoisted(() => ({
  loadAround: vi.fn(() => Promise.resolve("found" as const)),
  resetToLatest: vi.fn(() => Promise.resolve()),
}));
vi.mock("../hooks/useChat", () => ({
  useChat: () => ({
    messages,
    peerLastReadTs,
    send: vi.fn(() => Promise.resolve()),
    markRead: vi.fn(() => Promise.resolve()),
    loadAround: chatFns.loadAround,
    resetToLatest: chatFns.resetToLatest,
  }),
}));

function mkMember(id: string, name: string): Member {
  return {
    id,
    name,
    role: "assistant",
    status: "online",
    lifecycle: "online",
    model: "opus",
    effort: "medium",
    kind: "staff",
    desiredMachineId: "",
    machine: null,
    account: null,
    contextPct: null,
    estimatedCost: null,
    bankedCost: null,
    terminalAttachCommand: `tmux -L officraft attach -t member-${id}`,
    refocusSince: null,
    lastOp: "",
    lastOpOk: null,
    lastOpLog: "",
    lastOpAt: null,
    unreadCount: 0,
  };
}

const beto = mkMember("b", "Beto");
const alma = mkMember("a", "Alma");

const workerX1: OutsourceWorkerView = {
  id: "ow-533c0c4f9dba",
  codename: "X-1",
  model: "opus",
  effort: "high",
  taskId: "t-1",
};

function renderChat() {
  return render(
    <I18nProvider>
      <ChatArea key={beto.id} member={beto} members={[beto, alma]} workers={[workerX1]} />
    </I18nProvider>,
  );
}

describe("ChatArea inter-agent thread", () => {
  beforeEach(() => {
    localStorage.clear();
    Element.prototype.scrollIntoView = vi.fn();
    messages = [];
    peerLastReadTs = 0;
  });

  it("collapses an agent↔agent run by default and expands on toggle", () => {
    // A→B and B→A: an inter-agent run (neither endpoint is the owner).
    messages = [
      { id: "c1", from: "a", to: "b", body: "hey Beto", ts: 1000, attachments: [], replyCardId: null },
      { id: "c2", from: "b", to: "a", body: "hi Alma", ts: 1001, attachments: [], replyCardId: null },
    ];
    const { container } = renderChat();

    // Collapsed: no message bubbles rendered, one toggle present.
    expect(container.querySelectorAll(".chat__msg-bubble").length).toBe(0);
    const toggle = container.querySelector(
      ".chat__inter-toggle",
    ) as HTMLButtonElement;
    expect(toggle).not.toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    // Expand → bubbles appear, and the sender is attributed to the TRUE author,
    // WITH the recipient spelled out (both directions): the sender name alone
    // cannot tell WHICH agent was messaged.
    fireEvent.click(toggle);
    expect(container.querySelectorAll(".chat__msg-bubble").length).toBe(2);
    const names = Array.from(
      container.querySelectorAll(".chat__msg-name"),
    ).map((n) => n.textContent);
    expect(names).toContain("Alma → Beto");
    expect(names).toContain("Beto → Alma");
  });

  it("a jump to a message inside a collapsed run opens that run and locates the message", () => {
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    } as typeof Element.prototype.scrollIntoView;
    messages = [
      { id: "c0", from: "owner", to: "b", body: "早安", ts: 999, attachments: [], replyCardId: null },
      { id: "c1", from: "a", to: "b", body: "hey Beto", ts: 1000, attachments: [], replyCardId: null },
      { id: "c2", from: "b", to: "a", body: "hi Alma", ts: 1001, attachments: [], replyCardId: null },
    ];
    const { container } = render(
      <I18nProvider>
        <ChatArea key={beto.id} member={beto} members={[beto, alma]} jumpToMsgId="c2" />
      </I18nProvider>,
    );

    const row = container.querySelector('[data-msg-id="c2"]');
    expect(row).not.toBeNull();
    expect(container.querySelector(".chat__inter-toggle")?.getAttribute("aria-expanded")).toBe("true");
    expect(scrolled).toContain(row);
    expect(row!.classList.contains("chat__msg--located")).toBe(true);
  });

  it("a jump target that arrives later inside a collapsed run is opened and located once it lands", async () => {
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    } as typeof Element.prototype.scrollIntoView;
    chatFns.loadAround.mockClear();
    const view = render(
      <I18nProvider>
        <ChatArea key={beto.id} member={beto} members={[beto, alma]} jumpToMsgId="c2" />
      </I18nProvider>,
    );
    await act(async () => {});
    expect(chatFns.loadAround).toHaveBeenCalledTimes(1);
    expect(chatFns.loadAround).toHaveBeenCalledWith("c2");

    messages = [
      { id: "c1", from: "a", to: "b", body: "hey Beto", ts: 1000, attachments: [], replyCardId: null },
      { id: "c2", from: "b", to: "a", body: "hi Alma", ts: 1001, attachments: [], replyCardId: null },
    ];
    view.rerender(
      <I18nProvider>
        <ChatArea key={beto.id} member={beto} members={[beto, alma]} jumpToMsgId="c2" />
      </I18nProvider>,
    );

    const row = view.container.querySelector('[data-msg-id="c2"]');
    expect(row).not.toBeNull();
    expect(scrolled).toContain(row);
    expect(chatFns.loadAround).toHaveBeenCalledTimes(1);
  });

  it("a run the owner collapses after a jump stays collapsed when new messages arrive", () => {
    messages = [
      { id: "c1", from: "a", to: "b", body: "hey Beto", ts: 1000, attachments: [], replyCardId: null },
      { id: "c2", from: "b", to: "a", body: "hi Alma", ts: 1001, attachments: [], replyCardId: null },
    ];
    const view = render(
      <I18nProvider>
        <ChatArea key={beto.id} member={beto} members={[beto, alma]} jumpToMsgId="c2" />
      </I18nProvider>,
    );
    const toggle = () => view.container.querySelector(".chat__inter-toggle") as HTMLButtonElement;
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(toggle());
    expect(toggle().getAttribute("aria-expanded")).toBe("false");

    messages = [
      ...messages,
      { id: "c3", from: "b", to: "owner", body: "好了", ts: 1002, attachments: [], replyCardId: null },
    ];
    view.rerender(
      <I18nProvider>
        <ChatArea key={beto.id} member={beto} members={[beto, alma]} jumpToMsgId="c2" />
      </I18nProvider>,
    );
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
  });

  it("collapses an expanded run again when the room is re-entered", () => {
    // 🔴 T-48 R11-9. The expanded set held MESSAGE IDS OF OTHER ROOMS and
    // survived every conversation switch untouched, growing forever, with
    // nothing but the global uniqueness of message ids between it and a block
    // that opens itself in a room nobody opened it in. The room is a MOUNT now
    // (`key={peerId}`, R13-5), so the set dies with it, like every other view
    // state here.
    messages = [
      { id: "c1", from: "a", to: "b", body: "hey Beto", ts: 1000, attachments: [], replyCardId: null },
      { id: "c2", from: "b", to: "a", body: "hi Alma", ts: 1001, attachments: [], replyCardId: null },
    ];
    const { container, rerender } = renderChat();
    fireEvent.click(container.querySelector(".chat__inter-toggle") as HTMLElement);
    expect(container.querySelectorAll(".chat__msg-bubble").length).toBe(2);

    const kye = mkMember("k", "Kye");
    for (const who of [kye, beto]) {
      rerender(
        <I18nProvider>
          <ChatArea key={who.id} member={who} members={[beto, alma, kye]} workers={[workerX1]} />
        </I18nProvider>,
      );
    }
    expect(container.querySelectorAll(".chat__msg-bubble").length).toBe(0);
    expect(
      container
        .querySelector(".chat__inter-toggle")
        ?.getAttribute("aria-expanded"),
    ).toBe("false");
  });

  it("labels a message to the owner with the plain sender name (no arrow)", () => {
    messages = [
      { id: "c1", from: "b", to: "owner", body: "done", ts: 1000, attachments: [], replyCardId: null },
    ];
    const { container } = renderChat();
    const names = Array.from(
      container.querySelectorAll(".chat__msg-name"),
    ).map((n) => n.textContent);
    expect(names).toEqual(["Beto"]);
  });

  it("falls back to the raw id when the recipient is not in the roster", () => {
    // Recipient "ghost" is not in the passed members — the label must still
    // show something honest (the raw id), never a blank.
    messages = [
      { id: "c1", from: "a", to: "ghost", body: "ping", ts: 1000, attachments: [], replyCardId: null },
    ];
    const { container } = renderChat();
    const toggle = container.querySelector(
      ".chat__inter-toggle",
    ) as HTMLButtonElement;
    fireEvent.click(toggle);
    const names = Array.from(
      container.querySelectorAll(".chat__msg-name"),
    ).map((n) => n.textContent);
    expect(names).toContain("Alma → ghost");
  });

  it("labels an outsource sender/recipient with its codename, not the raw ow- id", () => {
    // workerX1 is a LIVE worker. The fixture's `members` holds only the two
    // staff participants — a deliberately minimal roster, NOT a claim about
    // what GET /api/members returns (it does carry kind='outsource' rows) —
    // which is what isolates the path under test: with the id unresolved by
    // `members`, `nameOf` must fall through to the live worker list and label
    // the sender with the SAME codename identity the left rail shows.
    messages = [
      { id: "c1", from: "ow-533c0c4f9dba", to: "owner", body: "done", ts: 1000, attachments: [], replyCardId: null },
      { id: "c2", from: "a", to: "ow-533c0c4f9dba", body: "thanks", ts: 1001, attachments: [], replyCardId: null },
    ];
    const { container } = renderChat();
    const toggle = container.querySelector(
      ".chat__inter-toggle",
    ) as HTMLButtonElement;
    fireEvent.click(toggle);
    const names = Array.from(
      container.querySelectorAll(".chat__msg-name"),
    ).map((n) => n.textContent);
    expect(names).toContain("X-1");
    expect(names).toContain("Alma → X-1");
    expect(names.join()).not.toContain("ow-533c0c4f9dba");
  });

  it("labels a RELEASED outsource sender with the lazily-resolved codename", () => {
    // "ow-rel" is not in the live workers list (released) — the label resolves
    // through the codename cache, never the raw id.
    messages = [
      { id: "c1", from: "ow-rel", to: "owner", body: "wrapped up", ts: 1000, attachments: [], replyCardId: null },
    ];
    const { container } = renderChat();
    const names = Array.from(
      container.querySelectorAll(".chat__msg-name"),
    ).map((n) => n.textContent);
    expect(names).toEqual(["R-2"]);
  });

  it("under a dismissed staff sender the label is its lazily-resolved plain name, not the raw id", () => {
    messages = [
      { id: "c1", from: "m-left", to: "a", body: "handing over", ts: 1000, attachments: [], replyCardId: null },
    ];
    const { container } = renderChat();
    fireEvent.click(container.querySelector(".chat__inter-toggle") as HTMLButtonElement);
    const names = Array.from(
      container.querySelectorAll(".chat__msg-name"),
    ).map((n) => n.textContent);
    expect(names).toEqual(["阿哲 → Alma"]);
  });

  it("under server-stamped senders (system, hook:, sched:) and the owner no per-id read is issued and the labels stay as they were", () => {
    lookedUp.clear();
    messages = [
      { id: "c1", from: "system", to: "owner", body: "交接通知", ts: 1000, attachments: [], replyCardId: null },
      { id: "c2", from: "hook:ep1", to: "owner", body: "webhook 轉發", ts: 1001, attachments: [], replyCardId: null },
      { id: "c3", from: "sched:abc", to: "owner", body: "定期訊息", ts: 1002, attachments: [], replyCardId: null },
      { id: "c4", from: "m-left", to: "owner", body: "離職前的話", ts: 1003, attachments: [], replyCardId: null },
    ];
    const { container } = renderChat();
    const names = Array.from(
      container.querySelectorAll(".chat__msg-name"),
    ).map((n) => n.textContent);
    expect(names).toEqual(["系統", "hook:ep1", "sched:abc", "阿哲"]);
    expect([...lookedUp]).toEqual(["m-left"]);
  });

  it("keeps owner↔agent messages expanded/normal (not collapsed)", () => {
    messages = [
      { id: "c1", from: "owner", to: "b", body: "status?", ts: 1000, attachments: [], replyCardId: null },
      { id: "c2", from: "b", to: "owner", body: "on it", ts: 1001, attachments: [], replyCardId: null },
    ];
    const { container } = renderChat();

    // No collapse toggle; both bubbles are visible immediately.
    expect(container.querySelector(".chat__inter-toggle")).toBeNull();
    expect(container.querySelectorAll(".chat__msg-bubble").length).toBe(2);
  });

  it("what the owner said through an AI tool is the owner's own message, marked beside the time", () => {
    const served = (over: object) =>
      toChatMessage({ from: "owner", to: "b", attachments: [], meta: {}, ...over } as unknown as Parameters<typeof toChatMessage>[0]);
    messages = [
      served({ id: "c0", body: "改時間", ts: 999, meta: { via_mcp: "Claude" } }),
      served({ id: "c1", body: "改到下午", ts: 1000, meta: { via_mcp: "Claude" } }),
      served({ id: "c2", body: "自己打的", ts: 1001 }),
      served({
        id: "c3", from: "b", to: "owner", body: "好", ts: 1002, reply_to: "c1",
        reply_to_chat: { id: "c1", from: "owner", from_name: "", to: "b", to_name: "", content: "改到下午", deleted: false },
      }),
    ];
    peerLastReadTs = 999;
    const { container } = renderChat();

    expect(container.querySelector(".chat__inter-toggle")).toBeNull();
    const row = (id: string) => container.querySelector(`[data-msg-id='${id}']`) as HTMLElement;
    for (const id of ["c1", "c2"]) {
      expect(row(id).classList.contains("chat__msg--me")).toBe(true);
      expect(row(id).querySelector(".chat__msg-name")).toBeNull();
    }
    expect(row("c1").querySelector(".chat__msg-bubble")?.textContent).toContain("改到下午");
    const marks = (id: string) => [...row(id).querySelector(".chat__msg-marks")!.children].map((el) => el.getAttribute("aria-label") ?? el.textContent);
    expect([marks("c1"), marks("c0"), marks("c2")]).toEqual([["透過 MCP（Claude）"], ["透過 MCP（Claude）", "已讀"], []]);
    const mark = row("c1").querySelector("[data-testid='via-mcp-icon']") as HTMLElement;
    fireEvent.click(mark);
    expect(document.querySelector("[role='tooltip']")?.textContent).toBe("透過 MCP（Claude）");

    const quote = row("c3").querySelector("[data-testid='msg-quote']")!;
    expect(quote.querySelector(".chat__msg-quote__who")?.textContent).toBe("CEO（你） → Beto");
    expect(quote.querySelector(".chat__msg-quote__body")?.textContent).toBe("改到下午");
  });
});
