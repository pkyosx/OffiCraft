import { useEffect, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { useEscapeLayer } from "../lib/useEscapeLayer";
import { AssistantNotice } from "./AssistantNotice";

afterEach(cleanup);

const TEXT = "已交由 Mira 處理：清理 alpha。";

/** A menu that closes on Esc and on a press outside it, like the avatar menu. */
function Host({ onMenuEscape, onOutside }: { onMenuEscape: () => void; onOutside: () => void }) {
  const [open, setOpen] = useState(false);
  useEscapeLayer(onMenuEscape);
  useEffect(() => {
    document.addEventListener("mousedown", onOutside);
    return () => document.removeEventListener("mousedown", onOutside);
  }, [onOutside]);
  return (
    <div>
      <button onClick={() => setOpen(true)}>清理</button>
      {open && <AssistantNotice text={TEXT} onClose={() => setOpen(false)} />}
    </div>
  );
}

function open() {
  const onMenuEscape = vi.fn();
  const onOutside = vi.fn();
  render(
    <I18nProvider>
      <Host onMenuEscape={onMenuEscape} onOutside={onOutside} />
    </I18nProvider>,
  );
  const button = screen.getByRole("button", { name: "清理" });
  button.focus();
  fireEvent.click(button);
  return { onMenuEscape, onOutside, button };
}

describe("AssistantNotice", () => {
  it("is a dialog on <body> named by its text, with focus on 知道了, which closes it and gives focus back", () => {
    const { button } = open();
    const dialog = screen.getByRole("dialog", { name: TEXT });
    expect(dialog.parentElement).toBe(document.body);
    const close = screen.getByRole("button", { name: "知道了" });
    expect(document.activeElement).toBe(close);
    fireEvent.click(close);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("under Esc closes alone; the next Esc reaches the menu under it", () => {
    const { onMenuEscape } = open();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onMenuEscape).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onMenuEscape).toHaveBeenCalledTimes(1);
  });

  it("stays under a press on its backdrop, and no press on it counts as outside the menu", () => {
    const { onOutside, button } = open();
    for (const el of [screen.getByRole("dialog"), screen.getByRole("button", { name: "知道了" })]) fireEvent.mouseDown(el);
    fireEvent.click(screen.getByRole("dialog"));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(onOutside).not.toHaveBeenCalled();
    fireEvent.mouseDown(button);
    expect(onOutside).toHaveBeenCalledTimes(1);
  });
});
