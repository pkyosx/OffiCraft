import { expect, it, vi } from "vitest";
import { api } from "../api";
import { reportThisAddress } from "./publicAddressReport";

vi.mock("../consoleShell/mode", () => ({
  SHELL_PATH: "/OffiCraft/",
  SHELL_STATION: "https://station.example",
  CONSOLE_SHELL: true,
}));

it("a console opened from a static host reports the station's address, not the page's", async () => {
  vi.stubGlobal("location", new URL("https://someone.github.io/OffiCraft/"));
  const put = vi.spyOn(api, "putExternalBaseUrl").mockResolvedValue();
  await reportThisAddress();
  expect(put.mock.calls).toEqual([["https://station.example"]]);
});
