// InlineEdit opened by a host (the machine name's 改名稱 menu item): it mounts
// already editing and reports every close exactly once, since the host
// unmounts it on onClose and would otherwise leave the pencil-only display.

import { describe, it, expect, vi } from "vitest";
import { render, fireEvent, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { InlineEdit } from "./InlineEdit";

function renderOpen(value = "old") {
  const onCommit = vi.fn();
  const onClose = vi.fn();
  render(
    <I18nProvider>
      <InlineEdit value={value} onCommit={onCommit} onClose={onClose} ariaLabel="rename" openOnMount />
    </I18nProvider>
  );
  const input = screen.getByRole("textbox", { name: "rename" }) as HTMLInputElement;
  return { onCommit, onClose, input };
}

describe("InlineEdit openOnMount / onClose", () => {
  it("mounts editing: the field is there, focused, holding the value, with no pencil", () => {
    const { input, onClose } = renderOpen("old");
    expect(input.value).toBe("old");
    expect(document.activeElement).toBe(input);
    expect(screen.queryByRole("button", { name: "rename" })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("without openOnMount it mounts showing the value and the pencil", () => {
    render(
      <I18nProvider>
        <InlineEdit value="old" onCommit={vi.fn()} ariaLabel="rename" />
      </I18nProvider>
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByRole("button", { name: "rename" })).toBeTruthy();
  });

  it("applying a change commits it and closes once", () => {
    const { input, onCommit, onClose } = renderOpen("old");
    fireEvent.change(input, { target: { value: "new" } });
    fireEvent.mouseDown(screen.getByRole("button", { name: "套用" }));
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith("new");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Enter with a change commits it and closes once", () => {
    const { input, onCommit, onClose } = renderOpen("old");
    fireEvent.change(input, { target: { value: "new" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onCommit).toHaveBeenCalledWith("new");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("a save that rejects keeps the field open with the typed value; Enter retries and Escape still closes once", async () => {
    const onCommit = vi.fn(async (_next: string): Promise<boolean> => {
      throw new Error("http 500");
    });
    const onClose = vi.fn();
    render(
      <I18nProvider>
        <InlineEdit value="old" onCommit={onCommit} onClose={onClose} ariaLabel="rename" openOnMount />
      </I18nProvider>
    );
    const input = screen.getByRole("textbox", { name: "rename" }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "new" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(onCommit).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect((screen.getByRole("textbox", { name: "rename" }) as HTMLInputElement).value).toBe("new");
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(onCommit).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      fireEvent.keyDown(screen.getByRole("textbox", { name: "rename" }), { key: "Escape" });
      expect(screen.queryByRole("textbox")).toBeNull();
    });
    expect(onCommit.mock.calls).toEqual([["new"], ["new"]]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("applying an unchanged value closes once without committing", () => {
    const { onCommit, onClose } = renderOpen("old");
    fireEvent.mouseDown(screen.getByRole("button", { name: "套用" }));
    expect(onCommit).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("a press with no mouse behind it applies and cancels too; a mouse's click after its press does nothing more", () => {
    const a = renderOpen("old");
    fireEvent.change(a.input, { target: { value: "new" } });
    fireEvent.click(screen.getByRole("button", { name: "套用" }), { detail: 1 });
    fireEvent.click(screen.getByRole("button", { name: "取消" }), { detail: 1 });
    expect(a.onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "套用" }), { detail: 0 });
    expect(a.onCommit.mock.calls).toEqual([["new"]]);
    expect(a.onClose).toHaveBeenCalledTimes(1);
    document.body.innerHTML = "";

    const b = renderOpen("old");
    fireEvent.change(b.input, { target: { value: "new" } });
    fireEvent.click(screen.getByRole("button", { name: "取消" }), { detail: 0 });
    expect(b.onCommit).not.toHaveBeenCalled();
    expect(b.onClose).toHaveBeenCalledTimes(1);
  });

  it.each(["套用", "取消"])("Escape on the %s button cancels, and is spent there", (name) => {
    const { input, onCommit, onClose } = renderOpen("old");
    fireEvent.change(input, { target: { value: "new" } });
    const passedOn = fireEvent.keyDown(screen.getByRole("button", { name }), { key: "Escape" });
    expect(passedOn, "not default-prevented").toBe(false);
    expect(onCommit).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("while it saves the text cannot change, be sent again or be cancelled; one that was not saved can", async () => {
    let finish: (saved: boolean) => void = () => {};
    const onCommit = vi.fn(() => new Promise<boolean>((resolve) => (finish = resolve)));
    const onClose = vi.fn();
    render(
      <I18nProvider>
        <InlineEdit value="old" onCommit={onCommit} onClose={onClose} ariaLabel="rename" openOnMount />
      </I18nProvider>
    );
    const input = screen.getByRole("textbox", { name: "rename" }) as HTMLInputElement;
    expect(input.readOnly).toBe(false);
    fireEvent.change(input, { target: { value: "new" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.readOnly).toBe(true);
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "套用" }), { detail: 0 });
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "取消" }), { detail: 0 });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    finish(false);
    await waitFor(() => expect(input.readOnly).toBe(false));
    expect(input.value).toBe("new");
  });

  it("cancelling (button or Escape) closes once without committing", () => {
    const a = renderOpen("old");
    fireEvent.change(a.input, { target: { value: "new" } });
    fireEvent.mouseDown(screen.getByRole("button", { name: "取消" }));
    expect(a.onCommit).not.toHaveBeenCalled();
    expect(a.onClose).toHaveBeenCalledTimes(1);
    document.body.innerHTML = "";

    const b = renderOpen("old");
    fireEvent.keyDown(b.input, { key: "Escape" });
    expect(b.onCommit).not.toHaveBeenCalled();
    expect(b.onClose).toHaveBeenCalledTimes(1);
  });
});
