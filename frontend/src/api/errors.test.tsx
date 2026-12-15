// A refusal the encrypted channel's worker answered itself (in English) is
// shown in the console's language, with the worker's words as the detail.

import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";

const WORKER_SAID = "encrypted channel failed; nothing was sent unencrypted: the station refused this browser's key";

async function shownByAFreshConsole(): Promise<string> {
  // Fresh modules: nothing has told the error module the console's language yet.
  vi.resetModules();
  const { ApiError } = await import("./errors");
  const { I18nProvider } = await import("../i18n");
  const err = new ApiError("http 502 for DELETE /api/chat/c-9", 502, "channel_key_refused", WORKER_SAID);
  // Read while the page draws, as every surface that shows it does.
  function Shown() {
    return <p data-testid="shown">{err.serverMessage}</p>;
  }
  const utils = render(
    <I18nProvider>
      <Shown />
    </I18nProvider>,
  );
  return utils.getByTestId("shown").textContent ?? "";
}

afterEach(() => localStorage.clear());

describe("a worker refusal made before the console's language is known", () => {
  it("reads in Chinese on the first draw, with no space after the full stop", async () => {
    localStorage.setItem("oc.language", "zh");
    expect(await shownByAFreshConsole()).toBe(
      `站台不再接受這個瀏覽器的加密通道金鑰，這個請求沒有送出。技術細節：${WORKER_SAID}`,
    );
  });

  it("reads in English on the first draw, a space after the sentence", async () => {
    localStorage.setItem("oc.language", "en");
    expect(await shownByAFreshConsole()).toBe(
      `The station no longer accepts this browser's encrypted-channel key; this request was not sent. Technical details: ${WORKER_SAID}`,
    );
  });
});
