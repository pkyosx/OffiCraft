import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { api } from "../api";
import { toMemberResumeSummary } from "../api/mappers";
import type { WireResumeSummary } from "../api/wire";
import { I18nProvider } from "../i18n";
import { ResumeSummaryCard } from "./ResumeSummaryCard";

const summary = (deleted: boolean) =>
  toMemberResumeSummary({
    chat: [
      {
        id: "c-1",
        from: "mira",
        to: "owner",
        body: "",
        ts: 1,
        attachments: [
          {
            id: "att-1",
            url: "/x",
            filename: "計畫.md",
            mime: "text/markdown",
            is_image: false,
            ...(deleted ? { deleted: { ts: 1, by: "owner", restorable_until: Date.now() / 1000 + 86400 } } : {}),
          },
        ],
      },
    ],
    overview: {},
  } as unknown as WireResumeSummary);

it("marks a deleted attachment, and reads the summary again once it is restored", async () => {
  const read = vi.spyOn(api, "getMemberResumeSummary").mockResolvedValueOnce(summary(true));
  vi.spyOn(api, "restoreAttachments").mockResolvedValue();
  render(
    <I18nProvider>
      <ResumeSummaryCard agentId="mira" />
    </I18nProvider>,
  );
  fireEvent.click(screen.getAllByRole("button")[0]!);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  const openSections = () =>
    screen
      .getAllByRole("button")
      .filter((b) => b.getAttribute("aria-expanded") === "false")
      .forEach((b) => fireEvent.click(b));
  await act(async () => {});
  openSections();
  expect(document.querySelector(".deleted-file__name")!.textContent).toBe("計畫.md");

  read.mockResolvedValueOnce(summary(false));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "復原 計畫.md" })));
  expect(read).toHaveBeenCalledTimes(2);
  expect(document.querySelector(".deleted-file")).toBeNull();
});
