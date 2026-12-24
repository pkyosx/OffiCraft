// Lists a built console (dist/) and signs the list, for the frame that opens it
// from a static host; frame/sw.js describes the format.
//
//   node scripts/sign-console-bundle.mjs <dist> <sequence> < <private key, PKCS#8 PEM, P-256>
//
// It runs where the private key is, so it may import nothing but node's own
// modules and files of this repo, and never run anything from <dist>.
import { createPrivateKey, sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { consoleFiles, SIGNED_FILE } from "./console-bundle-files.mjs";

const [dist, sequence] = process.argv.slice(2);
if (!/^[1-9]\d*$/.test(sequence ?? "")) {
  throw new Error("usage: sign-console-bundle.mjs <dist> <sequence> < key.pem (the sequence is a positive whole number)");
}

const key = createPrivateKey(readFileSync(0));
if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails.namedCurve !== "prime256v1") {
  throw new Error("the signing key must be an ECDSA P-256 private key; the frame accepts no other kind");
}

const files = consoleFiles(dist);
// Themes are fetched when they are used; without the rest nothing opens.
const start = Object.keys(files).filter((p) => /\.(html|js|css|wasm)$/.test(p)).sort();
const body = Buffer.from(JSON.stringify({ format: 1, sequence: Number(sequence), worker: "/sw.js", start, files }));
const signature = sign("sha256", body, { key, dsaEncoding: "ieee-p1363" });
writeFileSync(join(dist, SIGNED_FILE), Buffer.concat([Buffer.from(`${signature.toString("base64")}\n`), body]));
console.log(`[sign-console-bundle] sequence ${sequence}, ${Object.keys(files).length} files, ${start.length} needed to start`);
