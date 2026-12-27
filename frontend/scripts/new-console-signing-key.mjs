// Makes a key pair that signs releases. The private key goes to a new file
// only its owner can read: it becomes the secret OC_CONSOLE_SIGNING_KEY of the
// GitHub environment "release". The public key is printed, as an entry for
// frame/keys.js.
//
//   node scripts/new-console-signing-key.mjs <new private key file>
import { generateKeyPairSync } from "node:crypto";
import { writeFileSync } from "node:fs";

const [file, ...rest] = process.argv.slice(2);
if (!file || rest.length) throw new Error("usage: new-console-signing-key.mjs <new private key file>");

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
// wx: a key that is overwritten is gone, and with it every station that trusts it.
writeFileSync(file, privateKey.export({ type: "pkcs8", format: "pem" }), { flag: "wx", mode: 0o600 });
console.log(JSON.stringify(publicKey.export({ format: "jwk" })));
