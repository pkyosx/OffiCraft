// T-40: the reply card's options became a SET, and the AI recommendation moved
// off position onto each option's own ai_pick. These are the claims the
// cockpit half of that change rests on, and nothing else in the tree holds
// them: the DTO-parity gate does not cover ReplyCard, the style-ownership gate
// does not own replies.css, and the payload-parity roll-call does not list a
// card's inner fields.
//
// On both card kinds a click only stages and one send button submits the staged
// options and the typed text together (owner). What still differs:
//   • a MULTI card collects options and opens with the ai_pick ones ticked; a
//     SINGLE card holds one and opens with none;
//   • the mark on the chip is square on a MULTI card and round on a SINGLE one.

import { describe, it, expect, vi, afterEach } from "vitest";
import { act, render, fireEvent } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import {
  ReplyCardAnsweredBody,
  ReplyCardExpiredBody,
  ReplyCardWaitingBody,
} from "./ReplyCardBody";
import type { ReplyCard, ReplyCardAnswerInput } from "../api/adapter";

function mkCard(over: Partial<ReplyCard> = {}): ReplyCard {
  return {
    id: "rc-1",
    from: "mira",
    kind: "decision",
    summary: "這批要走哪幾條線？",
    body: "",
    // ai_pick sits on the SECOND option ON PURPOSE. A reader that still keys
    // off index 0 agrees with a first-option fixture no matter what it does.
    options: [
      { text: "走海運", aiPick: false },
      { text: "走空運", aiPick: true },
      { text: "先擱著", aiPick: false },
    ],
    selectMode: "multi",
    status: "waiting",
    attachments: [],
    createdTs: Date.now() / 1000 - 600,
    answeredTs: null,
    chatMessageId: "msg-1",
    answer: null,
    ...over,
  };
}

/** A card whose options carry NO ai_pick. A MULTI card now OPENS with the
 * ai_pick options ticked, so a test about the staging mechanics themselves
 * ("nothing ticked" → send disabled, tick order, …) has to start from a card
 * that genuinely starts empty. The ai_pick fixtures above stay where the tag or
 * the default tick is what is under test. */
function mkPlainCard(over: Partial<ReplyCard> = {}): ReplyCard {
  return mkCard({
    options: [
      { text: "走海運", aiPick: false },
      { text: "走空運", aiPick: false },
      { text: "先擱著", aiPick: false },
    ],
    ...over,
  });
}

function renderWaiting(card: ReplyCard) {
  const sent: ReplyCardAnswerInput[] = [];
  const u = render(
    <I18nProvider>
      <ReplyCardWaitingBody
        card={card}
        onAnswer={async (input) => {
          sent.push(input);
        }}
      />
    </I18nProvider>,
  );
  const chips = () => [...u.container.querySelectorAll(".reply-option")];
  const marks = () => [
    ...u.container.querySelectorAll(".reply-option__mark"),
  ];
  const send = () => u.container.querySelector(".chat__send") as HTMLButtonElement;
  return { ...u, sent, chips, marks, send };
}

