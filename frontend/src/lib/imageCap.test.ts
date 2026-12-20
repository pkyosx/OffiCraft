// Drives the cockpit's theme-bundle image gate through the cases in
// bin/tests/fixtures/image-cap-cases.tsv; the reasoning lives in its header.
//
// validImageValue (Go) is the authority that refuses a theme bundle with a 422;
// isValidImageValue (TS) is the cockpit's own gate, so a picked file is refused
// at the file picker instead of after a round trip. The caps it applies are
// generated from the Go constants, and the rows pin them: each row's size and
// verdict is a hand-written literal.
//
// The rows are driven through the real validateAvatars / validateNavIcons /
// validateBackgrounds entry points rather than the bare gate,
// so a cap that is raised but wired to the wrong call site still fails here.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  MAX_AVATAR_BYTES,
  MAX_NAV_ICON_BYTES,
  MAX_BACKGROUND_BYTES,
  validateNavIcons,
  validateBackgrounds,
} from "./themeBundleCore";
import { validateAvatars, validateAvatarStates } from "./themeAvatars";

const CASES_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "bin",
  "tests",
  "fixtures",
  "image-cap-cases.tsv"
);

interface CapRow {
  line: number;
  name: string;
  purpose: string;
  decoded: number;
  accepted: boolean;
}

/** Parse the case table (bin/tests/fixtures/image-cap-cases.tsv). An unreadable/short fixture THROWS — a guard that
 * goes green when it could not read its fixture is a lie. */
function loadCases(): CapRow[] {
  const raw = readFileSync(CASES_PATH, "utf8");
  const rows: CapRow[] = [];
  raw.split("\n").forEach((line, i) => {
    const n = i + 1;
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) return;
    const cols = line.split("\t");
    if (cols.length !== 4) {
      throw new Error(
        `${CASES_PATH}:${n}: want 4 tab-separated columns, got ${cols.length}: ${line}`
      );
    }
    if (cols[0] === "case") return; // the header row
    rows.push({
      line: n,
      name: cols[0],
      purpose: cols[1],
      decoded: Number(cols[2]),
      accepted: cols[3] === "true",
    });
  });
  if (rows.length < 8) {
    throw new Error(`${CASES_PATH} carries ${rows.length} rows — too few`);
  }
  return rows;
}

const rows = loadCases();

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** A `data:image/png;base64,...` URI whose DECODED length is exactly n bytes and
 * which begins with the PNG signature, so the magic-byte check (orthogonal to
 * size) keeps passing and a row can only go red for the reason it is testing. */
function pngURIOfSize(n: number): string {
  const bytes = new Uint8Array(n);
  bytes.set(PNG_SIGNATURE);
  // Chunked: spreading half a megabyte into String.fromCharCode blows the
  // argument limit.
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return `data:image/png;base64,${btoa(s)}`;
}

/** Run one value through the REAL bundle-field validator for that purpose.
 * Returns null when the field admits the value. */
function feedPurpose(purpose: string, value: string): string | null {
  switch (purpose) {
    case "avatar":
      return validateAvatars({ staff: value });
    case "avatarstate":
      return validateAvatarStates({ outsource: { busy: value } });
    case "navicon":
      return validateNavIcons({ office: value });
    case "background":
      return validateBackgrounds({ canvas: value });
    default:
      throw new Error(
        `unknown purpose "${purpose}" — the table and this switch have drifted`
      );
  }
}

describe("theme-bundle image caps · the cap case table", () => {
  it("keeps the two purposes apart, or these rows prove nothing", () => {
    // The whole point of T-72da is that the two purposes DIFFER. If a later
    // tidy-up collapses them back into one number, every row below still passes
    // for one of the two purposes — so the table's own premise must fail loudly.
    expect(new Set([MAX_NAV_ICON_BYTES, MAX_AVATAR_BYTES, MAX_BACKGROUND_BYTES]).size).toBe(3);
  });

  it.each(rows.map((r) => [r.name, r] as const))(
    "%s gets the verdict the case table names",
    (_name, r) => {
      const err = feedPurpose(r.purpose, pngURIOfSize(r.decoded));
      // A failure here means a cap moved (in server/ocserverd/avatar_bundle.go,
      // reaching here through the generated values) or the cockpit's gate is
      // wired to the wrong cap. Either way the owner sees a different set of
      // accepted images than before.
      expect(
        err === null,
        `${CASES_PATH}:${r.line} ${r.name}: ${r.purpose} field ${
          err === null ? "ACCEPTED" : "REFUSED"
        } a ${r.decoded}-byte image (err=${err})`
      ).toBe(r.accepted);
    }
  );

  it.each([
    ["MAX_NAV_ICON_BYTES", MAX_NAV_ICON_BYTES, "nav-icon"],
    ["MAX_AVATAR_BYTES", MAX_AVATAR_BYTES, "avatar"],
  ] as const)("carries rows proving the split past %s in BOTH directions", (_name, cap, what) => {
    // Without both, the table could not tell a split gate from a single one:
    // only-relaxed rows pass with every cap raised to the background cap, and
    // only-refused rows pass with nothing relaxed at all.
    const pastCap = rows.filter((r) => r.decoded > cap);
    expect(
      pastCap.some((r) => r.accepted),
      `no row proves a cap above the ${what} cap was actually RAISED`
    ).toBe(true);
    expect(
      pastCap.some((r) => !r.accepted),
      `no row proves a field still refuses an image past the ${what} cap`
    ).toBe(true);
  });
});
