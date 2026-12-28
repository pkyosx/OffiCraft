import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { HintLayer } from "./HintLayer";
import { InstantHint } from "./InstantHint";
import { useEscapeLayer } from "../lib/useEscapeLayer";

const shown = () => screen.queryAllByRole("tooltip").map((el) => el.textContent);

let mouseX = 0;

/** jsdom has no PointerEvent, so it is a MouseEvent carrying the pointerType. */
function hover(el: Element, { pointerType = "mouse", buttons = 0, type = "pointerover", moved = true } = {}) {
  if (moved) mouseX++;
  const event = new MouseEvent(type, { bubbles: true, buttons, clientX: mouseX });
  Object.defineProperty(event, "pointerType", { value: pointerType });
  fireEvent(el, event);
}

const nextFrame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));

function renderPage(children: React.ReactNode) {
  return render(
    <>
      {children}
      <HintLayer />
    </>,
  );
}

const COPY = (
  <>
    <button data-hint="複製" data-testid="copy">
      <svg data-testid="icon" />
    </button>
    <p data-testid="elsewhere">elsewhere</p>
  </>
);

describe("HintLayer", () => {
  afterEach(() => vi.restoreAllMocks());

  it("shows the hint when the mouse enters the element or something inside it, and closes it when the mouse moves elsewhere", () => {
    renderPage(COPY);
    hover(screen.getByTestId("icon"));
    expect(shown()).toEqual(["複製"]);
    hover(screen.getByTestId("elsewhere"));
    expect(shown()).toEqual([]);
  });

  it("shows the hint of a disabled button", () => {
    renderPage(<button disabled data-hint="目前沒有機器在線" data-testid="spawn">喚醒</button>);
    hover(screen.getByTestId("spawn"));
    expect(shown()).toEqual(["目前沒有機器在線"]);
  });

  it("under a tap, shows nothing and the button still does its work once", () => {
    const onClick = vi.fn();
    renderPage(<button data-hint="複製" data-testid="copy" onClick={onClick} />);
    const button = screen.getByTestId("copy");
    hover(button, { pointerType: "touch" });
    expect(shown()).toEqual([]);
    fireEvent.pointerDown(button);
    fireEvent.click(button);
    expect(shown()).toEqual([]);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("shows the hint of a button on keyboard focus until it loses focus, and none for a text field", async () => {
    renderPage(
      <>
        <button data-hint="複製" data-testid="copy" />
        <input data-hint="連結" data-testid="link" />
      </>,
    );
    act(() => screen.getByTestId("copy").focus());
    await nextFrame();
    expect(shown()).toEqual(["複製"]);
    act(() => screen.getByTestId("link").focus());
    await nextFrame();
    expect(shown()).toEqual([]);
    act(() => screen.getByTestId("copy").focus());
    act(() => screen.getByTestId("copy").blur());
    await nextFrame();
    expect(shown(), "focus that only passed by").toEqual([]);
  });

  it("closes on a press and stays closed on that element until the mouse leaves it", () => {
    renderPage(COPY);
    const button = screen.getByTestId("copy");
    hover(button);
    fireEvent.pointerDown(button);
    expect(shown()).toEqual([]);
    hover(screen.getByTestId("icon"));
    expect(shown()).toEqual([]);
    hover(screen.getByTestId("elsewhere"));
    hover(button);
    expect(shown()).toEqual(["複製"]);
  });

  it("shows nothing while a button is held, as in a drag passing over", () => {
    renderPage(COPY);
    fireEvent.pointerDown(screen.getByTestId("elsewhere"));
    hover(screen.getByTestId("copy"), { buttons: 1 });
    expect(shown()).toEqual([]);
  });

  it("shows nothing for what the page moves under a resting mouse, until the mouse moves", () => {
    renderPage(COPY);
    const button = screen.getByTestId("copy");
    hover(screen.getByTestId("elsewhere"));
    hover(button, { moved: false });
    expect(shown()).toEqual([]);
    hover(button, { type: "pointermove" });
    expect(shown()).toEqual(["複製"]);
    hover(screen.getByTestId("elsewhere"), { moved: false });
    expect(shown()).toEqual([]);
    hover(button);
    expect(shown(), "the mouse moves back onto the same element").toEqual(["複製"]);
  });

  it("keeps the hint of a button whose icon is replaced under a resting mouse", () => {
    renderPage(COPY);
    hover(screen.getByTestId("copy"));
    hover(screen.getByTestId("icon"), { moved: false });
    expect(shown()).toEqual(["複製"]);
  });

  it("keeps the hint of keyboard focus while the page moves under a resting mouse", async () => {
    renderPage(COPY);
    act(() => screen.getByTestId("copy").focus());
    await nextFrame();
    hover(document.body);
    act(() => screen.getByTestId("copy").blur());
    act(() => screen.getByTestId("copy").focus());
    await nextFrame();
    hover(screen.getByTestId("elsewhere"), { moved: false });
    expect(shown()).toEqual(["複製"]);
  });

  it("stays closed after Escape while the mouse moves on inside the element", () => {
    renderPage(COPY);
    const button = screen.getByTestId("copy");
    hover(button);
    fireEvent.keyDown(window, { key: "Escape" });
    hover(button, { type: "pointermove" });
    expect(shown()).toEqual([]);
  });

  it("shows the hint inside a box that keeps pointer events to itself", () => {
    renderPage(
      <div data-testid="box">
        <button data-hint="複製" data-testid="copy" />
      </div>,
    );
    screen.getByTestId("box").addEventListener("pointerover", (e) => e.stopPropagation());
    hover(screen.getByTestId("copy"));
    expect(shown()).toEqual(["複製"]);
  });

  it("shows the hint of a pressed element again once the mouse has left the window and come back", () => {
    renderPage(COPY);
    const button = screen.getByTestId("copy");
    hover(button);
    fireEvent.pointerDown(button);
    fireEvent.pointerOut(button, { relatedTarget: null });
    hover(button);
    expect(shown()).toEqual(["複製"]);
  });

  it("stays through a scroll of a box its element is not in", () => {
    renderPage(COPY);
    hover(screen.getByTestId("copy"));
    fireEvent.scroll(screen.getByTestId("elsewhere"));
    expect(shown()).toEqual(["複製"]);
  });

  it.each([
    ["a scroll of a box around it", () => fireEvent.scroll(screen.getByTestId("copy").parentElement!)],
    ["a window resize", () => fireEvent(window, new Event("resize"))],
    ["the window losing focus", () => fireEvent.blur(window)],
    ["the mouse leaving the window", () => fireEvent.pointerOut(screen.getByTestId("copy"), { relatedTarget: null })],
    ["Escape", () => fireEvent.keyDown(window, { key: "Escape" })],
  ])("closes on %s", (_what, happen) => {
    renderPage(COPY);
    hover(screen.getByTestId("copy"));
    expect(shown()).toEqual(["複製"]);
    happen();
    expect(shown()).toEqual([]);
  });

  it("follows the text while shown, and closes when the text is emptied or is what the screen says", async () => {
    const page = (hint?: string) => (
      <>
        <button data-hint={hint} data-testid="copy">
          copy
        </button>
        <HintLayer />
      </>
    );
    const { rerender } = render(page("複製"));
    hover(screen.getByTestId("copy"));
    await act(async () => rerender(page("已複製")));
    expect(shown()).toEqual(["已複製"]);
    await act(async () => rerender(page(undefined)));
    expect(shown()).toEqual([]);

    await act(async () => rerender(page("複製")));
    hover(document.body);
    hover(screen.getByTestId("copy"));
    expect(shown()).toEqual(["複製"]);
    await act(async () => rerender(page("copy")));
    expect(shown()).toEqual([]);
  });

  it("closes when its element is removed", async () => {
    const { rerender } = renderPage(COPY);
    hover(screen.getByTestId("copy"));
    expect(shown()).toEqual(["複製"]);
    await act(async () =>
      rerender(
        <>
          {null}
          <HintLayer />
        </>,
      ),
    );
    expect(shown()).toEqual([]);
  });

  it("keeps one hint on screen together with InstantHint, whichever opens last", () => {
    renderPage(
      <>
        <button data-hint="複製" data-testid="copy" />
        <InstantHint hint="說明" data-testid="info">
          i
        </InstantHint>
      </>,
    );
    const info = screen.getByTestId("info");
    fireEvent.click(info);
    expect(shown()).toEqual(["說明"]);
    hover(screen.getByTestId("copy"));
    expect(shown()).toEqual(["複製"]);
    act(() => info.focus());
    expect(shown()).toEqual(["說明"]);
  });

  it("leaves an InstantHint to show its own hint inside an element that has one", () => {
    renderPage(
      <div data-hint="開啟">
        <InstantHint hint="說明" data-testid="info">
          i
        </InstantHint>
      </div>,
    );
    hover(screen.getByTestId("info"));
    expect(shown()).toEqual([]);
    fireEvent.mouseEnter(screen.getByTestId("info"));
    expect(shown()).toEqual(["說明"]);
  });

  it("lets one Escape close the dialog around the element", () => {
    const onEscape = vi.fn();
    function Dialog() {
      const ref = useRef<HTMLDivElement>(null);
      useEscapeLayer(onEscape, ref);
      return (
        <div ref={ref} role="dialog">
          <button data-hint="關閉" data-testid="close" />
        </div>
      );
    }
    renderPage(<Dialog />);
    hover(screen.getByTestId("close"));
    expect(shown()).toEqual(["關閉"]);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(shown()).toEqual([]);
  });

  describe("on a text that already says what its hint says", () => {
    const CHIP = (
      <button data-hint="傳訊息給負責人">
        <span data-hint="Kyle" data-testid="name" style={{ display: "block", overflow: "hidden" }}>
          Kyle
        </span>
      </button>
    );

    it("shows the hint of the element around it", () => {
      renderPage(CHIP);
      hover(screen.getByTestId("name"));
      expect(shown()).toEqual(["傳訊息給負責人"]);
    });

    it("shows nothing when nothing around it has a hint", () => {
      renderPage(
        <span data-hint="Kyle  Wang" data-testid="name">
          Kyle <b>Wang</b>
        </span>,
      );
      hover(screen.getByTestId("name"));
      expect(shown()).toEqual([]);
    });

    it("shows the full text when the screen cuts it off", () => {
      vi.spyOn(Element.prototype, "scrollWidth", "get").mockReturnValue(200);
      vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(80);
      renderPage(CHIP);
      hover(screen.getByTestId("name"));
      expect(shown()).toEqual(["Kyle"]);
    });
  });
});
