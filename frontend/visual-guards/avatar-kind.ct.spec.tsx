// GUARD (T-3738) — the avatar-KIND mapping at each render site.
//
// Bug (owner acceptance of the custom-theme avatars feature): under a theme
// carrying BOTH per-member-type images, an 外包 worker showed the 正職 image in
// the chat header, and the office rail's 外包 row showed the built-in briefcase
// glyph instead of the 外包 image. Root cause was ② render mapping, not data:
// each site handed Avatar the wrong `kind` (or bypassed Avatar entirely).
//
// jsdom cannot see which IMAGE a real browser paints for a resolved theme avatar
// (activeAvatars is context data; the <img src> is a real-DOM fact). These guards
// mount the REAL components under a themed context and assert the ACTUAL src, so
// a wrong-kind mutant paints the wrong image and reddens the matching test.
//
// MUTANTS (each verified red on exactly its own test; see task report):
//   * OutsourcePanel `kind="outsource"` → `kind="staff"`   reddens ONLY
//     "rail: outsource row paints the outsource image".
//   * OutsourcePanel `<Avatar…/>` → `<BriefcaseIcon/>` (the original bug)
//     removes the img entirely → same test reddens (no src to match).
//   * WorkerDetailPanel `<Avatar kind="outsource"/>` → `kind="staff"` reddens
//     ONLY "worker detail: identity paints the outsource image"; restoring the
//     hard `<BriefcaseIcon/>` removes the img entirely → same test reddens.
//   * ChatArea header `member.id.startsWith("ow-") ? "outsource" : "staff"`
//     → hard `"staff"` reddens ONLY "chat header: outsource peer …".
//   * The 正職 tests stay green under those mutants and redden only if a
//     staff site is flipped to outsource — so no assertion masks another.
import { test, expect } from "@playwright/experimental-ct-react";
import type { Locator } from "@playwright/test";
import {
  AvatarRailStory,
  WorkerDetailStory,
  ChatHeaderOutsourceStory,
  ChatHeaderMemberStory,
  ChatHeaderAssistantStory,
  AssistantDefaultStory,
} from "./stories/AvatarKindStory";
import { MEMBER_IMG, OUTSOURCE_IMG, ASSISTANT_IMG } from "./stories/avatarKindImages";

for (const width of [1280, 390]) {
  test(`width ${width} · rail: outsource row paints the outsource image`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const cmp = await mount(<AvatarRailStory />);
    await expect(
      cmp.locator('[data-testid="outsource-detail-ow-1"] .avatar__img'),
    ).toHaveAttribute("src", OUTSOURCE_IMG);
  });

  test(`width ${width} · rail: 正職 member card paints the member image`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const cmp = await mount(<AvatarRailStory />);
    await expect(
      cmp.locator(".member-card__avatar .avatar__img"),
    ).toHaveAttribute("src", MEMBER_IMG);
  });

  test(`width ${width} · worker detail: identity paints the outsource image`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const cmp = await mount(<WorkerDetailStory />);
    await expect(
      cmp.locator(".mp-identity .avatar__img"),
    ).toHaveAttribute("src", OUTSOURCE_IMG);
  });

  test(`width ${width} · chat header: outsource peer paints the outsource image`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const cmp = await mount(<ChatHeaderOutsourceStory />);
    await expect(cmp.locator(".chat__header .avatar__img")).toHaveAttribute(
      "src",
      OUTSOURCE_IMG,
    );
  });

  test(`width ${width} · chat header: 正職 peer paints the member image`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const cmp = await mount(<ChatHeaderMemberStory />);
    await expect(cmp.locator(".chat__header .avatar__img")).toHaveAttribute(
      "src",
      MEMBER_IMG,
    );
  });

  test(`width ${width} · chat header: assistant peer paints the assistant image`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const cmp = await mount(<ChatHeaderAssistantStory />);
    await expect(cmp.locator(".chat__header .avatar__img")).toHaveAttribute(
      "src",
      ASSISTANT_IMG,
    );
  });

  test(`width ${width} · no theme: the assistant paints the octopus logo whole inside its frame at every size`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const cmp = await mount(<AssistantDefaultStory />);
    const sites: [Locator, number][] = [
      [cmp.getByTestId("assistant-chip").locator(".avatar"), 18],
      [cmp.getByTestId("assistant-person-block").locator(".avatar"), 34],
      [cmp.locator(".chat__header .avatar"), 38],
      [cmp.locator(".member-card__avatar .avatar").first(), 40],
    ];
    for (const [frame, size] of sites) {
      const img = frame.locator(".avatar__img");
      await expect(img).toHaveAttribute("src", /^data:image\/svg\+xml,/);
      await expect
        .poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0))
        .toBe(true);
      const outer = (await frame.boundingBox())!;
      const inner = (await img.boundingBox())!;
      expect(outer.width).toBeCloseTo(size, 0);
      expect(outer.height).toBeCloseTo(size, 0);
      expect(inner).toEqual(outer);
      expect(
        await img.evaluate((el: HTMLImageElement) => {
          const { objectFit, padding } = getComputedStyle(el);
          return { objectFit, padding };
        }),
      ).toEqual({ objectFit: "cover", padding: "0px" });
    }
    await expect(
      cmp.locator(".member-card__avatar .avatar").nth(1).locator(".avatar__img"),
    ).toHaveCount(0);
  });
}
