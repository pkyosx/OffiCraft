// Finds the signed console inside a built server and checks it as the frame
// does: signed by a key the frame lists, and with the expected sequence.
//
//   OC_FRAME_KEYS_JS=<text of frame/keys.js> node scripts/verify-console-bundle.mjs <sequence> < ocserverd
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const { subtle } = webcrypto;

function fail(message) {
  console.error(message);
  process.exit(1);
}

const frame = {};
runInNewContext(process.env.OC_FRAME_KEYS_JS ?? "", { self: frame });
const keys = frame.OC_FRAME_KEYS ?? [];
if (!keys.length) fail("frontend/frame/keys.js lists no public key, so no page could open this console");

// go:embed keeps a file's bytes as they are, so the signed file can be read from
// a server of any platform without running it.
const server = readFileSync(0).toString("latin1");
const found = [...server.matchAll(/([A-Za-z0-9+/]{86}==)\n(?=\{"format":1,)/g)];
if (found.length !== 1) fail(`the server holds ${found.length} signed consoles instead of one`);
const from = found[0].index + found[0][0].length;
const end = server.indexOf('"}}', from);
if (end < 0) fail("the signed console in the server is cut off");
const body = Buffer.from(server.slice(from, end + 3), "latin1");
const signature = Buffer.from(found[0][1], "base64");

let signer = -1;
for (const [i, jwk] of keys.entries()) {
  const key = await subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  if (await subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, signature, body)) signer = i;
}
if (signer < 0) fail(`none of the ${keys.length} public keys in frontend/frame/keys.js made this signature`);

const { sequence, files } = JSON.parse(body.toString("utf8"));
const [wanted] = process.argv.slice(2);
if (String(sequence) !== wanted) fail(`the signed sequence is ${sequence}, not ${wanted}`);
console.log(`${Object.keys(files).length} files, sequence ${sequence}, key ${signer + 1} of ${keys.length}`);
