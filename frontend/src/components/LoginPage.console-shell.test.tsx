// The login wall in a console opened from the official page: the passkey button
// arrives after the first render there.
import "../test/shellMarks";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { LoginPage } from "./LoginPage";

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "credentials");
});

it.each([
  { pointer: "a finger", coarse: true, focused: false },
  { pointer: "a mouse", coarse: false, focused: true },
])("with $pointer, the password is focused when the passkey button arrives: $focused", async ({ coarse, focused }) => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: coarse && query === "(pointer: coarse)", addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("PublicKeyCredential", Object.assign(function PublicKeyCredential() {}, {
    parseCreationOptionsFromJSON: vi.fn(),
    parseRequestOptionsFromJSON: vi.fn(),
    getClientCapabilities: () => Promise.resolve({ relatedOrigins: true }),
  }));
  Object.defineProperty(navigator, "credentials", { configurable: true, value: { create: vi.fn(), get: vi.fn() } });
  const utils = render(<I18nProvider><LoginPage onSuccess={vi.fn()} passkeyLoginAvailable /></I18nProvider>);
  await utils.findByText("用通行密鑰登入");
  expect(document.activeElement === utils.getByLabelText("密碼")).toBe(focused);
});
