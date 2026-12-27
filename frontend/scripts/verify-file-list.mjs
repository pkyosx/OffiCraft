// Checks a list that sign-file-list.mjs signed: signed by a key frame/keys.js lists,
// for this version, and naming exactly the expected files with these hashes.
//
//   OC_FRAME_KEYS_JS=<text of frame/keys.js> OC_WANT_FILES=<list> \
//     node verify-file-list.mjs release <version> < release.signed
//   … node verify-file-list.mjs members < ocserverd   (or members.signed itself)
//
// bin/release runs it before it uploads anything. It shares no code with what the
// stations and ocwarden verify with (shared/signed_files.go), so a mistake there
// does not pass here too.
import { createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { parseFileList } from "./console-file-list.mjs";

function fail(message) {
  console.error(message);
  process.exit(1);
}

const [what, version, ...rest] = process.argv.slice(2);
if (!["members", "release"].includes(what) || rest.length || (version !== undefined) !== (what === "release")) {
  fail("usage: OC_FRAME_KEYS_JS=<keys.js> OC_WANT_FILES=<list> verify-file-list.mjs members | release <version>, with what holds the signed list on standard input");
}

const frame = {};
runInNewContext(process.env.OC_FRAME_KEYS_JS ?? "", { self: frame });
const keys = frame.OC_FRAME_KEYS ?? [];
if (!keys.length) fail("frontend/frame/keys.js lists no public key, so nothing installed could check this list");
const wanted = parseFileList(process.env.OC_WANT_FILES ?? "");

// go:embed keeps a file's bytes as they are, so the members list can be read from a
// server of any platform without running it.
const held = readFileSync(0).toString("latin1");
const found = [...held.matchAll(new RegExp(`([A-Za-z0-9+/]{86}==)\\n(?=\\{"kind":"officraft-${what}",)`, "g"))];
if (found.length !== 1) fail(`found ${found.length} signed ${what} lists instead of one`);
const from = found[0].index + found[0][0].length;
const end = held.indexOf('"}}', from) + 3;
if (end < 3) fail(`the signed ${what} list is cut off`);
if (what === "release" && (found[0].index !== 0 || end !== held.length)) fail("the file holds more than the signed release list");

const body = Buffer.from(held.slice(from, end), "latin1");
const signature = Buffer.from(found[0][1], "base64");
const signer = keys.findIndex((jwk) =>
  verify("sha256", body, { key: createPublicKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" }, signature));
if (signer < 0) fail(`none of the ${keys.length} public keys in frontend/frame/keys.js made this signature`);

const list = JSON.parse(body.toString("utf8"));
if (list.version !== version) fail(`the signed list is for version ${list.version}, not ${version}`);
const signed = new Map(Object.entries(list.files).map(([name, sha]) => [`/${name}`, sha]));
const expected = new Map(Object.entries(wanted));
const wrong = [...new Set([...signed.keys(), ...expected.keys()])]
  .filter((name) => signed.get(name) !== expected.get(name))
  .sort()
  .map((name) => `${name.slice(1)} (${!expected.has(name) ? "missing" : signed.has(name) ? "changed" : "not signed"})`);
if (wrong.length) fail(`these files are not the signed ones: ${wrong.join(", ")}`);
console.log(`${signed.size} files${version ? `, ${version}` : ""}, key ${signer + 1} of ${keys.length}`);
