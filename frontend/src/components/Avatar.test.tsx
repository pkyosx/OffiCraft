// T-16a1 P5 — the Avatar picks a per-member-type image off the ACTIVE theme,
// and falls back to the built-in glyph when the theme carries none (office
// never degrades). jsdom is enough: this is DOM-shape logic (which node renders
// for a given kind), not geometry.
//
// T-83ef: the theme a member's avatar comes from is no longer handed to the
// provider by the test — it lives on the server and the provider FETCHES the
// active one. So each case saves its bundle through the mock API and then
// switches to it, exactly as the cockpit does. Two consequences are product
// behaviour, not test scaffolding: a signed-out cockpit never fetches a bundle
// at all (`setTheme` is token-gated), and the paint lands one round trip after
// the switch — hence the token in beforeEach and the waits below.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, act, waitFor, fireEvent } from "@testing-library/react";
import type { ReactNode } from "react";
import { I18nProvider, useI18n } from "../i18n";
import { mockApi, __resetMock, __setMockNoAppearance } from "../api/mock";
import type { ThemeBundle } from "../lib/themeBundle";
import { TOKEN_KEY } from "../api/auth";
import { Avatar } from "./Avatar";
import assistantLogo from "../assets/assistant-avatar.svg";

const stillFrames = vi.hoisted(() => new Map<string, string>());
vi.mock("../lib/stillCanvas", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/stillCanvas")>()),
  stillFrameUrl: async (url: string) => stillFrames.get(url) ?? null,
}));

// Two tiny-but-valid base64 rasters (magic bytes only — enough to pass the
// shared validator, which the ThemeSettings upload path enforces before these
// ever reach a bundle).
function b64(bytes: number[]): string {
  return btoa(String.fromCharCode(...bytes));
}
const MEMBER_IMG =
  "data:image/png;base64," + b64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
const OUTSOURCE_IMG =
  "data:image/webp;base64," +
  b64([0x52, 0x49, 0x46, 0x46, 0x10, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0]);
const OWNER_IMG =
  "data:image/png;base64," + b64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const ASSISTANT_IMG =
  "data:image/png;base64," + b64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 2]);

let ctx = null as unknown as ReturnType<typeof useI18n>;
function Capture() {
  ctx = useI18n();
  return null;
}

/** Mount under a provider whose reconcile is allowed to settle — the provider
 * talks to the server on mount now, so a bare `render` would flush that work
 * outside act(). */
async function mount(children: ReactNode) {
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(
      <I18nProvider>
        <Capture />
        {children}
      </I18nProvider>
    );
  });
  return result;
}

/** Switch to a SAVED theme and wait for its one-bundle fetch to land. The sync
 * act is deliberate: in the browser the switch comes from a click, so React has
 * committed the new active id before the fetch resolves. An async act would let
 * the fetch land first and the provider's "ignore a fetch that lost a race to a
 * later switch" guard would (correctly) drop it. */
async function activate(id: string) {
  act(() => {
    ctx.setTheme(id);
  });
  await waitFor(() => expect(ctx.activeThemeBundle?.id).toBe(id));
}

async function seed(bundle: ThemeBundle) {
  await mockApi.putTheme(bundle);
}

