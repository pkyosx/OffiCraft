// @vitest-environment node
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, webcrypto } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
let root: string;
let keyFile: string;
let jwk: Record<string, string>;

function run(script: string, args: string[], input: string | Buffer = "", env: Record<string, string> = {}) {
  const { status, stdout, stderr } = spawnSync("node", [join(HERE, script), ...args], {
    input,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  return { status, stdout, stderr };
}

function builtConsole() {
  const dist = mkdtempSync(join(root, "dist-"));
  mkdirSync(join(dist, "assets/themes"), { recursive: true });
  mkdirSync(join(dist, "channel"));
  writeFileSync(join(dist, "index.html"), "page");
  writeFileSync(join(dist, "sw.js"), "worker");
  writeFileSync(join(dist, "assets/app.js"), "app");
  writeFileSync(join(dist, "assets/app.css"), "style");
  writeFileSync(join(dist, "assets/themes/winter.json"), "theme");
  writeFileSync(join(dist, "channel/occhannel.wasm.gz"), gzipSync("wasm"));
  return dist;
}

const signedFile = (dist: string) => join(dist, "console-bundle.signed");

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "console-signing-"));
  keyFile = join(root, "key.pem");
  const made = run("new-console-signing-key.mjs", [keyFile]);
  expect(made).toMatchObject({ status: 0, stderr: "" });
  jwk = JSON.parse(made.stdout);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("new-console-signing-key", () => {
  it("prints only the public key, as the frame imports it, and keeps the private one in a file for its owner", () => {
    expect(jwk).toEqual({
      kty: "EC",
      crv: "P-256",
      x: expect.stringMatching(/^[\w-]{43}$/),
      y: expect.stringMatching(/^[\w-]{43}$/),
    });
    expect(readFileSync(keyFile, "utf8")).toMatch(/^-----BEGIN PRIVATE KEY-----\n/);
    expect(statSync(keyFile).mode & 0o777).toBe(0o600);
  });

  it("does not overwrite a file", () => {
    const taken = join(root, "taken.pem");
    writeFileSync(taken, "another key");
    const again = run("new-console-signing-key.mjs", [taken]);
    expect(again).toMatchObject({ status: 1, stdout: "", stderr: expect.stringContaining("EEXIST") });
    expect(readFileSync(taken, "utf8")).toBe("another key");
  });

  it("asks for a file", () => {
    expect(run("new-console-signing-key.mjs", [])).toMatchObject({
      status: 1,
      stdout: "",
      stderr: expect.stringContaining("usage: new-console-signing-key.mjs <new private key file>"),
    });
  });
});