function queryAllSelectButtons(root: Element) {
  return [
    ...root.querySelectorAll(
      "[data-testid='reply-select-all'], [data-testid='reply-select-clear']",
    ),
  ];
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ReplyCardWaitingBody", () => {
  it("keeps the send button disabled and fires no answer while nothing is ticked and nothing is typed", async () => {
    const { sent, chips, send, getByPlaceholderText } = renderWaiting(mkPlainCard());

    expect(send().disabled).toBe(true);
    fireEvent.click(send());
    expect(sent).toEqual([]);
    // …and the keyboard route is refused too. jsdom does not dispatch a click
    // on a disabled button, so the assertion above only ever exercises the
    // attribute; Enter reaches the submit path itself, which has to refuse an
    // empty answer on its own.
    fireEvent.keyDown(getByPlaceholderText("輸入其他回覆或補充說明…"), { key: "Enter" });
    expect(sent).toEqual([]);

    // One tick arms it; un-ticking that same chip disarms it again — "nothing
    // circled" has to stay reachable, because that is the state this button
    // refuses to send.
    fireEvent.click(chips()[0]);
    expect(send().disabled).toBe(false);
    fireEvent.click(chips()[0]);
    expect(send().disabled).toBe(true);
    fireEvent.click(send());
    expect(sent).toEqual([]);
  });

  it("sends the same answer whichever order the same options were ticked in", async () => {
    const a = renderWaiting(mkPlainCard());
    fireEvent.click(a.chips()[2]);
    fireEvent.click(a.chips()[0]);
    fireEvent.click(a.send());
    await act(async () => {});
    a.unmount();

    const b = renderWaiting(mkPlainCard());
    fireEvent.click(b.chips()[0]);
    fireEvent.click(b.chips()[2]);
    fireEvent.click(b.send());
    b.unmount();

    expect(a.sent).toEqual([
      { optionIdxs: [0, 2], text: "", attachments: [] },
    ]);
    expect(a.sent).toEqual(b.sent);
  });

  it("carries the ticked options and the typed text in ONE answer", async () => {
    const { sent, chips, send, getByPlaceholderText } = renderWaiting(
      mkPlainCard(),
    );
    fireEvent.click(chips()[1]);
    fireEvent.change(getByPlaceholderText("輸入其他回覆或補充說明…"), {
      target: { value: "空運那條要走 DHL" },
    });
    fireEvent.click(send());

    // ONE call, not two: the options and the free text used to be two separate
    // POSTs, and the second one hit the one-shot close as a 409.
    expect(sent).toEqual([
      { optionIdxs: [1], text: "空運那條要走 DHL", attachments: [] },
    ]);
  });

  it("holds one option of a single card, sent by the send button and never by the click", async () => {
    const { sent, chips, marks, send } = renderWaiting(mkCard({ selectMode: "single" }));
    const picked = () => chips().map((e) => e.getAttribute("data-selected") === "true");
    const lit = () => marks().map((e) => e.className.includes("reply-option__mark--on"));

    fireEvent.click(chips()[2]);
    expect([picked(), lit()]).toEqual([[false, false, true], [false, false, true]]);
    // Another option takes its place.
    fireEvent.click(chips()[1]);
    expect([picked(), lit()]).toEqual([[false, true, false], [false, true, false]]);
    // The same one again takes it back, and there is nothing left to send.
    expect(send().disabled).toBe(false);
    fireEvent.click(chips()[1]);
    expect([picked(), lit()]).toEqual([[false, false, false], [false, false, false]]);
    expect(send().disabled).toBe(true);
    await act(async () => {});
    expect(sent, "a click on an option is not an answer").toEqual([]);

    fireEvent.click(chips()[0]);
    fireEvent.click(send());
    expect(sent).toEqual([{ optionIdxs: [0], text: "", attachments: [] }]);
  });

  it.each(["the send button", "Enter"])("sends a single card's option with the typed text, once, by %s", async (by) => {
    const { sent, chips, send, getByPlaceholderText } = renderWaiting(mkCard({ selectMode: "single" }));
    const box = getByPlaceholderText("輸入其他回覆或補充說明…");
    fireEvent.click(chips()[1]);
    fireEvent.change(box, { target: { value: "但空運要先問報價" } });
    expect(sent).toEqual([]);
    // A double click, or a key held down.
    const button = send();
    for (let i = 0; i < 2; i++) {
      if (by === "Enter") fireEvent.keyDown(box, { key: "Enter", repeat: i > 0 });
      else fireEvent.click(button);
    }
    await act(async () => {});
    expect(sent).toEqual([{ optionIdxs: [1], text: "但空運要先問報價", attachments: [] }]);
  });

  it("refuses a wholly empty answer on a single card, and sends words alone without an option", async () => {
    const { sent, send, getByPlaceholderText } = renderWaiting(
      mkCard({ selectMode: "single" }),
    );
    expect(send().disabled).toBe(true);
    fireEvent.keyDown(getByPlaceholderText("輸入其他回覆或補充說明…"), { key: "Enter" });
    expect(sent).toEqual([]);

    fireEvent.change(getByPlaceholderText("輸入其他回覆或補充說明…"), {
      target: { value: "都不要" },
    });
    fireEvent.click(send());
    expect(sent).toEqual([{ text: "都不要", attachments: [] }]);
  });

  it("marks a multi card's options with a square box and a single card's with a round one", async () => {
    // The shape is the card kind said wordlessly. Assert the CLASS, which is what
    // replies.css paints from.
    for (const [selectMode, shape] of [["multi", "check"], ["single", "round"]] as const) {
      const { chips, marks, unmount } = renderWaiting(mkCard({ selectMode }));
      expect(marks().map((e) => e.className.includes(`reply-option__mark--${shape}`))).toEqual([true, true, true]);
      expect(chips().map((e) => e.textContent)).toEqual(["走海運", "走空運AI 建議", "先擱著"]);
      unmount();
    }
  });

  it("gives multi chips checkbox semantics and single chips those of a toggle button", async () => {
    const multi = renderWaiting(mkPlainCard());
    expect(multi.chips().map((e) => e.getAttribute("role"))).toEqual([
      "checkbox",
      "checkbox",
      "checkbox",
    ]);
    expect(multi.chips().map((e) => e.getAttribute("aria-checked"))).toEqual([
      "false",
      "false",
      "false",
    ]);
    // aria-pressed is a DIFFERENT promise (a toggle button) and must not ride
    // alongside — a screen reader would be told two things about one widget.
    expect(multi.chips().every((e) => !e.hasAttribute("aria-pressed"))).toBe(
      true,
    );
    fireEvent.click(multi.chips()[2]);
    expect(multi.chips()[2].getAttribute("aria-checked")).toBe("true");
    multi.unmount();

    // Not radios: a second click takes the option back.
    const single = renderWaiting(mkCard({ id: "rc-single", selectMode: "single" }));
    const pressed = () => single.chips().map((e) => e.getAttribute("aria-pressed"));
    expect(single.chips().every((e) => !e.hasAttribute("role") && !e.hasAttribute("aria-checked"))).toBe(true);
    expect(pressed()).toEqual(["false", "false", "false"]);
    fireEvent.click(single.chips()[2]);
    expect(pressed()).toEqual(["false", "false", "true"]);
  });

  it("tags the option that carries ai_pick, and counts the ticks on a multi card", async () => {
    const { chips, getByTestId } = renderWaiting(mkCard());

    // Every chip WHOLE: wording and exactly the tags it earned. The AI
    // tag rides the SECOND option — that is where ai_pick is — and a reader
    // that still tags index 0 disagrees with both of the first two strings.
    expect(chips().map((e) => e.textContent)).toEqual([
      "走海運",
      "走空運AI 建議",
      "先擱著",
    ]);
    // The count opens on the ai_pick default, not on zero.
    expect(getByTestId("reply-selected-count").textContent).toBe("已選 1 項");

    fireEvent.click(chips()[0]);
    fireEvent.click(chips()[2]);
    expect(getByTestId("reply-selected-count").textContent).toBe("已選 3 項");
    // The tags did not move when the ticks did: ai_pick is a property of the
    // OFFER, not of the answer.
    expect(chips().map((e) => e.getAttribute("data-selected"))).toEqual([
      "true",
      "true",
      "true",
    ]);
    expect(chips()[1].textContent).toBe("走空運AI 建議");
  });

  it("opens a multi card with the ai_pick options already ticked, and a single card with nothing", async () => {
    // owner 2026-08-31: 「多選的時候，UI 應該要預設就先把我勾好 AI 建議的」. TWO
    // ai_pick options, neither of them the first, so a reader that pre-ticks
    // index 0 or stops at the first hit disagrees here.
    const twoAi = (over: Partial<ReplyCard> = {}) =>
      mkCard({
        options: [
          { text: "走海運", aiPick: false },
          { text: "走空運", aiPick: true },
          { text: "先擱著", aiPick: true },
        ],
        ...over,
      });
    const multi = renderWaiting(twoAi());
    expect(multi.chips().map((e) => e.getAttribute("data-selected"))).toEqual([
      "false",
      "true",
      "true",
    ]);
    expect(multi.getByTestId("reply-selected-count").textContent).toBe(
      "已選 2 項",
    );
    multi.unmount();

    // 🔴 An owner who only types his own answer must not send the AI's option along.
    const single = renderWaiting(twoAi({ selectMode: "single" }));
    expect(
      single.chips().every((e) => e.getAttribute("data-selected") === "false"),
      "a single card must open with nothing picked",
    ).toBe(true);
    expect(single.sent, "and nothing may have been sent by the render").toEqual(
      [],
    );
    single.unmount();

    // A multi card with no recommendation at all opens empty, as it always did.
    const none = renderWaiting(mkPlainCard());
    expect(
      none.chips().every((e) => e.getAttribute("data-selected") === "false"),
    ).toBe(true);
    expect(none.getByTestId("reply-selected-count").textContent).toBe(
      "已選 0 項",
    );
    // …and the empty-answer guard still stands: the send button refuses it.
    expect(none.send().disabled).toBe(true);
    none.unmount();

    // The owner un-ticking the AI's defaults gets back to unsendable — the
    // guard is not bypassed by having started full.
    const undone = renderWaiting(twoAi());
    fireEvent.click(undone.chips()[1]);
    fireEvent.click(undone.chips()[2]);
    expect(undone.getByTestId("reply-selected-count").textContent).toBe(
      "已選 0 項",
    );
    expect(undone.send().disabled).toBe(true);
    fireEvent.click(undone.send());
    expect(undone.sent).toEqual([]);
  });

  it("ticks every option with 全選 and none with 清除, sending nothing until the send button", async () => {
    const { sent, chips, send, getByTestId, getByPlaceholderText } =
      renderWaiting(mkCard());
    fireEvent.change(getByPlaceholderText("輸入其他回覆或補充說明…"), {
      target: { value: "都走" },
    });

    fireEvent.click(getByTestId("reply-select-all"));
    expect(chips().map((e) => e.getAttribute("data-selected"))).toEqual([
      "true",
      "true",
      "true",
    ]);
    expect(getByTestId("reply-selected-count").textContent).toBe("已選 3 項");
    expect(sent).toEqual([]);

    fireEvent.click(getByTestId("reply-select-clear"));
    expect(chips().map((e) => e.getAttribute("data-selected"))).toEqual([
      "false",
      "false",
      "false",
    ]);
    expect(getByTestId("reply-selected-count").textContent).toBe("已選 0 項");
    expect(sent).toEqual([]);
    expect(
      (getByPlaceholderText("輸入其他回覆或補充說明…") as HTMLTextAreaElement).value,
      "the typed text survives both buttons",
    ).toBe("都走");

    fireEvent.click(getByTestId("reply-select-all"));
    fireEvent.click(send());
    expect(sent).toEqual([
      { optionIdxs: [0, 1, 2], text: "都走", attachments: [] },
    ]);
  });

  it("labels 全選 and 清除 in the active language", async () => {
    const zh = renderWaiting(mkCard());
    expect(zh.getByTestId("reply-select-all").textContent).toBe("全選");
    expect(zh.getByTestId("reply-select-clear").textContent).toBe("清除");
    zh.unmount();

    localStorage.setItem("oc.language", "en");
    try {
      const en = renderWaiting(mkCard());
      expect(en.getByTestId("reply-select-all").textContent).toBe("Select all");
      expect(en.getByTestId("reply-select-clear").textContent).toBe(
        "Clear",
      );
    } finally {
      localStorage.removeItem("oc.language");
    }
  });

  it("offers no 全選 or 清除 on a single card", async () => {
    const { queryByTestId } = renderWaiting(mkCard({ selectMode: "single" }));
    expect(queryByTestId("reply-select-all")).toBeNull();
    expect(queryByTestId("reply-select-clear")).toBeNull();
  });

});

