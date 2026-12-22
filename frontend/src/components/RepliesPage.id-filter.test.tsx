// 請示 page — the ID 篩選 (T-93, T-118).
//
// The filter fields are always on the page (owner c-c3d681fe05da:「不要多filter
// 那一層了,全部拉出來」); the 編號 field commits on Enter or blur.
//
// 🔴 Must not be weakened:
//   · the id is ASKED OF THE SERVER (`api.getReplyCard`), not matched against
//     the rows the page happens to hold. Filtering loaded rows made a card older
//     than the handled pane's 24h window come back as 「沒有符合篩選條件的請示」—
//     the same sentence a card that does not exist produces.
//   · found / 404 / server-never-reached stay THREE distinguishable screens.
//   · an applied id shows its card whatever its status — landing selects the
//     label that card belongs under, and handled lists are not fetched for it.
//   · a card no pane carries is still findable.
//   · typing is inert. An applied id is a server request, so a commit per
//     keystroke is a fetch per keystroke.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, fireEvent, waitFor } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { RepliesPage } from "./RepliesPage";
import { ReplyCardsProvider } from "../hooks/useReplyCards";
import { useHashRoute } from "../lib/hashRoute";
import { __resetMock, __injectMockReplyCard } from "../api/mock";
import { api } from "../api";
import { ApiError } from "../api/errors";
import type { ReplyCard } from "../api/adapter";
import {
  openFilters,
  openFiltersWhenReady,
  selectRepliesTab,
} from "../test/tasksFilter";

function mkCard(over: Partial<ReplyCard>): ReplyCard {
  return {
    id: "rc-1",
    from: "mira",
    kind: "decision",
    summary: "要幫你寄出這封信嗎？",
    body: "",
    options: [{ text: "寄出", aiPick: false }],
    selectMode: "single",
    status: "waiting",
    attachments: [],
    createdTs: Date.now() / 1000 - 25 * 60,
    answeredTs: null,
    chatMessageId: "msg-1",
    answer: null,
    ...over,
  };
}

function renderPage(replyCardId?: string) {
  return render(
    <I18nProvider>
      <ReplyCardsProvider>
        <RepliesPage replyCardId={replyCardId} />
      </ReplyCardsProvider>
    </I18nProvider>
  );
}

function idField(): HTMLInputElement {
  openFilters();
  return document.querySelector(
    '[data-testid="filter-reply-card-id"]'
  ) as HTMLInputElement;
}

/** Type an id into 請示卡編號 and COMMIT it with Enter. Mirrors
 * `src/test/tasksFilter.ts#applyIdFilter`: the two pages wear the same gesture. */
function applyId(id: string) {
  fireEvent.change(idField(), { target: { value: id } });
  fireEvent.keyDown(idField(), { key: "Enter" });
}

/** Type into 請示卡編號 and STOP — no Enter, no blur, so nothing is applied.
 * This is the half of the gesture the owner asked to be inert. */
function typeId(id: string) {
  fireEvent.change(idField(), { target: { value: id } });
}

/** Commit whatever is in the box by clicking away from it (「點外面」). */
function blurId() {
  fireEvent.blur(idField());
}

