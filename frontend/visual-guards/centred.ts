import { expect } from "@playwright/experimental-ct-react";
import type { Locator } from "@playwright/test";

/** `inner`'s centre lies within 1px of `outer`'s centre on both axes. */
export async function expectCentredIn(outer: Locator, inner: string, what: string) {
  const box = (await outer.boundingBox())!;
  const part = (await outer.locator(inner).boundingBox())!;
  const dx = part.x + part.width / 2 - (box.x + box.width / 2);
  const dy = part.y + part.height / 2 - (box.y + box.height / 2);
  expect(Math.abs(dx), `${what} sits off its button's centre sideways`).toBeLessThanOrEqual(1);
  expect(Math.abs(dy), `${what} sits off its button's centre vertically`).toBeLessThanOrEqual(1);
}
