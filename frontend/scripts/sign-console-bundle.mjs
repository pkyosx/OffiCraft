// Signs the list of a console's files, for the frame that opens the console
// from a static host; frame/sw.js describes the format.
//
//   OC_CONSOLE_FILES=<output of list-console-files.mjs> \
//     node scripts/sign-console-bundle.mjs <sequence> <signed file> < <private key, PKCS#8 PEM, P-256>
//
// It runs where the private key is, so it may import nothing but node's own
// modules and files of this repo, and never read a file from where npm ran.
import { createPrivateKey, sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { parseFileList } from "./console-file-list.mjs";

const [sequence, signedFile, ...rest] = process.argv.slice(2);
if (!/^[1-9]\d*$/.test(sequence ?? "") || !signedFile || rest.length) {
  throw new Error("usage: OC_CONSOLE_FILES=<list> sign-console-bundle.mjs <sequence> <signed file> < key.pem (the sequence is a positive whole number)");
}

const files = parseFileList(process.env.OC_CONSOLE_FILES ?? "");
const key = createPrivateKey(readFileSync(0));
if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails.namedCurve !== "prime256v1") {
  throw new Error("the signing key must be an ECDSA P-256 private key; the frame accepts no other kind");
}

// Themes are fetched when they are used; without the rest nothing opens.
const start = Object.keys(files).filter((p) => /\.(html|js|css|wasm)$/.test(p)).sort();
const body = Buffer.from(JSON.stringify({ format: 1, sequence: Number(sequence), worker: "/sw.js", start, files }));
const signature = sign("sha256", body, { key, dsaEncoding: "ieee-p1363" });
writeFileSync(signedFile, Buffer.concat([Buffer.from(`${signature.toString("base64")}\n`), body]));
console.log(`[sign-console-bundle] sequence ${sequence}, ${Object.keys(files).length} files, ${start.length} needed to start`);
