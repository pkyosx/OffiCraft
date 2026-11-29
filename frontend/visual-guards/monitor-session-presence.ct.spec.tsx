// Presence dot on the Monitor §3 member cell: the same PresenceAvatar corner
// dot as the Office roster (MemberCard / OutsourcePanel), staff and outsource
// alike, and nothing on the second line. Real Chromium against the real CSS.
import { test, expect } from "@playwright/experimental-ct-react";
import { MonitorSessionPresenceStory } from "./stories/MonitorSessionPresenceStory";

type DotProbe = {
  rows: {
    name: string;
    dots: number;
    subDots: number;
    dot: { left: number; top: number; right: number; bottom: number; cx: number; cy: number } | null;
    avatar: { left: number; top: number; right: number; bottom: number; w: number };
    bodyLeft: number;
    color: string | null;
    ring: string | null;
    cellBg: string;
  }[];
  office: Record<string, string>;
  pageOverflow: number;
};

async function probeDots(page: any): Promise<DotProbe> {
  return page.evaluate(() => {
    const rect = (el: Element) => el.getBoundingClientRect();
    const sessions = document.querySelector('[data-surface="sessions"]')!;
    const rows = [...sessions.querySelectorAll("tbody tr")].map((tr) => {
      const cell = tr.querySelector(".mon-member")!;
      const avatar = rect(cell.querySelector(".avatar")!);
      const dotEl = cell.querySelector(".presence-avatar__dot .lifecycle-dot");
      const d = dotEl ? rect(dotEl) : null;
      const ringEl = cell.querySelector(".presence-avatar__dot");
      return {
        name: cell.querySelector(".mon-member__name")!.textContent ?? "",
        dots: cell.querySelectorAll(".lifecycle-dot").length,
        subDots: cell.querySelectorAll(".mon-member__sub .lifecycle-dot").length,
        dot: d
          ? { left: d.left, top: d.top, right: d.right, bottom: d.bottom, cx: d.left + d.width / 2, cy: d.top + d.height / 2 }
          : null,
        avatar: { left: avatar.left, top: avatar.top, right: avatar.right, bottom: avatar.bottom, w: avatar.width },
        bodyLeft: rect(cell.querySelector(".mon-member__body")!).left,
        color: dotEl ? getComputedStyle(dotEl).backgroundColor : null,
        ring: ringEl ? getComputedStyle(ringEl).backgroundColor : null,
        cellBg: (() => {
          for (let el: Element | null = tr; el; el = el.parentElement) {
            const bg = getComputedStyle(el).backgroundColor;
            if (bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") return bg;
          }
          return "";
        })(),
      };
    });
    const office: Record<string, string> = {};
    const roster = document.querySelector('[data-surface="office-roster"]')!;
    for (const el of roster.querySelectorAll(".presence-avatar")) {
      const row = el.closest("[data-office-member], .outsource-row") as HTMLElement;
      const key =
        row.getAttribute("data-office-member") ??
        row.querySelector(".outsource-row__codename")!.textContent!;
      office[key] = getComputedStyle(el.querySelector(".lifecycle-dot")!).backgroundColor;
    }
    const se = document.scrollingElement!;
    return { rows, office, pageOverflow: se.scrollWidth - se.clientWidth };
  });
}

for (const language of ["zh", "en"] as const) {
  for (const width of [390, 1440]) {
    test(`${width}px ${language}: every session row carries Office's avatar-corner presence dot`, async ({
      mount,
      page,
    }) => {
      await page.setViewportSize({ width, height: 1200 });
      await page.evaluate((l) => localStorage.setItem("oc.language", l), language);
      const cmp = await mount(<MonitorSessionPresenceStory />);
      await expect(cmp.locator('[data-surface="sessions"] tbody tr')).toHaveCount(5);

      const probe = await probeDots(page);
      const byName = Object.fromEntries(probe.rows.map((r) => [r.name, r]));
      const expected: [string, string][] = [
        ["Seth", "seth"],
        ["Mira", "mira"],
        ["外包 · O-581", "O-581"],
        ["外包 · O-582", "O-582"],
      ];
      expect(new Set(Object.values(probe.office)).size, "fixture must cover distinct states").toBe(3);

      for (const [name, officeKey] of expected) {
        const r = byName[name];
        expect(r, `row ${name} rendered`).toBeTruthy();
        expect(r.dots, `${name}: exactly one dot`).toBe(1);
        expect(r.subDots, `${name}: no dot on the second line`).toBe(0);
        const d = r.dot!;
        expect(d.cx, `${name}: dot in the avatar's right half`).toBeGreaterThan(r.avatar.left + r.avatar.w / 2);
        expect(d.cy, `${name}: dot in the avatar's bottom half`).toBeGreaterThan(r.avatar.top + r.avatar.w / 2);
        const overlaps =
          d.left < r.avatar.right && d.right > r.avatar.left && d.top < r.avatar.bottom && d.bottom > r.avatar.top;
        expect(overlaps, `${name}: dot overlaps the avatar`).toBe(true);
        expect(d.right, `${name}: dot clear of the name/role text`).toBeLessThanOrEqual(r.bodyLeft);
        expect(r.color, `${name}: same dot colour as Office for the same state`).toBe(probe.office[officeKey]);
        expect(r.ring, `${name}: ring matches the row's background`).toBe(r.cellBg);
      }
      expect(byName["Ghost"].dots, "a session with no roster member has no presence to show").toBe(0);
      expect(probe.pageOverflow, `[${width}px] page must not scroll sideways`).toBeLessThanOrEqual(1);
    });
  }
}