describe("sign-console-bundle", () => {
  it("lists every file by the bytes the station serves, and what is needed to start", () => {
    const dist = builtConsole();
    const signed = run("sign-console-bundle.mjs", [dist, "1766561000"], readFileSync(keyFile));
    expect(signed).toEqual({
      status: 0,
      stdout: "[sign-console-bundle] sequence 1766561000, 6 files, 5 needed to start\n",
      stderr: "",
    });
    const text = readFileSync(signedFile(dist), "utf8");
    expect(JSON.parse(text.slice(text.indexOf("\n") + 1))).toEqual({
      format: 1,
      sequence: 1766561000,
      worker: "/sw.js",
      start: ["/assets/app.css", "/assets/app.js", "/channel/occhannel.wasm", "/index.html", "/sw.js"],
      files: {
        "/assets/app.css": sha256("style"),
        "/assets/app.js": sha256("app"),
        "/assets/themes/winter.json": sha256("theme"),
        "/channel/occhannel.wasm": sha256("wasm"),
        "/index.html": sha256("page"),
        "/sw.js": sha256("worker"),
      },
    });
  });

  it("does not list its own earlier result", () => {
    const dist = builtConsole();
    run("sign-console-bundle.mjs", [dist, "1"], readFileSync(keyFile));
    expect(run("sign-console-bundle.mjs", [dist, "2"], readFileSync(keyFile)).stdout).toBe(
      "[sign-console-bundle] sequence 2, 6 files, 5 needed to start\n",
    );
  });

  it("refuses a console holding a link, and does not write through one", () => {
    const outside = join(root, "outside");
    writeFileSync(outside, "untouched");
    for (const path of ["assets/link.js", "console-bundle.signed"]) {
      const dist = builtConsole();
      symlinkSync(outside, join(dist, path));
      expect(run("sign-console-bundle.mjs", [dist, "1"], readFileSync(keyFile))).toMatchObject({
        status: 1,
        stdout: "",
        stderr: expect.stringContaining(`${path} is not a regular file`),
      });
      expect(readFileSync(outside, "utf8")).toBe("untouched");
    }
  });

  it("refuses two files the station would serve at one path", () => {
    const dist = builtConsole();
    writeFileSync(join(dist, "channel/occhannel.wasm"), "another");
    expect(run("sign-console-bundle.mjs", [dist, "1"], readFileSync(keyFile))).toMatchObject({
      status: 1,
      stdout: "",
      stderr: expect.stringContaining("two files are served at /channel/occhannel.wasm"),
    });
    expect(existsSync(signedFile(dist))).toBe(false);
  });

  it("signs what WebCrypto verifies, and nothing else", async () => {
    const dist = builtConsole();
    run("sign-console-bundle.mjs", [dist, "7"], readFileSync(keyFile));
    const signed = readFileSync(signedFile(dist));
    const end = signed.indexOf(10);
    const signature = Uint8Array.from(atob(signed.subarray(0, end).toString()), (c) => c.charCodeAt(0));
    const body = Uint8Array.from(signed.subarray(end + 1));
    const key = await webcrypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    const verify = () => webcrypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, signature, body);
    expect(await verify()).toBe(true);
    body[body.length - 1] ^= 1;
    expect(await verify()).toBe(false);
  });

  it.each([
    ["RSA", () => generateKeyPairSync("rsa", { modulusLength: 2048 })],
    ["Ed25519", () => generateKeyPairSync("ed25519")],
    ["P-384", () => generateKeyPairSync("ec", { namedCurve: "P-384" })],
  ])("refuses a key of another kind: %s", (_, make) => {
    const dist = builtConsole();
    const pem = make().privateKey.export({ type: "pkcs8", format: "pem" });
    expect(run("sign-console-bundle.mjs", [dist, "1"], pem)).toMatchObject({
      status: 1,
      stdout: "",
      stderr: expect.stringContaining("the signing key must be an ECDSA P-256 private key"),
    });
    expect(existsSync(signedFile(dist))).toBe(false);
  });

  it("does not repeat what it was given instead of a key", () => {
    const dist = builtConsole();
    const damaged = readFileSync(keyFile, "utf8").replace("BEGIN PRIVATE", "BEGIN");
    const refused = run("sign-console-bundle.mjs", [dist, "1"], damaged);
    expect(refused).toMatchObject({ status: 1, stdout: "" });
    expect(refused.stderr).not.toContain(damaged.split("\n")[1]);
    expect(existsSync(signedFile(dist))).toBe(false);
  });

  it.each(["", "0", "-1", "1.5", "yesterday"])("refuses %j as the sequence", (sequence) => {
    const dist = builtConsole();
    expect(run("sign-console-bundle.mjs", [dist, sequence], readFileSync(keyFile))).toMatchObject({
      status: 1,
      stdout: "",
      stderr: expect.stringContaining("the sequence is a positive whole number"),
    });
    expect(existsSync(signedFile(dist))).toBe(false);
  });
});

