import { expect, it, vi } from "vitest";
import { api } from "../api";
import { reportThisAddress } from "./publicAddressReport";

it("reports the public address the console is open on", async () => {
  vi.stubGlobal("location", new URL("https://station.example/#replies"));
  const put = vi.spyOn(api, "putExternalBaseUrl").mockResolvedValue();
  await reportThisAddress();
  expect(put.mock.calls).toEqual([["https://station.example"]]);
});