describe("Avatar", () => {
  beforeEach(() => {
    __resetMock();
    __setMockNoAppearance();
    localStorage.clear();
    // Signed in: a signed-out cockpit never fetches a bundle, so there would be
    // no theme avatars to assert on.
    localStorage.setItem(TOKEN_KEY, "live-owner-token");
    stillFrames.clear();
    stillFrames.set("blob:animated", "blob:first-frame");
  });
  afterEach(() => vi.unstubAllGlobals());

  it("renders the glyph for staff / outsource / owner and the octopus logo for the assistant under the office theme", async () => {
    const { getByTestId } = await mount(
      <>
        {(["staff", "outsource", "owner", "assistant"] as const).map((kind) => (
          <div key={kind} data-testid={kind}>
            <Avatar size={40} kind={kind} />
          </div>
        ))}
      </>
    );
    for (const kind of ["staff", "outsource", "owner"]) {
      expect(getByTestId(kind).querySelector("img.avatar__img")).toBeNull();
      expect(getByTestId(kind).querySelector("svg")).not.toBeNull();
    }
    expect(
      getByTestId("assistant").querySelector("img.avatar__img")?.getAttribute("src")
    ).toBe(assistantLogo);
  });

  it("selects the 正職 image for kind=staff and the outsource image for kind=outsource", async () => {
    await seed({
      id: "portraits",
      name: "Portraits",
      colors: { "--color-bg": "#101018" },
      avatars: { staff: MEMBER_IMG, outsource: OUTSOURCE_IMG },
    });
    const { getByTestId } = await mount(
      <>
        <div data-testid="member">
          <Avatar size={40} kind="staff" />
        </div>
        <div data-testid="outsource">
          <Avatar size={40} kind="outsource" />
        </div>
      </>
    );
    await activate("portraits");
    expect(
      getByTestId("member").querySelector("img.avatar__img")?.getAttribute("src")
    ).toBe(MEMBER_IMG);
    expect(
      getByTestId("outsource")
        .querySelector("img.avatar__img")
        ?.getAttribute("src")
    ).toBe(OUTSOURCE_IMG);
  });

  it("selects the owner image for kind=owner and the assistant image for kind=assistant", async () => {
    await seed({
      id: "roles",
      name: "Roles",
      colors: { "--color-bg": "#101018" },
      avatars: { owner: OWNER_IMG, assistant: ASSISTANT_IMG },
    });
    const { getByTestId } = await mount(
      <>
        <div data-testid="owner">
          <Avatar size={40} kind="owner" />
        </div>
        <div data-testid="assistant">
          <Avatar size={40} kind="assistant" />
        </div>
      </>
    );
    await activate("roles");
    expect(
      getByTestId("owner").querySelector("img.avatar__img")?.getAttribute("src")
    ).toBe(OWNER_IMG);
    expect(
      getByTestId("assistant")
        .querySelector("img.avatar__img")
        ?.getAttribute("src")
    ).toBe(ASSISTANT_IMG);
  });

  it("falls back to the glyph for outsource and owner and to the octopus logo for assistant when the theme carries none", async () => {
    await seed({
      id: "memberonly",
      name: "MemberOnly",
      colors: { "--color-bg": "#101018" },
      avatars: { staff: MEMBER_IMG },
    });
    const { getByTestId } = await mount(
      <>
        <div data-testid="outsource">
          <Avatar size={40} kind="outsource" />
        </div>
        <div data-testid="owner">
          <Avatar size={40} kind="owner" />
        </div>
        <div data-testid="assistant">
          <Avatar size={40} kind="assistant" />
        </div>
      </>
    );
    await activate("memberonly");
    for (const kind of ["outsource", "owner"]) {
      expect(getByTestId(kind).querySelector("img.avatar__img")).toBeNull();
      expect(getByTestId(kind).querySelector("svg")).not.toBeNull();
    }
    expect(
      getByTestId("assistant").querySelector("img.avatar__img")?.getAttribute("src")
    ).toBe(assistantLogo);
  });

  it("falls back per-kind: a theme with only a staff image keeps the glyph for outsource", async () => {
    await seed({
      id: "half",
      name: "Half",
      colors: { "--color-bg": "#101018" },
      avatars: { staff: MEMBER_IMG },
    });
    const { getByTestId } = await mount(
      <>
        <div data-testid="member">
          <Avatar size={40} kind="staff" />
        </div>
        <div data-testid="outsource">
          <Avatar size={40} kind="outsource" />
        </div>
      </>
    );
    await activate("half");
    expect(
      getByTestId("member").querySelector("img.avatar__img")?.getAttribute("src")
    ).toBe(MEMBER_IMG);
    // outsource kind has no image on this theme → built-in glyph, no <img>
    expect(getByTestId("outsource").querySelector("img.avatar__img")).toBeNull();
    expect(getByTestId("outsource").querySelector("svg")).not.toBeNull();
  });

  it("prefers the stable member image, then falls back to the role theme image on load failure", async () => {
    await seed({
      id: "fallback",
      name: "Fallback",
      colors: { "--color-bg": "#101018" },
      avatars: { staff: MEMBER_IMG },
    });
    const { container } = await mount(
      <Avatar size={40} kind="staff" src="blob:personal-avatar" />
    );
    await activate("fallback");
    const personal = container.querySelector("img.avatar__img");
    expect(personal?.getAttribute("src")).toBe("blob:personal-avatar");
    fireEvent.error(personal!);
    expect(
      container.querySelector("img.avatar__img")?.getAttribute("src")
    ).toBe(MEMBER_IMG);
  });

  it("prefers the assistant's uploaded image, then the octopus logo, then the glyph as each fails to load", async () => {
    const { container } = await mount(
      <Avatar size={40} kind="assistant" src="blob:personal-avatar" />
    );
    const personal = container.querySelector("img.avatar__img");
    expect(personal?.getAttribute("src")).toBe("blob:personal-avatar");
    fireEvent.error(personal!);
    const logo = container.querySelector("img.avatar__img");
    expect(logo?.getAttribute("src")).toBe(assistantLogo);
    fireEvent.error(logo!);
    expect(container.querySelector("img.avatar__img")).toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();
  });

  it("draws the image of the state it is given, and the default without one", async () => {
    const stateSrcs = { idle: "blob:idle", waiting: "blob:waiting", busy: "blob:busy" };
    const { getByTestId } = await mount(
      <>
        {(["busy", "waiting", "idle", null] as const).map((state) => (
          <div key={String(state)} data-testid={String(state)}>
            <Avatar size={40} kind="staff" src="blob:default" stateSrcs={stateSrcs} state={state} />
          </div>
        ))}
      </>
    );
    const shown = ["busy", "waiting", "idle", "null"].map((id) =>
      getByTestId(id).querySelector("img.avatar__img")?.getAttribute("src")
    );
    expect(shown).toEqual(["blob:busy", "blob:waiting", "blob:idle", "blob:default"]);
  });

  it("falls from the member's state image to the member's default, then the theme's state image, then the theme's role image", async () => {
    await seed({
      id: "states",
      name: "States",
      colors: { "--color-bg": "#101018" },
      avatars: { staff: MEMBER_IMG },
      avatarStates: { staff: { busy: ASSISTANT_IMG } },
    });
    const { container } = await mount(
      <Avatar
        size={40}
        kind="staff"
        src="blob:default"
        stateSrcs={{ busy: "blob:busy" }}
        state="busy"
      />
    );
    await activate("states");
    const seen: (string | null | undefined)[] = [];
    for (let i = 0; i < 4; i++) {
      const img = container.querySelector("img.avatar__img");
      seen.push(img?.getAttribute("src"));
      if (img) fireEvent.error(img);
    }
    expect(seen).toEqual(["blob:busy", "blob:default", ASSISTANT_IMG, MEMBER_IMG]);
    expect(container.querySelector("img.avatar__img")).toBeNull();
  });

  it("shows the theme's state image over its role image when the member has no image, and the role image for a state the theme lacks", async () => {
    await seed({
      id: "themestates",
      name: "ThemeStates",
      colors: { "--color-bg": "#101018" },
      avatars: { outsource: OUTSOURCE_IMG },
      avatarStates: { outsource: { waiting: ASSISTANT_IMG } },
    });
    const { getByTestId } = await mount(
      <>
        <div data-testid="waiting">
          <Avatar size={40} kind="outsource" state="waiting" />
        </div>
        <div data-testid="idle">
          <Avatar size={40} kind="outsource" state="idle" />
        </div>
      </>
    );
    await activate("themestates");
    expect(getByTestId("waiting").querySelector("img.avatar__img")?.getAttribute("src")).toBe(
      ASSISTANT_IMG
    );
    expect(getByTestId("idle").querySelector("img.avatar__img")?.getAttribute("src")).toBe(
      OUTSOURCE_IMG
    );
  });

  function stubTouch(touch: boolean) {
    vi.stubGlobal("matchMedia", (q: string) => ({
      matches: q === "(hover: none)" && touch,
      addEventListener() {},
      removeEventListener() {},
    }));
  }

  const shownSrc = (c: HTMLElement) => c.querySelector("img.avatar__img")?.getAttribute("src");

  it("shows the first frame of an animated image when set to still, and the image itself when set to play", async () => {
    stubTouch(false);
    const { container } = await mount(<Avatar size={40} kind="staff" src="blob:animated" />);
    expect(shownSrc(container)).toBe("blob:animated");
    act(() => ctx.setBgMotion("still"));
    await waitFor(() => expect(shownSrc(container)).toBe("blob:first-frame"));
    act(() => ctx.setBgMotion("play"));
    expect(shownSrc(container)).toBe("blob:animated");
  });

  it("on auto, shows the first frame on a touch device and the image on a computer", async () => {
    stubTouch(true);
    const touch = await mount(<Avatar size={40} kind="staff" src="blob:animated" />);
    await waitFor(() => expect(shownSrc(touch.container)).toBe("blob:first-frame"));
    touch.unmount();

    stubTouch(false);
    const computer = await mount(<Avatar size={40} kind="staff" src="blob:animated" />);
    await act(async () => {});
    expect(shownSrc(computer.container)).toBe("blob:animated");
  });

  it("keeps an image with no first frame to show (not animated, or the conversion failed) as it is when still", async () => {
    stubTouch(false);
    const { container } = await mount(<Avatar size={40} kind="staff" src="blob:still-image" />);
    act(() => ctx.setBgMotion("still"));
    await act(async () => {});
    expect(shownSrc(container)).toBe("blob:still-image");
  });
});
