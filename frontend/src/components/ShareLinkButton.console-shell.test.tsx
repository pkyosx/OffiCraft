// The share dialog in a console opened from a static host: whether a phone can
// open the link depends on the station's address, not on this page's.
import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { ShareLinkButton } from "./ShareLinkButton";

const station = vi.hoisted(() => ({ origin: "" }));
vi.mock("../consoleShell/station", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../consoleShell/station")>()),
  stationPublicOrigin: () => station.origin,
}));

afterEach(() => vi.unstubAllGlobals());

async function openDialog(pageOrigin: string, stationOrigin: string) {
  vi.stubGlobal("location", { ...window.location, origin: pageOrigin });
  station.origin = stationOrigin;
  const link = `${stationOrigin}/a?sig=x`;
  render(
    <I18nProvider>
      <ShareLinkButton name="a.md" mint={async () => link} className="" />
    </I18nProvider>,
  );
  fireEvent.click(screen.getByTestId("share-link"));
  await waitFor(() => expect((screen.getByTestId("share-link-url") as HTMLInputElement).value).toBe(link));
  return {
    text: screen.getByTestId("share-link-dialog").textContent,
    qr: screen.queryByRole("button", { name: "QR Code" }),
  };
}

it("the page is on localhost, the station is not: a QR code", async () => {
  const { text, qr } = await openDialog("http://localhost:8080", "https://office.example.com");
  expect(qr).not.toBeNull();
  expect(text).toContain("任何取得此連結的人皆可檢視，無須登入。");
});

it("the page is public, the station is on localhost: no QR code, and it says why", async () => {
  const { text, qr } = await openDialog("https://pkyosx.github.io", "http://localhost:7755");
  expect(qr).toBeNull();
  expect(text).toContain("此連結僅能在這台電腦上開啟。");
});
