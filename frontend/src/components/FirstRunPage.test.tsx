// First-run setup page (B3): the language choice, then the claim-token +
// password wall a fresh install boots into. Exercised against the mock adapter
// in its first-run shape (__setMockFirstRun) — the same check order the server
// applies.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, fireEvent, waitFor } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { zh } from "../i18n/locales/zh";
import { FirstRunPage } from "./FirstRunPage";
import { __resetMock, __setMockFirstRun } from "../api/mock";
import { api } from "../api";

const f = zh.firstRun;
let claimToken = "";

function renderPage(onSuccess = vi.fn(), onGotoLogin = vi.fn()) {
  const utils = render(
    <I18nProvider>
      <FirstRunPage onSuccess={onSuccess} onGotoLogin={onGotoLogin} />
    </I18nProvider>
  );
  return { ...utils, onSuccess, onGotoLogin };
}

function renderForm(onSuccess = vi.fn(), onGotoLogin = vi.fn()) {
  const utils = renderPage(onSuccess, onGotoLogin);
  fireEvent.click(utils.getByRole("button", { name: "繁體中文" }));
  return utils;
}

function fill(
  utils: ReturnType<typeof renderPage>,
  claim: string,
  pwd: string,
  confirm: string
) {
  fireEvent.change(utils.getByLabelText(f.claimPlaceholder), {
    target: { value: claim },
  });
  fireEvent.change(utils.getByLabelText(f.passwordPlaceholder), {
    target: { value: pwd },
  });
  fireEvent.change(utils.getByLabelText(f.confirmPlaceholder), {
    target: { value: confirm },
  });
}

beforeEach(() => {
  __resetMock();
  claimToken = __setMockFirstRun();
});

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