describe("ReplyCardAnsweredBody", () => {
  function answered(over: Partial<ReplyCard> = {}) {
    return mkCard({
      status: "answered",
      answeredTs: Date.now() / 1000 - 60,
      answer: { optionIdxs: [0, 2], text: "", attachments: [] },
      ...over,
    });
  }

  function renderAnswered(card: ReplyCard) {
    const sent: ReplyCardAnswerInput[] = [];
    const u = render(
      <I18nProvider>
        <ReplyCardAnsweredBody
          card={card}
          onReanswer={async (input) => {
            sent.push(input);
          }}
        />
      </I18nProvider>,
    );
    return { ...u, sent };
  }

  it("lists every circled option on the final answer row", async () => {
    const { getByTestId, getAllByTestId } = renderAnswered(answered());
    expect(
      getAllByTestId("reply-answer-option").map((e) => e.textContent),
    ).toEqual(["走海運", "先擱著"]);
    // 你選的 always; AI 建議 only because one of the circled options carries
    // ai_pick. Neither of the two circled indices is 0, so a positional reader
    // would print this row without the AI tag.
    expect(getByTestId("final-answer").textContent).toBe("你選的走海運先擱著");
  });

  it("drops the AI 建議 tag when no circled option carries ai_pick", async () => {
    const { getByTestId } = renderAnswered(
      answered({ answer: { optionIdxs: [0], text: "", attachments: [] } }),
    );
    expect(getByTestId("final-answer").textContent).toBe("你選的走海運");
  });

  it("seeds 重新決定 from the standing answer and revises it in one send", async () => {
    const { sent, container, getByText } = renderAnswered(answered());
    fireEvent.click(getByText("查看當初選項"));
    fireEvent.click(getByText("重新決定"));

    const chips = [...container.querySelectorAll(".reply-option")];
    // Edit mode opens on the answer that is standing — 「改掉三個裡的一個」 must
    // not start from nothing — and the 目前 tag keeps naming that same answer.
    expect(chips.map((e) => e.getAttribute("data-selected"))).toEqual([
      "true",
      "false",
      "true",
    ]);
    expect(chips.map((e) => e.textContent)).toEqual([
      "走海運目前",
      "走空運AI 建議",
      "先擱著目前",
    ]);

    fireEvent.click(chips[1]);
    fireEvent.click(container.querySelector(".chat__send")!);
    expect(sent).toEqual([
      { optionIdxs: [0, 1, 2], text: "", attachments: [] },
    ]);
  });

  it("re-decides a single card with nothing picked and its option marked 目前, and sends only on the send button", async () => {
    const { sent, container, getByText } = renderAnswered(
      answered({
        selectMode: "single",
        answer: { optionIdxs: [0], text: "", attachments: [] },
      }),
    );
    fireEvent.click(getByText("查看當初選項"));
    fireEvent.click(getByText("重新決定"));
    const chips = [...container.querySelectorAll(".reply-option")];
    const picked = () => chips.map((e) => e.getAttribute("data-selected"));
    const send = container.querySelector<HTMLButtonElement>(".chat__send")!;
    expect([picked(), send.disabled]).toEqual([["false", "false", "false"], true]);
    expect(chips[0].textContent).toBe("走海運目前");
    fireEvent.click(chips[1]);
    expect(picked()).toEqual(["false", "true", "false"]);
    expect(sent).toEqual([]);
    fireEvent.click(send);
    expect(sent).toEqual([{ optionIdxs: [1], text: "", attachments: [] }]);
  });

  it("re-decides a single card in words alone", async () => {
    const { sent, container, getByText } = renderAnswered(
      answered({
        selectMode: "single",
        answer: { optionIdxs: [0], text: "", attachments: [] },
      }),
    );
    fireEvent.click(getByText("查看當初選項"));
    fireEvent.click(getByText("重新決定"));
    fireEvent.change(container.querySelector("textarea")!, { target: { value: "都不要，先暫停" } });
    fireEvent.click(container.querySelector(".chat__send")!);
    expect(sent).toEqual([{ text: "都不要，先暫停", attachments: [] }]);
  });

  it("reviews the original options without offering a control", async () => {
    // 查看當初選項 BEFORE 重新決定 is a statement about a decision already
    // taken: a live-looking tick box would be an affordance that does nothing.
    const { container, getByText } = renderAnswered(answered());
    fireEvent.click(getByText("查看當初選項"));

    const chips = [...container.querySelectorAll(".reply-option")];
    expect(chips.every((e) => (e as HTMLButtonElement).disabled)).toBe(true);
    expect(chips.every((e) => !e.hasAttribute("role"))).toBe(true);
    expect(chips.every((e) => !e.hasAttribute("aria-checked"))).toBe(true);
    // …but it still SHOWS which ones were circled: the mark lights on the
    // standing answer, not on nothing.
    expect(
      [...container.querySelectorAll(".reply-option__mark")].map((e) =>
        e.className.includes("reply-option__mark--on"),
      ),
    ).toEqual([true, false, true]);
    expect(queryAllSelectButtons(container)).toEqual([]);
  });

  it("restages 重新決定 with 全選 and 清除 and sends only on the send button", async () => {
    const { sent, container, getByText, getByTestId } =
      renderAnswered(answered());
    fireEvent.click(getByText("查看當初選項"));
    fireEvent.click(getByText("重新決定"));
    const chips = () => [...container.querySelectorAll(".reply-option")];

    fireEvent.click(getByTestId("reply-select-clear"));
    expect(chips().map((e) => e.getAttribute("data-selected"))).toEqual([
      "false",
      "false",
      "false",
    ]);
    fireEvent.click(getByTestId("reply-select-all"));
    expect(chips().map((e) => e.getAttribute("data-selected"))).toEqual([
      "true",
      "true",
      "true",
    ]);
    expect(sent).toEqual([]);

    fireEvent.click(container.querySelector(".chat__send")!);
    expect(sent).toEqual([
      { optionIdxs: [0, 1, 2], text: "", attachments: [] },
    ]);
  });
});

describe("ReplyCardExpiredBody", () => {
  it("offers no control on a card nobody can answer any more", async () => {
    const { container } = render(
      <I18nProvider>
        <ReplyCardExpiredBody
          card={mkCard({ status: "expired", selectMode: "single" })}
        />
      </I18nProvider>,
    );
    expect(
      [...container.querySelectorAll(".reply-option")].every(
        (e) => (e as HTMLButtonElement).disabled,
      ),
    ).toBe(true);
    expect(container.querySelectorAll(".reply-option")).toHaveLength(3);
  });

  it("offers no 全選 or 清除 on an expired multi card", async () => {
    const { container } = render(
      <I18nProvider>
        <ReplyCardExpiredBody card={mkCard({ status: "expired" })} />
      </I18nProvider>,
    );
    expect(container.querySelectorAll(".reply-option")).toHaveLength(3);
    expect(queryAllSelectButtons(container)).toEqual([]);
  });
});