describe("verify-console-bundle", () => {
  let signed: Buffer;
  beforeAll(() => {
    const dist = builtConsole();
    run("sign-console-bundle.mjs", [dist, "42"], readFileSync(keyFile));
    signed = readFileSync(signedFile(dist));
  });
  const other = () => generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ format: "jwk" });
  const server = (...parts: (string | Buffer)[]) =>
    Buffer.concat([Buffer.from([0xcf, 0xfa, 0, 10]), ...parts.map((p) => Buffer.from(p)), Buffer.from([0, 0xff])]);
  const verify = (input: Buffer, keys: unknown[], sequence = "42") =>
    run("verify-console-bundle.mjs", [sequence], input, { OC_FRAME_KEYS_JS: `self.OC_FRAME_KEYS = ${JSON.stringify(keys)};` });

  it("accepts the console in a server when one of the frame's keys signed it", () => {
    expect(verify(server(signed), [other(), jwk])).toEqual({
      status: 0,
      stdout: "6 files, sequence 42, key 2 of 2\n",
      stderr: "",
    });
  });

  it.each([
    ["the frame lists no key", () => verify(server(signed), []), "frontend/frame/keys.js lists no public key, so no page could open this console\n"],
    ["another key signed it", () => verify(server(signed), [other()]), "none of the 1 public keys in frontend/frame/keys.js made this signature\n"],
    [
      "the list was changed after signing",
      () => verify(server(signed.toString("latin1").replace('"sequence":42', '"sequence":43')), [jwk], "43"),
      "none of the 1 public keys in frontend/frame/keys.js made this signature\n",
    ],
    ["it is of another commit", () => verify(server(signed), [jwk], "41"), "the signed sequence is 42, not 41\n"],
    ["the server has none", () => verify(server("page"), [jwk]), "the server holds 0 signed consoles instead of one\n"],
    ["the server has two", () => verify(server(signed, "\0", signed), [jwk]), "the server holds 2 signed consoles instead of one\n"],
  ])("refuses when %s", (_, refused, stderr) => {
    expect(refused()).toEqual({ status: 1, stdout: "", stderr });
  });

  describe("given a folder", () => {
    const signedConsole = (sequence = "42") => {
      const dist = builtConsole();
      run("sign-console-bundle.mjs", [dist, sequence], readFileSync(keyFile));
      return dist;
    };
    const verifyFolder = (dist: string, keys: unknown[] = [jwk]) =>
      run("verify-console-bundle.mjs", ["42", dist], "", { OC_FRAME_KEYS_JS: `self.OC_FRAME_KEYS = ${JSON.stringify(keys)};` });

    it("accepts it when its files are the signed ones", () => {
      expect(verifyFolder(signedConsole())).toEqual({ status: 0, stdout: "6 files, sequence 42, key 1 of 1\n", stderr: "" });
    });

    it("names every file that is changed, missing or not signed", () => {
      const dist = signedConsole();
      writeFileSync(join(dist, "assets/app.js"), "evil");
      writeFileSync(join(dist, "channel/occhannel.wasm.gz"), gzipSync("evil"));
      renameSync(join(dist, "assets/app.css"), join(dist, "assets/themes/app.css"));
      expect(verifyFolder(dist)).toEqual({
        status: 1,
        stdout: "",
        stderr:
          "these files are not the signed ones: /assets/app.css (missing), /assets/app.js (changed), " +
          "/assets/themes/app.css (not signed), /channel/occhannel.wasm (changed)\n",
      });
    });

    it.each([
      ["it is not signed", () => verifyFolder(builtConsole()), "the folder has no console-bundle.signed\n"],
      ["another key signed it", () => verifyFolder(signedConsole(), [other()]), "none of the 1 public keys in frontend/frame/keys.js made this signature\n"],
      ["it is of another commit", () => verifyFolder(signedConsole("41")), "the signed sequence is 41, not 42\n"],
    ])("refuses it when %s", (_, refused, stderr) => {
      expect(refused()).toEqual({ status: 1, stdout: "", stderr });
    });
  });
});
