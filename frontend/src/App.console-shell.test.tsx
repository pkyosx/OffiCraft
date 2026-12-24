// The console's own header where a static host serves the page.
import { beforeEach, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.hoisted(() => vi.stubGlobal("__OC_CONSOLE_SHELL__", true));
vi.mock("./hooks/useChatUnread", () => ({ useChatUnread: () => 0 }));
vi.mock("./hooks/useReplyCardCount", () => ({ useReplyCardCount: () => 0 }));
vi.mock("./hooks/useTaskCount", () => ({ useTaskCount: () => 0 }));
vi.mock("./components/OfficePage", () => ({ OfficePage: () => null }));
vi.mock("./components/PushNotifications", () => ({ PushNotifications: () => <i data-testid="bell" /> }));

import App from "./App";
import { __resetMock } from "./api/mock";
import { I18nProvider } from "./i18n";

beforeEach(() => __resetMock());

it("has no notifications bell: a push reaches only the worker of the station's own address", () => {
  const view = render(<I18nProvider><App /></I18nProvider>);
  expect(view.container.querySelector(".nav-tabs")).toBeTruthy();
  expect(screen.queryByTestId("bell")).toBeNull();
});
