import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, "gen-assistant-avatar.mjs");
const ASSET = join(HERE, "..", "src", "assets", "assistant-avatar.svg");

function check(asset?: string): number {
  try {
    execFileSync(process.execPath, [SCRIPT, "--check"], {
      env: { ...process.env, ...(asset ? { GEN_ASSISTANT_AVATAR_ASSET: asset } : {}) },
      stdio: "pipe",
    });
    return 0;
  } catch (e) {
    return (e as { status: number }).status;
  }
}

describe("gen-assistant-avatar --check", () => {
  it("passes on the committed asset, which carries the deep sea-blue background", () => {
    expect(check()).toBe(0);
    expect(readFileSync(ASSET, "utf8")).toMatch(/<rect [^>]*fill="#12557c"\/>/);
  });

  it("fails when the asset no longer matches the logo with its margin and background", () => {
    const dir = mkdtempSync(join(tmpdir(), "gen-assistant-avatar-"));
    try {
      const copy = join(dir, "assistant-avatar.svg");
      writeFileSync(copy, readFileSync(ASSET, "utf8").replace(/viewBox="[^"]*"/, 'viewBox="0 0 64 64"'));
      expect(check(copy)).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