describe("FirstRunPage", () => {
  it("claims the server with the chosen language and logs in with a valid claim token + password", async () => {
    const utils = renderForm();
    fill(utils, claimToken, "brand-new-pass", "brand-new-pass");
    fireEvent.click(utils.getByText(f.submit));
    await waitFor(() => expect(utils.onSuccess).toHaveBeenCalled());
    await expect(api.getAuthStatus()).resolves.toMatchObject({
      passwordSet: true,
      displayLanguage: "zh",
    });
  });

  it("shows only the bilingual language choice first: the wordmark, the heading and the two languages, in that order", () => {
    const utils = renderPage();
    const card = utils.getByRole("group", { name: "選擇語言 · Choose your language" });
    const wordmark = utils.getByRole("img", { name: "OffiCraft" });
    const heading = utils.getByText("選擇語言 · Choose your language");
    const chinese = utils.getByRole("button", { name: "繁體中文" });
    const english = utils.getByRole("button", { name: "English" });
    expect(card.firstElementChild).toBe(wordmark);
    expect(wordmark.nextElementSibling).toBe(heading);
    expect(heading.nextElementSibling).toBe(chinese);
    expect(chinese.nextElementSibling).toBe(english);
    expect(english.nextElementSibling).toBeNull();
    expect(utils.queryByLabelText("啟用碼")).toBeNull();
    expect(utils.queryByLabelText("Claim code")).toBeNull();
  });

  it("picking English switches the form to English and activates the station in English", async () => {
    const utils = renderPage();
    fireEvent.click(utils.getByRole("button", { name: "English" }));
    const form = utils.getByRole("form", { name: "Get started" });
    expect(form.textContent).toBe(
      "First time here — pick the password you will sign in with.Get startedUse another language"
    );
    fireEvent.change(utils.getByLabelText("Claim code"), { target: { value: claimToken } });
    fireEvent.change(utils.getByLabelText("New password (at least 8 characters)"), {
      target: { value: "brand-new-pass" },
    });
    fireEvent.change(utils.getByLabelText("Repeat the new password"), {
      target: { value: "brand-new-pass" },
    });
    fireEvent.click(utils.getByRole("button", { name: "Get started" }));
    await waitFor(() => expect(utils.onSuccess).toHaveBeenCalled());
    await expect(api.getAuthStatus()).resolves.toMatchObject({
      passwordSet: true,
      displayLanguage: "en",
    });
  });

  it("the change-language link goes back to the choice, and the claim token from ?code= is still there after picking again", async () => {
    window.history.replaceState(null, "", `/?code=${claimToken}`);
    const utils = renderForm();
    fireEvent.click(utils.getByRole("button", { name: "改用其他語言" }));
    expect(utils.queryByLabelText("啟用碼")).toBeNull();
    fireEvent.click(utils.getByRole("button", { name: "English" }));
    expect((utils.getByLabelText("Claim code") as HTMLInputElement).value).toBe(claimToken);
    expect(document.activeElement).toBe(utils.getByLabelText("New password (at least 8 characters)"));
  });

  it("surfaces a wrong claim token as an inline error, no entry", async () => {
    const utils = renderForm();
    fill(utils, "not-the-token", "brand-new-pass", "brand-new-pass");
    fireEvent.click(utils.getByText(f.submit));
    await utils.findByText(f.errorClaim);
    expect(utils.onSuccess).not.toHaveBeenCalled();
    await expect(api.getAuthStatus()).resolves.toMatchObject({
      passwordSet: false,
    });
  });

  it("rejects a short password and a mismatched confirmation locally", async () => {
    const utils = renderForm();
    fill(utils, claimToken, "short", "short");
    fireEvent.click(utils.getByText(f.submit));
    await utils.findByText(f.errorTooShort);

    fill(utils, claimToken, "brand-new-pass", "different-pass");
    fireEvent.click(utils.getByText(f.submit));
    await utils.findByText(f.errorMismatch);
    expect(utils.onSuccess).not.toHaveBeenCalled();
  });

  it("prefills the claim token from ?code=, focuses the password field once a language is picked, and scrubs the URL", async () => {
    window.history.replaceState(null, "", `/?code=${claimToken}`);
    const utils = renderPage();
    await waitFor(() => expect(window.location.search).not.toContain("code="));
    fireEvent.click(utils.getByRole("button", { name: "繁體中文" }));
    expect(
      (utils.getByLabelText(f.claimPlaceholder) as HTMLInputElement).value
    ).toBe(claimToken);
    expect(document.activeElement).toBe(utils.getByLabelText(f.passwordPlaceholder));

    fireEvent.change(utils.getByLabelText(f.passwordPlaceholder), {
      target: { value: "brand-new-pass" },
    });
    fireEvent.change(utils.getByLabelText(f.confirmPlaceholder), {
      target: { value: "brand-new-pass" },
    });
    fireEvent.click(utils.getByText(f.submit));
    await waitFor(() => expect(utils.onSuccess).toHaveBeenCalled());
  });

  it("after picking a language, shows the wordmark, the intro and the three fields in that order, with the empty claim field focused when the URL carries no code", () => {
    const utils = renderForm();
    const form = utils.getByRole("form", { name: "開始使用" });
    const wordmark = utils.getByRole("img", { name: "OffiCraft" });
    const intro = utils.getByText("第一次使用，先設定登入這個主控台的密碼。");
    const claim = utils.getByLabelText("啟用碼");
    const pwd = utils.getByLabelText("新密碼（至少 8 個字）");
    expect(form.firstElementChild).toBe(wordmark);
    expect(wordmark.nextElementSibling).toBe(intro);
    expect(intro.nextElementSibling).toBe(claim);
    expect(claim.nextElementSibling).toBe(pwd);
    expect(pwd.nextElementSibling).toBe(utils.getByLabelText("再輸入一次新密碼"));
    expect(
      (utils.getByLabelText(f.claimPlaceholder) as HTMLInputElement).value
    ).toBe("");
    expect(document.activeElement).toBe(utils.getByLabelText(f.claimPlaceholder));
  });

  it("offers the login wall when a password is already set (409)", async () => {
    __resetMock(); // back to the installed shape: password set
    const utils = renderForm();
    fill(utils, claimToken, "brand-new-pass", "brand-new-pass");
    fireEvent.click(utils.getByText(f.submit));
    await utils.findByText(f.errorTaken);
    fireEvent.click(utils.getByText(f.gotoLogin));
    expect(utils.onGotoLogin).toHaveBeenCalled();
    expect(utils.onSuccess).not.toHaveBeenCalled();
  });
});
