// The files of a built console and what the station serves of each. The signer
// and the check before a release both read a dist through this.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

export const SIGNED_FILE = "console-bundle.signed";

/** The path each file is served at, with the sha256 of the bytes served there. */
export function consoleFiles(dist) {
  const files = {};
  for (const entry of readdirSync(dist, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name).slice(join(dist, "/").length);
    if (entry.isDirectory()) continue;
    // A link would be read, or written through, wherever it points.
    if (!entry.isFile()) throw new Error(`${path} is not a regular file`);
    if (path === SIGNED_FILE) continue;
    const bytes = readFileSync(join(dist, path));
    // The station unpacks the wasm it ships compressed.
    const packed = path.endsWith(".wasm.gz");
    const served = `/${packed ? path.slice(0, -3) : path}`;
    if (served in files) throw new Error(`two files are served at ${served}`);
    files[served] = createHash("sha256").update(packed ? gunzipSync(bytes) : bytes).digest("hex");
  }
  return files;
}