beforeEach(() => {
  __resetMock();
  window.location.hash = "";
  // jsdom implements neither of these; the page calls them when a URL carries
  // a card id. They are viewport effects, not behaviour these specs assert.
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("請示 ID 篩選 (T-118)", () => {
  it("a link carrying a card id shows only that card, out of several waiting", async () => {
    __injectMockReplyCard(mkCard({ id: "rc-aaa", summary: "第一張" }));
    __injectMockReplyCard(mkCard({ id: "rc-bbb", summary: "第二張" }));
    __injectMockReplyCard(mkCard({ id: "rc-ccc", summary: "第三張" }));

    const { findAllByTestId, findByTestId } = renderPage("rc-bbb");

    const cards = await findAllByTestId("waiting-card");
    expect(cards).toHaveLength(1);
    expect(cards[0].textContent).toContain("第二張");
    await openFiltersWhenReady();
    expect(
      ((await findByTestId("filter-reply-card-id")) as HTMLInputElement).value,
      "the field is the only thing left that says why one card is here"
    ).toBe("rc-bbb");
  });

  it("a card link folds into the funnel's count, and opening 篩選請示卡 shows the applied id in its field", async () => {
    __injectMockReplyCard(mkCard({ id: "rc-bbb", summary: "第二張" }));

    const { findByTestId, getByTestId, getByRole } = renderPage("rc-bbb");
    expect(await findByTestId("waiting-card")).toBeTruthy();
    expect(getByTestId("replies-filter-toggle").getAttribute("aria-expanded")).toBe("false");
    expect(getByTestId("replies-filter-count").textContent).toBe("1");

    fireEvent.click(getByTestId("replies-filter-toggle"));
    expect(getByRole("dialog", { name: "篩選請示卡" })).toBe(getByTestId("replies-filter-pop"));
    expect(
      [...document.querySelectorAll(".filter-panel__label")].map((el) => el.textContent)
    ).toEqual(["請示卡編號", "開卡人", "回答者", "任務優先序", "任務到期"]);
    expect(((await findByTestId("filter-reply-card-id")) as HTMLInputElement).value).toBe("rc-bbb");
  });

  it("🔴 typing in 請示卡編號 without Enter and without blur applies NOTHING — no request, and the same cards", async () => {
    // 🆕 T-118's own guard, and the single most important one in this file.
    // owner 2026-09-06 (c-c3d681fe05da) named exactly one timing —「按enter或是
    // 點外面就視為apply了」— and an applied id here is `api.getReplyCard`, so a
    // version that commits on change is a REQUEST PER KEYSTROKE: the shape he
    // rejected twice (「每次都要全部都撈回來才濾不合理」, and an independent
    // review's 「一個字元一個請求」 on this very page). The 任務頁 carries the
    // equivalent guard; without this one 請示卡 would be the weaker of the two
    // and the next person would "tidy" onCommit back onto onChange.
    const getSpy = vi.spyOn(api, "getReplyCard");
    // Explicit timestamps: 待回覆 opens its NEWEST card, and two undated
    // mkCard() calls read the clock separately — a millisecond boundary between
    // them would hand the lead to rc-bbb and this spec asserts on rc-aaa.
    const now = Date.now() / 1000;
    __injectMockReplyCard(
      mkCard({ id: "rc-aaa", summary: "第一張", createdTs: now - 25 * 60 })
    );
    __injectMockReplyCard(
      mkCard({ id: "rc-bbb", summary: "第二張", createdTs: now - 26 * 60 })
    );

    const { findAllByTestId, queryAllByText } = renderPage();
    expect(await findAllByTestId("waiting-card")).toHaveLength(2);
    // Every card starts collapsed, so arrival costs ZERO reads; a silent
    // auto-open would make the keystroke count below unreadable.
    expect(getSpy, "arrival must read no card at all").not.toHaveBeenCalled();

    for (const value of ["r", "rc", "rc-", "rc-b", "rc-bb", "rc-bbb"]) {
      typeId(value);
    }
    // 🔴 A REAL CLOCK, NOT ONE MICROTASK — see the twin guard in
    // TasksPage.id-filter.test.tsx. A `setTimeout`-debounced commit defeated the
    // microtask version of this assertion in independent review while still
    // asking the server once per typing pause.
    await new Promise((r) => setTimeout(r, 600));
    await waitFor(() => expect(idField().value).toBe("rc-bbb"));

    expect(
      getSpy,
      "six keystrokes must cost zero requests"
    ).not.toHaveBeenCalled();
    expect(await findAllByTestId("waiting-card")).toHaveLength(2);
    expect(
      queryAllByText("第一張").length,
      "typing alone must not narrow the list"
    ).toBeGreaterThan(0);
    expect(queryAllByText("第二張").length).toBeGreaterThan(0);
  });

  it("Enter applies the typed id, leaving only its card, and asks the server for it exactly once", async () => {
    // Typing costs nothing (spec above); a COMMITTED id costs exactly one read.
    const getSpy = vi.spyOn(api, "getReplyCard");
    const now = Date.now() / 1000;
    __injectMockReplyCard(
      mkCard({ id: "rc-aaa", summary: "第一張", createdTs: now - 25 * 60 })
    );
    __injectMockReplyCard(
      mkCard({ id: "rc-bbb", summary: "第二張", createdTs: now - 26 * 60 })
    );

    const { findAllByTestId } = renderPage();
    expect(await findAllByTestId("waiting-card")).toHaveLength(2);
    expect(getSpy, "arrival must read no card at all").not.toHaveBeenCalled();

    applyId("rc-bbb");

    await waitFor(async () =>
      expect(await findAllByTestId("waiting-card")).toHaveLength(1)
    );
    const survivor = (await findAllByTestId("waiting-card"))[0];
    expect(survivor.dataset.replyCardId).toBe("rc-bbb");
    expect(
      survivor.textContent,
      "the ask's title stays readable on a collapsed row"
    ).toContain("第二張");
    expect(idField().value).toBe("rc-bbb");
    // ONE commit = ONE read. A per-keystroke commit would put every partial id
    // in this list.
    await waitFor(() =>
      expect(getSpy.mock.calls.map(([id]) => id)).toEqual(["rc-bbb"])
    );
  });

  it("clicking away from the field applies it too (「點外面」)", async () => {
    // A version that wires only Enter passes the spec above while failing this.
    __injectMockReplyCard(mkCard({ id: "rc-aaa", summary: "第一張" }));
    __injectMockReplyCard(mkCard({ id: "rc-bbb", summary: "第二張" }));

    const { findAllByTestId } = renderPage();
    expect(await findAllByTestId("waiting-card")).toHaveLength(2);

    typeId("rc-bbb");
    expect(
      await findAllByTestId("waiting-card"),
      "still nothing applied while the text just sits there"
    ).toHaveLength(2);

    blurId();

    await waitFor(async () =>
      expect(await findAllByTestId("waiting-card")).toHaveLength(1)
    );
    const survivor = (await findAllByTestId("waiting-card"))[0];
    expect(survivor.dataset.replyCardId).toBe("rc-bbb");
    expect(
      survivor.textContent,
      "the ask's title stays readable on a collapsed row"
    ).toContain("第二張");
  });

  it("清除篩選 appears once an id is applied and clears it, hash included", async () => {
    // owner c-2423dba8b65b:「清除篩選還是要留著」. It lives in the field row, and
    // only while something narrows — "absent when nothing is on" is what makes
    // its presence mean something.
    __injectMockReplyCard(mkCard({ id: "rc-aaa", summary: "第一張" }));
    __injectMockReplyCard(mkCard({ id: "rc-bbb", summary: "第二張" }));
    const { findAllByTestId, queryByTestId, getByTestId } = renderPage();
    expect(await findAllByTestId("waiting-card")).toHaveLength(2);
    await openFiltersWhenReady();
    expect(
      queryByTestId("replies-filter-clear"),
      "nothing is applied yet, so there is nothing to clear"
    ).toBeNull();

    applyId("rc-bbb");
    await waitFor(() =>
      expect(queryByTestId("replies-filter-clear")).not.toBeNull()
    );

    fireEvent.click(getByTestId("replies-filter-clear"));
    await waitFor(() =>
      expect(idField().value, "the box empties with the filter").toBe("")
    );
    expect(await findAllByTestId("waiting-card")).toHaveLength(2);
    expect(window.location.hash).not.toContain("rc-bbb");
    expect(queryByTestId("replies-filter-clear")).toBeNull();
  });

  it("🔴 404 renders the ordinary filtered-empty result", async () => {
    // A 404 falls through to 沒有符合篩選條件的請示 (owner rc-f603bbd447f4). The
    // by-id lookup asks the SERVER, so an unfetched card and a missing one are
    // different facts; the spec below pins that a server never reached may NOT
    // render this sentence.
    __injectMockReplyCard(mkCard({ id: "rc-aaa", summary: "第一張" }));

    const { findByTestId, queryByTestId } = renderPage("rc-nope");

    await findByTestId("replies-empty");
    expect(queryByTestId("replies-lookup-failed")).toBeNull();
    // Non-vacuity: the card that DOES exist is not on screen either — the id
    // really replaced the list rather than the list being empty by accident.
    expect(queryByTestId("replies-list")).toBeNull();
  });

  it("🔴 a non-404 failure says the id cannot be confirmed yet, and never says 找不到", async () => {
    // MUTANT (and the exact wrong thing to do): treat every rejection as
    // "missing". Then an offline cockpit tells the owner a card he is looking
    // at in another window does not exist.
    vi.spyOn(api, "getReplyCard").mockRejectedValue(
      new ApiError("http 500 for GET /api/reply-cards/rc-x", 500, "internal_error", "boom")
    );
    __injectMockReplyCard(mkCard({ id: "rc-aaa", summary: "第一張" }));

    const { findByTestId, queryByTestId } = renderPage();
    await openFiltersWhenReady();
    await findByTestId("filter-reply-card-id");
    applyId("rc-x");

    const failed = await findByTestId("replies-lookup-failed");
    expect(failed.textContent).toContain("暫時無法確認這個編號是否存在");
    expect(failed.textContent).not.toContain("找不到");
    expect(queryByTestId("replies-empty")).toBeNull();
  });

  it("with no filter at all the ✓ copy is still the one that shows", async () => {
    // Non-vacuity control: the copies really are different
    // strings and this page really can still produce the ✓ one.
    const { findByTestId } = renderPage();
    expect((await findByTestId("replies-empty")).textContent).toBe(
      "✓ 目前沒有待處理的請示"
    );
  });

  it("emptying the 編號 field and clicking away restores the full 等待回覆 list AND drops the id from the URL", async () => {
    // 🔴 The URL half is the part that must not be lost: leave the id in the
    // hash and a refresh re-applies the filter, which reads as "clear is
    // broken". This one clears by BLUR; the spec below clears by Enter, because
    // both doors have to take the hash with them.
    __injectMockReplyCard(mkCard({ id: "rc-aaa", summary: "第一張" }));
    __injectMockReplyCard(mkCard({ id: "rc-bbb", summary: "第二張" }));
    __injectMockReplyCard(
      mkCard({
        id: "rc-done",
        status: "answered",
        answeredTs: Date.now() / 1000 - 60,
        answer: { optionIdxs: [0], text: "", attachments: [] },
      })
    );
    window.location.hash = "#replies/card/rc-bbb";

    const { findAllByTestId, queryByTestId, getByTestId } = renderPage("rc-bbb");
    expect(await findAllByTestId("waiting-card")).toHaveLength(1);

    typeId("");
    blurId();

    await waitFor(async () =>
      expect(await findAllByTestId("waiting-card")).toHaveLength(2)
    );
    expect(window.location.hash).toBe("#replies");
    expect(getByTestId("replies-tab-waiting").getAttribute("aria-selected")).toBe("true");
    expect(queryByTestId("answered-card")).toBeNull();
    expect(queryByTestId("replies-filter-clear")).toBeNull();
  });

  it("committing an EMPTY field with Enter clears the filter and the hash with it", async () => {
    // 🔴 Committing an empty draft must take the stale hash id with it, or the
    // next reload seeds the old card straight back.
    __injectMockReplyCard(mkCard({ id: "rc-aaa", summary: "第一張" }));
    __injectMockReplyCard(mkCard({ id: "rc-bbb", summary: "第二張" }));
    window.location.hash = "#replies/card/rc-bbb";

    const { findAllByTestId } = renderPage("rc-bbb");
    expect(await findAllByTestId("waiting-card")).toHaveLength(1);

    applyId("");

    await waitFor(async () =>
      expect(await findAllByTestId("waiting-card")).toHaveLength(2)
    );
    expect(window.location.hash).toBe("#replies");
  });

  it("a link to a WAITING card stays on 等待回覆 and does not fetch the handled lists", async () => {
    const listSpy = vi.spyOn(api, "listReplyCards");
    __injectMockReplyCard(mkCard({ id: "rc-live", summary: "還在等的" }));
    __injectMockReplyCard(
      mkCard({
        id: "rc-old",
        summary: "已經回過的",
        status: "answered",
        answeredTs: Date.now() / 1000 - 3600,
        answer: { optionIdxs: [0], text: "", attachments: [] },
      })
    );

    const { findByTestId, getByTestId } = renderPage("rc-live");
    expect((await findByTestId("waiting-card")).textContent).toContain(
      "還在等的"
    );

    expect(
      listSpy.mock.calls.filter(([status]) => status === "answered")
    ).toHaveLength(0);
    expect(getByTestId("replies-tab-waiting").getAttribute("aria-selected")).toBe("true");
  });

  it("🔴 finds a card NO pane carries — answered three days ago", async () => {
    // THE WHOLE TICKET. The panes hold waiting cards plus the last 24h of
    // handled ones, so this card was unreachable while LOOKING exactly like a
    // card that does not exist. It is now the server's answer, and it lands on
    // screen with its pane expanded — 「找到了但畫面上沒有」 is the same silent
    // nothing as the false empty it replaces.
    // MUTANT: filter the loaded rows instead of reading by id → red here while
    // every other spec in this file stays green.
    const now = Date.now() / 1000;
    __injectMockReplyCard(mkCard({ id: "rc-live", summary: "還在等的" }));
    __injectMockReplyCard(
      mkCard({
        id: "rc-ancient",
        summary: "三天前回過的",
        status: "answered",
        createdTs: now - 3 * 86400 - 600,
        answeredTs: now - 3 * 86400,
        answer: { optionIdxs: [0], text: "", attachments: [] },
      })
    );

    const { findByTestId, findByText, queryByText, queryByTestId, getByTestId } = renderPage();
    // Control: it really is absent to begin with — 等待回覆 leaves handled
    // cards out, and this one is past the 24h window anyway.
    expect(await findByTestId("waiting-card")).toBeTruthy();
    expect(queryByTestId("answered-card")).toBeNull();
    expect(queryByText("三天前回過的")).toBeNull();

    applyId("rc-ancient");

    expect(await findByText("三天前回過的")).toBeTruthy();
    expect(await findByTestId("answered-card")).toBeTruthy();
    expect(getByTestId("replies-tab-answered").getAttribute("aria-selected")).toBe("true");
  });

  it("a link to a handled card selects 近期已回覆 and shows it with its 處理時間; under another label it is the filtered-empty counting 0", async () => {
    const now = Date.now() / 1000;
    __injectMockReplyCard(
      mkCard({
        id: "rc-handled",
        summary: "已經回過的",
        status: "answered",
        answeredTs: now - 3600,
        answer: { optionIdxs: [0], text: "", attachments: [] },
      })
    );

    const listSpy = vi.spyOn(api, "listReplyCards");
    const { findByTestId, findByText, getByTestId } = renderPage("rc-handled");

    expect(await findByText("已經回過的")).toBeTruthy();
    const card = await findByTestId("answered-card");
    expect(card.dataset.replyCardId).toBe("rc-handled");
    expect(card.querySelector(".reply-card__handled-at")?.textContent).toMatch(/^處理時間 \d/);
    expect(getByTestId("replies-tab-answered").getAttribute("aria-selected")).toBe("true");
    expect(getByTestId("replies-count-line").textContent).toBe("1 張請示卡 · 近 24 小時");
    expect(listSpy.mock.calls.map(([status]) => status)).not.toContain("answered");

    await selectRepliesTab("waiting");
    expect(getByTestId("replies-empty").textContent).toBe("沒有符合篩選條件的請示");
    expect(getByTestId("replies-count-line").textContent).toBe("0 張請示卡");
  });
});

// ── 開卡人軸 (T-118, owner 2026-09-06 c-782404ee53d8) ────────────────────────
// 「請示卡我想多一個開卡的人的filter」, refined at c-63f5651493f8:「可以選的人就是
// 現在UI filter出來的那些人，並且要顯示幾張卡這個數字」, and settled on a mechanism
// at c-7e4374094273:「那我們先跟任務用同樣的做法就好」— so the options and counts
// come from the LOADED panes and the narrowing happens in the page, exactly as
// 任務頁's 負責人 axis does.
describe("請示卡 開卡人 篩選 (T-118)", () => {
  function openerTrigger(): HTMLElement {
    openFilters();
    return document.querySelector('[data-testid="filter-opener"]') as HTMLElement;
  }
  function tickOpener(id: string) {
    if (openerTrigger().getAttribute("aria-expanded") !== "true") {
      fireEvent.click(openerTrigger());
    }
    fireEvent.click(
      document.querySelector(`[data-testid="filter-opener-opt-${id}"] input`)!
    );
  }

  it("lists only the people who actually opened a card, each with its count", async () => {
    __injectMockReplyCard(mkCard({ id: "rc-a1", from: "mira", summary: "銀月一" }));
    __injectMockReplyCard(mkCard({ id: "rc-a2", from: "mira", summary: "銀月二" }));
    __injectMockReplyCard(mkCard({ id: "rc-b1", from: "kyle", summary: "Kyle 一" }));

    const { findByTestId } = renderPage();
    await openFiltersWhenReady();
    fireEvent.click(await findByTestId("filter-opener"));

    await waitFor(() =>
      expect(
        document.querySelector('[data-testid="filter-opener-count-mira"]')
          ?.textContent
      ).toBe("2")
    );
    expect(
      document.querySelector('[data-testid="filter-opener-count-kyle"]')
        ?.textContent
    ).toBe("1");
    // Nobody else is offered — the roster is not the option list.
    expect(
      document.querySelector('[data-testid="filter-opener-opt-penny"]'),
      "a member with no cards here is not an option"
    ).toBeNull();
  });

  it("ticking one opener narrows the list to that person's cards", async () => {
    __injectMockReplyCard(mkCard({ id: "rc-a1", from: "mira", summary: "銀月的" }));
    __injectMockReplyCard(mkCard({ id: "rc-b1", from: "kyle", summary: "Kyle 的" }));

    // *All* queries throughout: the leading 待回覆 card opens itself, so its
    // summary stands twice (the row's line and the opened question).
    const { findAllByText, queryAllByText } = renderPage();
    await findAllByText("銀月的");
    expect(queryAllByText("Kyle 的").length).toBeGreaterThan(0);

    tickOpener("mira");
    await waitFor(() => expect(queryAllByText("Kyle 的")).toHaveLength(0));
    expect(queryAllByText("銀月的").length).toBeGreaterThan(0);
  });

  it("🔴 a ticked opener stays in the dropdown at zero, so it can be unticked again", async () => {
    // The dead end this guards: count the ALREADY-narrowed rows and the ticked
    // person is the only one with a non-zero count, so every other name
    // disappears and the axis cannot be undone. 任務頁 has the same 邊界.
    // Explicit timestamps: the newest 待回覆 card opens itself and so renders its
    // summary twice, which the single-element queries below cannot survive. Two
    // undated mkCard() calls decide that by a millisecond boundary.
    const now = Date.now() / 1000;
    __injectMockReplyCard(
      mkCard({ id: "rc-a1", from: "mira", summary: "銀月的", createdTs: now - 25 * 60 })
    );
    __injectMockReplyCard(
      mkCard({ id: "rc-b1", from: "kyle", summary: "Kyle 的", createdTs: now - 26 * 60 })
    );

    const { findByText, queryByText } = renderPage();
    await findByText("銀月的");

    tickOpener("mira");
    await waitFor(() => expect(queryByText("Kyle 的")).toBeNull());

    // Kyle is still offered, and still says 1 — the counts describe the panes,
    // not the narrowed view.
    expect(
      document.querySelector('[data-testid="filter-opener-opt-kyle"]'),
      "the other opener must remain switchable to"
    ).not.toBeNull();
    expect(
      document.querySelector('[data-testid="filter-opener-count-kyle"]')
        ?.textContent
    ).toBe("1");

    tickOpener("mira");
    await waitFor(() => expect(queryByText("Kyle 的")).toBeTruthy());
  });

  it("清除篩選 appears for an opener tick alone, and lifts it", async () => {
    // Explicit timestamps for the same reason as the spec above: mira's card is
    // the one that opens itself, so Kyle's summary stands exactly once.
    const now = Date.now() / 1000;
    __injectMockReplyCard(
      mkCard({ id: "rc-a1", from: "mira", summary: "銀月的", createdTs: now - 25 * 60 })
    );
    __injectMockReplyCard(
      mkCard({ id: "rc-b1", from: "kyle", summary: "Kyle 的", createdTs: now - 26 * 60 })
    );

    const { findByText, queryByText, queryByTestId, getByTestId } = renderPage();
    await findByText("銀月的");
    await openFiltersWhenReady();
    expect(queryByTestId("replies-filter-clear")).toBeNull();

    tickOpener("mira");
    await waitFor(() => expect(queryByTestId("replies-filter-clear")).not.toBeNull());

    fireEvent.click(getByTestId("replies-filter-clear"));
    await waitFor(() => expect(queryByText("Kyle 的")).toBeTruthy());
    expect(queryByTestId("replies-filter-clear")).toBeNull();
  });

  it("an id whose card fails the opener axis answers filtered-empty, not a hit", async () => {
    // 🔴 The two axes AND. Letting the id win would render 「找到了，但不是這個人
    // 開的」 as a hit — the merged-silence class this page's id lookup exists to
    // remove.
    __injectMockReplyCard(mkCard({ id: "rc-b1", from: "kyle", summary: "Kyle 的" }));
    __injectMockReplyCard(mkCard({ id: "rc-a1", from: "mira", summary: "銀月的" }));

    const { findByText, queryByText } = renderPage();
    await findByText("Kyle 的");

    tickOpener("mira");
    await waitFor(() => expect(queryByText("Kyle 的")).toBeNull());

    applyId("rc-b1");
    await waitFor(() =>
      expect(
        queryByText("Kyle 的"),
        "the server found it, but it fails the opener axis"
      ).toBeNull()
    );
  });

  // ── 這支釘的缺陷：頁面用 `filtering`（只看 id）去回答「有沒有東西被篩住」，
  // 而 `filtering` 在 開卡人 軸加進來之後就不再是那個問題的答案了。由 8204de4f
  // 的獨立審查抓到。
  it("🔴 an opener tick that matches nothing says 沒有符合篩選條件, NOT ✓ 你已回完", async () => {
    // WHY THIS IS THE WORST POSSIBLE WORDING TO GET WRONG: 「✓ 目前沒有待處理的
    // 請示」 is the page telling the owner he is caught up. Printing it while
    // other people's cards sit behind a filter is not a cosmetic slip — it is
    // the page reporting an all-clear that is false. The 待回覆/篩完是空的 split
    // is load-bearing for exactly this reason and the comment above the empty
    // state forbids merging them.
    // 🔴 NO ID IS APPLIED ANYWHERE IN THIS TEST. That is the whole point: with
    // an id in the box `filtering` is true as well, so a page that reads the
    // wrong flag still prints the right sentence and the guard proves nothing.
    // The opener axis has to be the ONLY thing engaged.
    //
    // The shape: 銀月 has the only waiting card; Kyle's card is already handled,
    // so he is an option under 近期已回覆, and back on 等待回覆 ticking him
    // leaves nothing to show.
    __injectMockReplyCard(mkCard({ id: "rc-a1", from: "mira", summary: "銀月的" }));
    __injectMockReplyCard(
      mkCard({
        id: "rc-b1",
        from: "kyle",
        summary: "Kyle 的",
        status: "answered",
        answeredTs: Date.now() / 1000 - 60,
        answer: { optionIdxs: [0], text: "", attachments: [] },
      })
    );

    const { findByText, findByTestId } = renderPage();
    await findByText("銀月的");

    // 近期已回覆 first — the handled cards are fetched only then, and Kyle
    // only enters the opener basis once they are here.
    await selectRepliesTab("answered");
    await findByText("Kyle 的");

    fireEvent.click(openerTrigger());
    await waitFor(() =>
      expect(
        document.querySelector('[data-testid="filter-opener-opt-kyle"]'),
        "Kyle must become an opener option once his handled card is loaded"
      ).not.toBeNull()
    );

    tickOpener("kyle");
    await selectRepliesTab("waiting");

    const empty = await findByTestId("replies-empty");
    await waitFor(() =>
      expect(
        empty.textContent,
        "an engaged filter must never render the caught-up sentence"
      ).toBe("沒有符合篩選條件的請示")
    );
  });

  it("🔴 the id field is sized to a 請示卡 id — 15 characters, not a pixel literal", async () => {
    // 🆕 T-118, 8th review. The 任務頁 side has pinned its count from the start;
    // THIS side never did, and the asymmetry was invisible until someone went
    // looking: changing `widthCh={15}` to `{3}` in RepliesPage left all 41
    // assertions across BOTH id-filter suites green. So the number that decides
    // how wide owner's field is could be edited to anything at all and no unit
    // test would say a word.
    //
    // 15 is the LENGTH of every 請示卡 id there is — api_replycards.go:283 mints
    // "rc-" + newHexID(12). It is asserted instead of a pixel width because
    // owner's complaint (`rc-b2beb7b1fd3c` 「ID寬度要合理」) was that the box was
    // wider than the thing inside it, and a pixel number stops tracking that
    // the first time anyone touches the font.
    //
    // ⚠️ This does NOT prove the field RENDERS 15 characters wide — jsdom lays
    // nothing out, so all that is guarded here is that the number is handed
    // down. The geometry belongs to the CT guard (「the field is sized to the id
    // it holds」), and the height half of it to 「no taller than the pill
    // triggers beside it」.
    const { findByTestId } = renderPage();
    await openFiltersWhenReady();
    const input = (await findByTestId("filter-reply-card-id")) as HTMLInputElement;
    const field = input.parentElement as HTMLElement;
    expect(field.style.getPropertyValue("--id-filter-ch")).toBe("15");
    expect(field.style.width, "the pixel width must NOT come from here").toBe("");
  });
});

// ── 任務優先序／任務到期 ─────────────────────────────────────────────────────
// Same shape as the 開卡人 axis: options and counts come from the loaded panes,
// an empty set is no constraint, and every axis ANDs with the others and the id.
describe("請示卡 任務優先序／任務到期 篩選", () => {
  const H = 3600;
  function tick(axis: string, value: string) {
    openFilters();
    const trigger = document.querySelector(`[data-testid="${axis}"]`) as HTMLElement;
    if (trigger.getAttribute("aria-expanded") !== "true") fireEvent.click(trigger);
    fireEvent.click(document.querySelector(`[data-testid="${axis}-opt-${value}"] input`)!);
  }
  function shownIds(): string[] {
    return [...document.querySelectorAll<HTMLElement>("[data-reply-card-id][aria-expanded]")].map(
      (el) => el.dataset.replyCardId!
    );
  }
  function optionLabels(axis: string): (string | null)[] {
    openFilters();
    const trigger = document.querySelector(`[data-testid="${axis}"]`) as HTMLElement;
    fireEvent.click(trigger);
    const out = [...document.querySelectorAll<HTMLElement>(`[data-testid^="${axis}-opt-"]`)].map(
      (el) => el.textContent
    );
    fireEvent.click(trigger);
    return out;
  }
  function optionCounts(axis: string): Record<string, string> {
    openFilters();
    const trigger = document.querySelector(`[data-testid="${axis}"]`) as HTMLElement;
    if (trigger.getAttribute("aria-expanded") !== "true") fireEvent.click(trigger);
    const out: Record<string, string> = {};
    for (const el of document.querySelectorAll<HTMLElement>(`[data-testid^="${axis}-count-"]`)) {
      out[el.dataset.testid!.slice(`${axis}-count-`.length)] = el.textContent ?? "";
    }
    fireEvent.click(trigger);
    return out;
  }
  function seed() {
    const now = Date.now() / 1000;
    const task = (id: string, priority: string, dueTs: number | null) => ({
      id,
      typeKey: "",
      title: id,
      priority,
      dueTs,
    });
    __injectMockReplyCard(mkCard({ id: "rc-high-over", createdTs: now - 1 * 60, task: task("T-1", "high", now - H) }));
    __injectMockReplyCard(
      mkCard({ id: "rc-mid-soon", from: "kyle", createdTs: now - 2 * 60, task: task("T-2", "mid", now + H) })
    );
    __injectMockReplyCard(
      mkCard({ id: "rc-low-later", from: "kyle", createdTs: now - 3 * 60, task: task("T-3", "low", now + 5 * 24 * H) })
    );
    __injectMockReplyCard(mkCard({ id: "rc-frozen-undated", createdTs: now - 4 * 60, task: task("T-4", "frozen", null) }));
    __injectMockReplyCard(mkCard({ id: "rc-notask", from: "kyle", createdTs: now - 5 * 60, task: null }));
  }

  it("任務優先序 → each option with its count from the panes; ticking 高 and 無任務 keeps exactly those cards", async () => {
    seed();
    const { findAllByTestId } = renderPage();
    await waitFor(async () => expect(await findAllByTestId("waiting-card")).toHaveLength(5));

    await openFiltersWhenReady();
    const trigger = document.querySelector('[data-testid="filter-priority"]')!;
    expect(trigger.textContent).toBe("所有任務優先序");
    expect(trigger.getAttribute("aria-label")).toBe("任務優先序");
    expect(optionCounts("filter-priority")).toEqual({ high: "1", mid: "1", low: "1", frozen: "1", notask: "1" });
    expect(optionLabels("filter-priority")).toEqual(["高1", "中1", "低1", "凍結1", "無任務1"]);

    tick("filter-priority", "high");
    tick("filter-priority", "notask");
    await waitFor(() => expect(shownIds()).toEqual(["rc-high-over", "rc-notask"]));
    expect(trigger.textContent).toBe("任務優先序 · 2");
  });

  it("任務到期 → 已逾期 and 快到期, as on 任務頁, each keep their cards (快到期 follows the task's own lead, else the workspace's; a closed task's card is in neither); ticked together they OR", async () => {
    seed();
    const now = Date.now() / 1000;
    __injectMockReplyCard(
      mkCard({
        id: "rc-own-long",
        createdTs: now - 6 * 60,
        task: { id: "T-6", typeKey: "", title: "", priority: "mid", dueTs: now + 5 * 24 * H, dueSoonLeadMinutes: 7 * 24 * 60 },
      })
    );
    __injectMockReplyCard(
      mkCard({
        id: "rc-own-short",
        createdTs: now - 7 * 60,
        task: { id: "T-7", typeKey: "", title: "", priority: "mid", dueTs: now + 5 * H, dueSoonLeadMinutes: 60 },
      })
    );
    __injectMockReplyCard(
      mkCard({
        id: "rc-closed-over",
        createdTs: now - 8 * 60,
        task: { id: "T-8", typeKey: "", title: "", priority: "mid", status: "done", dueTs: now - 2 * H, dueSoonLeadMinutes: null },
      })
    );
    const { findAllByTestId } = renderPage();
    await waitFor(async () => expect(await findAllByTestId("waiting-card")).toHaveLength(8));
    await openFiltersWhenReady();
    const trigger = document.querySelector('[data-testid="filter-due"]')!;
    expect(trigger.textContent).toBe("所有任務到期");
    expect(trigger.getAttribute("aria-label")).toBe("任務到期");
    expect(optionCounts("filter-due")).toEqual({ overdue: "1", soon: "2" });
    expect(optionLabels("filter-due")).toEqual(["已逾期1", "快到期2"]);

    tick("filter-due", "overdue");
    await waitFor(() => expect(shownIds()).toEqual(["rc-high-over"]));
    tick("filter-due", "overdue");
    tick("filter-due", "soon");
    await waitFor(() => expect(shownIds()).toEqual(["rc-mid-soon", "rc-own-long"]));
    tick("filter-due", "overdue");
    await waitFor(() => expect(shownIds()).toEqual(["rc-high-over", "rc-mid-soon", "rc-own-long"]));
    expect(trigger.textContent).toBe("任務到期 · 2");
  });

  it("開卡人 AND 任務優先序 AND 任務到期 → only a card passing all three stays, and each axis counts what the OTHER axes let through", async () => {
    seed();
    const { findAllByTestId } = renderPage();
    await waitFor(async () => expect(await findAllByTestId("waiting-card")).toHaveLength(5));
    expect(optionCounts("filter-due")).toEqual({ overdue: "1", soon: "1" });

    tick("filter-opener", "kyle");
    await waitFor(() => expect(shownIds()).toEqual(["rc-mid-soon", "rc-low-later", "rc-notask"]));
    expect(optionCounts("filter-priority")).toEqual({ high: "0", mid: "1", low: "1", frozen: "0", notask: "1" });
    expect(optionCounts("filter-due")).toEqual({ overdue: "0", soon: "1" });

    tick("filter-due", "soon");
    await waitFor(() => expect(shownIds()).toEqual(["rc-mid-soon"]));
    expect(optionCounts("filter-priority")).toEqual({ high: "0", mid: "1", low: "0", frozen: "0", notask: "0" });
    expect(optionCounts("filter-due")).toEqual({ overdue: "0", soon: "1" });

    tick("filter-priority", "mid");
    await waitFor(() => expect(shownIds()).toEqual(["rc-mid-soon"]));
    tick("filter-opener", "kyle");
    await waitFor(() => expect(shownIds()).toEqual(["rc-mid-soon"]));
    expect(optionCounts("filter-opener")).toEqual({ kyle: "1" });
  });

  it("an id whose card fails the 優先序 axis → filtered-empty, not the card", async () => {
    seed();
    const { findAllByTestId, findByTestId } = renderPage();
    await waitFor(async () => expect(await findAllByTestId("waiting-card")).toHaveLength(5));
    tick("filter-priority", "low");
    applyId("rc-high-over");
    expect((await findByTestId("replies-empty")).textContent).toBe("沒有符合篩選條件的請示");
    expect(shownIds()).toEqual([]);

    tick("filter-priority", "high");
    await waitFor(() => expect(shownIds()).toEqual(["rc-high-over"]));
  });

  it("every axis narrows each label's list and its count alike — 等待回覆, 稍後再看 and 近期已回覆", async () => {
    seed();
    const now = Date.now() / 1000;
    __injectMockReplyCard(
      mkCard({ id: "rc-snoozed-high", createdTs: now - 9 * 60, snoozedUntilTs: now + H, task: { id: "T-5", typeKey: "", title: "", priority: "high" } })
    );
    __injectMockReplyCard(
      mkCard({ id: "rc-snoozed-low", createdTs: now - 9 * 60, snoozedUntilTs: now + 2 * H, task: { id: "T-6", typeKey: "", title: "", priority: "low" } })
    );
    __injectMockReplyCard(
      mkCard({
        id: "rc-done-high",
        status: "answered",
        answeredTs: now - 60,
        answer: { optionIdxs: [0], text: "", attachments: [] },
        task: { id: "T-8", typeKey: "", title: "", priority: "high", dueTs: now - H },
      })
    );
    __injectMockReplyCard(
      mkCard({
        id: "rc-done-kyle-high",
        from: "kyle",
        status: "answered",
        answeredTs: now - 90,
        answer: { optionIdxs: [0], text: "", attachments: [] },
        task: { id: "T-9", typeKey: "", title: "", priority: "high" },
      })
    );
    __injectMockReplyCard(
      mkCard({
        id: "rc-done-notask",
        status: "answered",
        answeredTs: now - 120,
        answer: { optionIdxs: [0], text: "", attachments: [] },
        task: null,
      })
    );
    const { findAllByTestId, queryByTestId } = renderPage();
    await waitFor(async () => expect(await findAllByTestId("waiting-card")).toHaveLength(5));
    const count = () => queryByTestId("replies-count")?.textContent ?? null;
    const counts = async () => {
      const out: (string | null)[] = [];
      for (const v of ["waiting", "snoozed", "answered"] as const) {
        await selectRepliesTab(v);
        out.push(count());
      }
      return out;
    };
    expect(count()).toBe("5 張請示卡");
    await selectRepliesTab("snoozed");
    expect(count()).toBe("2 張請示卡");
    await selectRepliesTab("waiting");

    tick("filter-priority", "high");
    await waitFor(() => expect(shownIds()).toEqual(["rc-high-over"]));
    expect(count()).toBe("1 張請示卡");
    await selectRepliesTab("snoozed");
    expect(shownIds()).toEqual(["rc-snoozed-high"]);
    expect(count()).toBe("1 張請示卡");
    await selectRepliesTab("answered");
    expect(count(), "the count read knows nothing of the filter").toBeNull();
    await waitFor(() => expect(shownIds()).toEqual(["rc-done-high", "rc-done-kyle-high"]));
    expect(count()).toBe("2 張請示卡");

    tick("filter-opener", "kyle");
    await waitFor(() => expect(shownIds()).toEqual(["rc-done-kyle-high"]));
    expect(await counts()).toEqual(["0 張請示卡", "0 張請示卡", "1 張請示卡"]);
    tick("filter-opener", "kyle");
    tick("filter-priority", "high");
    tick("filter-due", "overdue");
    await waitFor(() => expect(shownIds()).toEqual(["rc-done-high"]));
    expect(await counts()).toEqual(["1 張請示卡", "0 張請示卡", "1 張請示卡"]);
  });

  it("清除篩選 lifts 任務優先序 and 任務到期 as well", async () => {
    seed();
    const { findAllByTestId, findByTestId } = renderPage();
    await waitFor(async () => expect(await findAllByTestId("waiting-card")).toHaveLength(5));
    await openFiltersWhenReady();
    expect(document.querySelector('[data-testid="replies-filter-clear"]')).toBeNull();
    tick("filter-priority", "high");
    tick("filter-due", "overdue");
    await waitFor(() => expect(shownIds()).toEqual(["rc-high-over"]));

    fireEvent.click(await findByTestId("replies-filter-clear"));
    await waitFor(() => expect(shownIds()).toHaveLength(5));
    expect(document.querySelector('[data-testid="filter-priority"]')?.textContent).toContain("所有任務優先序");
    expect(document.querySelector('[data-testid="filter-due"]')?.textContent).toContain("所有任務到期");
  });
});

describe("請示卡 聊天 header 跳轉 (#replies/opener/<id>)", () => {
  const H = 3600;
  function seed() {
    const now = Date.now() / 1000;
    __injectMockReplyCard(mkCard({ id: "rc-wait-mira", createdTs: now - 60 }));
    __injectMockReplyCard(mkCard({ id: "rc-wait-mira2", createdTs: now - 90 }));
    __injectMockReplyCard(mkCard({ id: "rc-wait-kyle", from: "kyle", createdTs: now - 120 }));
    __injectMockReplyCard(mkCard({ id: "rc-later", createdTs: now - 180, snoozedUntilTs: now + H }));
    __injectMockReplyCard(
      mkCard({
        id: "rc-done",
        status: "answered",
        answeredTs: now - 60,
        answer: { optionIdxs: [0], text: "", attachments: [] },
      })
    );
  }
  function shownIds(): string[] {
    return [...document.querySelectorAll<HTMLElement>("[data-reply-card-id][aria-expanded]")].map(
      (el) => el.dataset.replyCardId!
    );
  }
  const section = (testId: string) => document.querySelector(`[data-testid="${testId}"]`);
  const openerTrigger = () => {
    openFilters();
    return document.querySelector('[data-testid="filter-opener"]')!;
  };
  const selectedTab = () =>
    document.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute("data-testid");
  function RoutedPage() {
    const [route] = useHashRoute();
    return <RepliesPage replyCardId={route.replyCardId} openerId={route.openerId} />;
  }
  function renderRouted() {
    return render(
      <I18nProvider>
        <ReplyCardsProvider>
          <RoutedPage />
        </ReplyCardsProvider>
      </I18nProvider>
    );
  }

  it("without the route the page opens on 等待回覆 with every waiting card and offers no 清除篩選", async () => {
    seed();
    renderRouted();
    await waitFor(() =>
      expect(shownIds()).toEqual(["rc-wait-mira", "rc-wait-mira2", "rc-wait-kyle"])
    );
    expect(selectedTab()).toBe("replies-tab-waiting");
    expect(section("replies-filter-count")).toBeNull();
    expect(section("replies-filter-clear")).toBeNull();
  });

  it("the route lands on 等待回覆 with that opener: their waiting cards, as many as the count line says, with 清除篩選", async () => {
    seed();
    window.location.hash = "#replies/opener/mira";
    renderRouted();
    await waitFor(() => expect(shownIds()).toEqual(["rc-wait-mira", "rc-wait-mira2"]));
    expect(selectedTab()).toBe("replies-tab-waiting");
    expect(section("replies-count")!.textContent).toBe("2 張請示卡");
    expect(section("replies-filter-count")!.textContent).toBe("1");
    expect(openerTrigger().textContent).toBe("Mira");
    expect(section("replies-filter-clear")).not.toBeNull();
  });

  it("committing an id under it leaves only that card, the id staying in its field", async () => {
    seed();
    window.location.hash = "#replies/opener/mira";
    renderRouted();
    await waitFor(() => expect(shownIds()).toEqual(["rc-wait-mira", "rc-wait-mira2"]));
    applyId("rc-wait-mira2");
    await waitFor(() => expect(shownIds()).toEqual(["rc-wait-mira2"]));
    expect(idField().value).toBe("rc-wait-mira2");
  });

  it("稍後再看 under the route shows that opener's snoozed card, the hash kept", async () => {
    seed();
    window.location.hash = "#replies/opener/mira";
    renderRouted();
    await waitFor(() => expect(shownIds()).toEqual(["rc-wait-mira", "rc-wait-mira2"]));
    await selectRepliesTab("snoozed");
    expect(shownIds()).toEqual(["rc-later"]);
    expect(window.location.hash).toBe("#replies/opener/mira");
  });

  it("清除篩選 returns to #replies with every field cleared and the label kept", async () => {
    seed();
    window.location.hash = "#replies/opener/mira";
    const { findAllByTestId, getByTestId } = renderRouted();
    await waitFor(() => expect(shownIds()).toEqual(["rc-wait-mira", "rc-wait-mira2"]));

    await openFiltersWhenReady();
    fireEvent.click(getByTestId("replies-filter-clear"));
    expect(window.location.hash).toBe("#replies");
    expect(await findAllByTestId("waiting-card")).toHaveLength(3);
    expect(selectedTab()).toBe("replies-tab-waiting");
    expect(openerTrigger().textContent).toBe("所有開卡人");
    expect(section("replies-filter-clear")).toBeNull();
  });

  it("arriving from a #replies/card/<id> link drops that id and shows the opener's waiting cards", async () => {
    seed();
    window.location.hash = "#replies/card/rc-done";
    renderRouted();
    await waitFor(() => expect(shownIds()).toEqual(["rc-done"]));
    expect(selectedTab()).toBe("replies-tab-answered");

    window.location.hash = "#replies/opener/mira";
    await waitFor(() => expect(shownIds()).toEqual(["rc-wait-mira", "rc-wait-mira2"]));
    expect(selectedTab()).toBe("replies-tab-waiting");
    expect(idField().value).toBe("");
  });

  it.each([
    ["straight from the opener jump", "jump"],
    ["after 稍後再看 was selected under the opener jump", "snoozed"],
    ["after 任務優先序 高 was picked on plain #replies", "priority"],
  ])("a #replies/card/<id> link %s shows that card under its label, every other field cleared", async (_name, start) => {
    seed();
    window.location.hash = start === "priority" ? "#replies" : "#replies/opener/mira";
    renderRouted();
    if (start === "priority") {
      await waitFor(() => expect(shownIds()).toHaveLength(3));
      openFilters();
      fireEvent.click(document.querySelector('[data-testid="filter-priority"]')!);
      fireEvent.click(document.querySelector('[data-testid="filter-priority-opt-high"] input')!);
      await waitFor(() => expect(shownIds()).toEqual([]));
    } else {
      await waitFor(() => expect(shownIds()).toEqual(["rc-wait-mira", "rc-wait-mira2"]));
    }
    if (start === "snoozed") {
      await selectRepliesTab("snoozed");
      expect(shownIds()).toEqual(["rc-later"]);
    }

    window.location.hash = "#replies/card/rc-wait-kyle";
    await waitFor(() => expect(shownIds()).toEqual(["rc-wait-kyle"]));
    expect(selectedTab()).toBe("replies-tab-waiting");
    expect(openerTrigger().textContent).toBe("所有開卡人");
    expect(document.querySelector('[data-testid="filter-priority"]')!.textContent).toBe("所有任務優先序");
  });

  it("unticking the opener with no waiting card at all says ✓ 目前沒有待處理的請示", async () => {
    const now = Date.now() / 1000;
    __injectMockReplyCard(mkCard({ id: "rc-later", createdTs: now - 180, snoozedUntilTs: now + H }));
    window.location.hash = "#replies/opener/mira";
    const { findByTestId, getByTestId, queryByTestId } = renderRouted();
    expect((await findByTestId("replies-empty")).textContent).toBe("沒有符合篩選條件的請示");

    fireEvent.click(openerTrigger());
    fireEvent.click(document.querySelector('[data-testid="filter-opener-opt-mira"] input')!);
    await waitFor(() => expect(getByTestId("replies-empty").textContent).toBe("✓ 目前沒有待處理的請示"));
    expect(selectedTab()).toBe("replies-tab-waiting");
    expect(queryByTestId("replies-filter-clear")).toBeNull();
  });

  it("for a member with no waiting card it says 沒有符合篩選條件的請示, not a blank pane", async () => {
    seed();
    window.location.hash = "#replies/opener/zoe";
    const { findByTestId } = renderRouted();
    expect((await findByTestId("replies-empty")).textContent).toBe("沒有符合篩選條件的請示");
    expect(section("snoozed-card")).toBeNull();
  });
});
