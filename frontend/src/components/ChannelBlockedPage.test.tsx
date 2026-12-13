import { describe, it, expect, vi } from "vitest";
import { render } from "@testing-library/react";

vi.mock("../channel/browserChannel", () => ({ forgetThisBrowser: vi.fn(async () => undefined) }));

import { I18nProvider } from "../i18n";
import { ChannelBlockedPage } from "./ChannelBlockedPage";

describe("ChannelBlockedPage", () => {
  it("a browser that has not joined gets the join form, not a console-failed message", () => {
    const utils = render(<I18nProvider><ChannelBlockedPage reason="enforce-not-joined" detail="" /></I18nProvider>);
    expect(utils.getByRole("heading").textContent).toBe("讓這個瀏覽器加入");
  });

  it("a joined browser whose channel is broken keeps the did-not-load headline", () => {
    const utils = render(<I18nProvider><ChannelBlockedPage reason="layer-failed" detail="" /></I18nProvider>);
    expect(utils.getByRole("heading").textContent).toBe("主控台沒有載入");
  });
});
