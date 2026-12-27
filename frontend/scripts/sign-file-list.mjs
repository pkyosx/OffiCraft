// Signs a list of files for the station (release) or ocwarden (members) to check;
// shared/signed_files.go describes the format.
//
//   OC_SIGN_FILES=<list> node sign-file-list.mjs members <signed file> < key.pem
//   OC_SIGN_FILES=<list> node sign-file-list.mjs release <signed file> <version> < key.pem
//
// The list is console-file-list.mjs's: "<sha256>=/<name>", separated by spaces.
// It runs where the private key is, so it may import nothing but node's own modules
// and files of this repo, and never read a file from where a build ran.
import { createPrivateKey, sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { parseFileList } from "./console-file-list.mjs";

const [what, signedFile, version, ...rest] = process.argv.slice(2);
const wantsVersion = what === "release";
if (!["members", "release"].includes(what) || !signedFile || rest.length || (version !== undefined) !== wantsVersion) {
  throw new Error("usage: OC_SIGN_FILES=<list> sign-file-list.mjs members <signed file> | release <signed file> <version>, with the key on standard input");
}
if (wantsVersion && !/^v[0-9][0-9A-Za-z.-]{0,40}$/.test(version)) throw new Error("the version is not of the form v<digits>…");

const files = Object.fromEntries(Object.entries(parseFileList(process.env.OC_SIGN_FILES ?? "")).map(([path, sha]) => [path.slice(1), sha]));
const key = createPrivateKey(readFileSync(0));
if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails.namedCurve !== "prime256v1") {
  throw new Error("the signing key must be an ECDSA P-256 private key; installed programs accept no other kind");
}

const body = Buffer.from(JSON.stringify({ kind: `officraft-${what}`, ...(wantsVersion && { version }), files }));
const signature = sign("sha256", body, { key, dsaEncoding: "ieee-p1363" });
writeFileSync(signedFile, Buffer.concat([Buffer.from(`${signature.toString("base64")}\n`), body]));
console.log(`[sign-file-list] ${what}: ${Object.keys(files).length} files${wantsVersion ? `, ${version}` : ""}`);
