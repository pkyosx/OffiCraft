// @vitest-environment node
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, webcrypto } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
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

const list = (dist: string) => run("list-console-files.mjs", [dist]);
const signList = (files: string, sequence: string, signed: string, key: string | Buffer = readFileSync(keyFile)) =>
  run("sign-console-bundle.mjs", [sequence, signed], key, { OC_CONSOLE_FILES: files });
const sign = (dist: string, sequence: string, key?: string | Buffer) =>
  signList(list(dist).stdout.trimEnd(), sequence, signedFile(dist), key);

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

describe("list-console-files", () => {
  it("prints one line with the path and the served bytes' sha256 of every file", () => {
    const listed = list(builtConsole());
    expect(listed).toMatchObject({ status: 0, stderr: "" });
    expect(listed.stdout.trimEnd().split(" ").sort()).toEqual(
      [
        `${sha256("app")}=/assets/app.js`,
        `${sha256("page")}=/index.html`,
        `${sha256("style")}=/assets/app.css`,
        `${sha256("theme")}=/assets/themes/winter.json`,
        `${sha256("wasm")}=/channel/occhannel.wasm`,
        `${sha256("worker")}=/sw.js`,
      ].sort(),
    );
    expect(listed.stdout.match(/\n/g)).toHaveLength(1);
  });

  it("refuses a console holding a link", () => {
    const outside = join(root, "outside");
    writeFileSync(outside, "untouched");
    for (const path of ["assets/link.js", "console-bundle.signed"]) {
      const dist = builtConsole();
      symlinkSync(outside, join(dist, path));
      expect(list(dist)).toMatchObject({ status: 1, stdout: "", stderr: expect.stringContaining(`${path} is not a regular file`) });
    }
  });

  it("refuses two files the station would serve at one path", () => {
    const dist = builtConsole();
    writeFileSync(join(dist, "channel/occhannel.wasm"), "another");
    expect(list(dist)).toMatchObject({
      status: 1,
      stdout: "",
      stderr: expect.stringContaining("two files are served at /channel/occhannel.wasm"),
    });
  });

  it("refuses a file name the signer would refuse", () => {
    const dist = builtConsole();
    writeFileSync(join(dist, "assets/two words.js"), "app");
    expect(list(dist)).toMatchObject({ status: 1, stdout: "", stderr: expect.stringContaining("of the list is not <sha256>=/<path>") });
  });

  it("asks for a folder", () => {
    expect(run("list-console-files.mjs", [])).toMatchObject({
      status: 1,
      stdout: "",
      stderr: expect.stringContaining("usage: list-console-files.mjs <dist>"),
    });
  });
});

describe("sign-console-bundle", () => {
  it("signs every file by the bytes the station serves, and what is needed to start", () => {
    const dist = builtConsole();
    const signed = sign(dist, "1766561000");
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
    sign(dist, "1");
    expect(sign(dist, "2").stdout).toBe(
      "[sign-console-bundle] sequence 2, 6 files, 5 needed to start\n",
    );
  });

  it("signs what WebCrypto verifies, and nothing else", async () => {
    const dist = builtConsole();
    sign(dist, "7");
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
    expect(sign(dist, "1", pem)).toMatchObject({
      status: 1,
      stdout: "",
      stderr: expect.stringContaining("the signing key must be an ECDSA P-256 private key"),
    });
    expect(existsSync(signedFile(dist))).toBe(false);
  });

  it("does not repeat what it was given instead of a key", () => {
    const dist = builtConsole();
    const damaged = readFileSync(keyFile, "utf8").replace("BEGIN PRIVATE", "BEGIN");
    const refused = sign(dist, "1", damaged);
    expect(refused).toMatchObject({ status: 1, stdout: "" });
    expect(refused.stderr).not.toContain(damaged.split("\n")[1]);
    expect(existsSync(signedFile(dist))).toBe(false);
  });

  it.each(["", "0", "-1", "1.5", "yesterday"])("refuses %j as the sequence", (sequence) => {
    const dist = builtConsole();
    expect(sign(dist, sequence)).toMatchObject({
      status: 1,
      stdout: "",
      stderr: expect.stringContaining("the sequence is a positive whole number"),
    });
    expect(existsSync(signedFile(dist))).toBe(false);
  });

  describe("given a list that somebody made up", () => {
    const sha = "a".repeat(64);
    const good = `${sha}=/index.html`;
    const entries = (count: number) => Array.from({ length: count }, (_, i) => `${sha}=/${i}`).join(" ");
    const refusedAs = {
      form: (n: number) => `entry ${n} of the list is not <sha256>=/<path> with plain letters, digits, ".", "_" and "-"`,
      repeat: (n: number) => `entry ${n} of the list repeats a path`,
      long: (n: number) => `the path of entry ${n} of the list is longer than 200 characters`,
    };

    it.each([
      ["nothing", "", refusedAs.form(1)],
      ["another entry on a new line", `${good}\n${sha}=/a.js`, refusedAs.form(1)],
      ["a newline at the end", `${good}\n`, refusedAs.form(1)],
      ["a carriage return", `${good}\r`, refusedAs.form(1)],
      ["two spaces between entries", `${good}  ${sha}=/a.js`, refusedAs.form(2)],
      ["a double quote", `${good} ${sha}=/a"b`, refusedAs.form(2)],
      ["a single quote", `${sha}=/a'b`, refusedAs.form(1)],
      ["a backslash", `${sha}=/a\\u002fb`, refusedAs.form(1)],
      ["shell characters", `${sha}=/$(id>x);\`id\`|&`, refusedAs.form(1)],
      ["a parent folder", `${sha}=/a/../../sw.js`, refusedAs.form(1)],
      ["the folder itself", `${sha}=/./sw.js`, refusedAs.form(1)],
      ["a hidden file", `${sha}=/.env`, refusedAs.form(1)],
      ["an empty name", `${sha}=//sw.js`, refusedAs.form(1)],
      ["a folder", `${sha}=/assets/`, refusedAs.form(1)],
      ["a path without a slash, here __proto__", `${sha}=__proto__`, refusedAs.form(1)],
      ["an address", `${sha}=https://example.com/a.js`, refusedAs.form(1)],
      ["a letter that is not ASCII", `${sha}=/\u0430pp.js`, refusedAs.form(1)],
      ["an escaped path", `${sha}=/%2e%2e/a.js`, refusedAs.form(1)],
      ["a hash in capitals", `${"A".repeat(64)}=/a.js`, refusedAs.form(1)],
      ["a short hash", `${"a".repeat(63)}=/a.js`, refusedAs.form(1)],
      ["no hash", "/a.js", refusedAs.form(1)],
      ["JSON", `{"/index.html":"${sha}"}`, refusedAs.form(1)],
      ["a second JSON document", `${good} {"format":1,"files":{}}`, refusedAs.form(2)],
      ["a GitHub command", `::stop-commands::x\n::error::own text`, refusedAs.form(1)],
      ["GitHub's older command form", `${good} ##[add-mask]a`, refusedAs.form(2)],
      ["the delimiter of a GitHub output", `${good}\nEOF\nsigned=x`, refusedAs.form(1)],
      ["a GitHub expression", "${{secrets.OC_CONSOLE_SIGNING_KEY}}", refusedAs.form(1)],
      ["one path twice, with another hash", `${good} ${"b".repeat(64)}=/index.html`, refusedAs.repeat(2)],
      ["a path of 201 characters", `${sha}=/${"a".repeat(200)}`, refusedAs.long(1)],
      ["301 entries", entries(301), "the list has 301 entries; at most 300 are allowed"],
    ])("refuses %s and repeats none of it", (_, files, message) => {
      const signed = join(mkdtempSync(join(root, "made-up-")), "signed");
      const refused = signList(files, "1", signed);
      expect(refused).toMatchObject({ status: 1, stdout: "", stderr: expect.stringContaining(`Error: ${message}\n`) });
      expect(refused.stderr).not.toMatch(/^::|##\[|\$\{\{secrets|own text/m);
      expect(existsSync(signed)).toBe(false);
    });

    it("signs up to 300 entries and paths of 200 characters, and takes names of object properties as names", () => {
      const signed = join(mkdtempSync(join(root, "made-up-")), "signed");
      const long = `/${"a".repeat(199)}`;
      const files = `${entries(297)} ${sha}=${long} ${sha}=/__proto__ ${sha}=/constructor`;
      expect(signList(files, "1", signed)).toMatchObject({ status: 0, stderr: "" });
      const listed = JSON.parse(readFileSync(signed, "utf8").split("\n")[1]).files;
      expect(Object.keys(listed)).toHaveLength(300);
      expect([listed[long], listed["/__proto__"], listed["/constructor"]]).toEqual([sha, sha, sha]);
    });
  });
});

describe("verify-console-bundle", () => {
  let signed: Buffer;
  beforeAll(() => {
    const dist = builtConsole();
    sign(dist, "42");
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
      sign(dist, sequence);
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

describe("sign-file-list", () => {
  const sha = (c: string) => c.repeat(64);
  const files = `${sha("a")}=/linux-amd64/ocwarden ${sha("b")}=/install.sh`;
  const signFiles = (args: string[], key: string | Buffer = readFileSync(keyFile), list = files) => {
    const signed = join(mkdtempSync(join(root, "files-")), "signed");
    const result = run("sign-file-list.mjs", [args[0], signed, ...args.slice(1)], key, { OC_SIGN_FILES: list });
    return { ...result, signed: existsSync(signed) ? readFileSync(signed, "utf8") : null };
  };
  const usage =
    "Error: usage: OC_SIGN_FILES=<list> sign-file-list.mjs members <signed file> | release <signed file> <version>, with the key on standard input\n";

  it.each([
    ["members", [], "[sign-file-list] members: 2 files\n", '{"kind":"officraft-members","files":'],
    ["release", ["v1.2.3"], "[sign-file-list] release: 2 files, v1.2.3\n", '{"kind":"officraft-release","version":"v1.2.3","files":'],
  ])("signs a %s list, without the leading slashes", async (what, more, stdout, start) => {
    const { signed, ...result } = signFiles([what, ...more]);
    expect(result).toEqual({ status: 0, stdout, stderr: "" });
    const [line, body, ...rest] = signed!.split("\n");
    expect(rest).toEqual([]);
    expect(body).toBe(`${start}{"linux-amd64/ocwarden":"${sha("a")}","install.sh":"${sha("b")}"}}`);
    const key = await webcrypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    const verify = (text: string) =>
      webcrypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, Buffer.from(line, "base64"), Buffer.from(text));
    expect(await verify(body)).toBe(true);
    expect(await verify(body.replace("install.sh", "install.sH"))).toBe(false);
  });

  it.each([
    ["a release without a version", ["release"], usage],
    ["members with a version", ["members", "v1.2.3"], usage],
    ["another kind of list", ["console"], usage],
    ["one argument too many", ["release", "v1.2.3", "v1.2.4"], usage],
    ["an empty version", ["release", ""], "Error: the version is not of the form v<digits>…\n"],
    ["a version without v", ["release", "1.2.3"], "Error: the version is not of the form v<digits>…\n"],
    ["a version with a second line", ["release", "v1.2.3\nrelease=x"], "Error: the version is not of the form v<digits>…\n"],
  ])("refuses %s", (_, args, stderr) => {
    expect(signFiles(args)).toEqual({ status: 1, stdout: "", stderr: expect.stringContaining(stderr), signed: null });
  });

  it.each([
    ["no list", "", 1],
    ["a list in another form", `install.sh ${sha("b")}`, 1],
    ["a list with a second line", `${files}\nmembers=x`, 2],
    ["a path out of the folder", `${sha("a")}=/../install.sh`, 1],
  ])("refuses %s", (_, list, entry) => {
    expect(signFiles(["members"], undefined, list)).toEqual({
      status: 1,
      stdout: "",
      stderr: expect.stringContaining(`Error: entry ${entry} of the list is not <sha256>=/<path> with plain letters, digits, ".", "_" and "-"\n`),
      signed: null,
    });
  });

  it.each([
    ["RSA", () => generateKeyPairSync("rsa", { modulusLength: 2048 })],
    ["Ed25519", () => generateKeyPairSync("ed25519")],
    ["P-384", () => generateKeyPairSync("ec", { namedCurve: "P-384" })],
  ])("refuses a key of another kind: %s", (_, make) => {
    const pem = make().privateKey.export({ type: "pkcs8", format: "pem" });
    expect(signFiles(["members"], pem)).toEqual({
      status: 1,
      stdout: "",
      stderr: expect.stringContaining("Error: the signing key must be an ECDSA P-256 private key; installed programs accept no other kind\n"),
      signed: null,
    });
  });
});

describe("verify-file-list", () => {
  const sha = (c: string) => c.repeat(64);
  const members = `${sha("a")}=/linux-amd64/ocwarden ${sha("b")}=/linux-amd64/ocagent`;
  const release = `${sha("c")}=/officraft.tar.gz ${sha("d")}=/install.sh`;
  let signedMembers: Buffer;
  let signedRelease: Buffer;
  const signFiles = (list: string, ...args: string[]) => {
    const signed = join(mkdtempSync(join(root, "files-")), "signed");
    const result = run("sign-file-list.mjs", [args[0], signed, ...args.slice(1)], readFileSync(keyFile), { OC_SIGN_FILES: list });
    expect(result).toMatchObject({ status: 0, stderr: "" });
    return readFileSync(signed);
  };
  beforeAll(() => {
    signedMembers = signFiles(members, "members");
    signedRelease = signFiles(release, "release", "v1.2.3");
  });
  const other = () => generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ format: "jwk" });
  const inServer = (...parts: Buffer[]) => Buffer.concat([Buffer.from([0xcf, 0xfa, 0, 10]), ...parts, Buffer.from([0, 0xff])]);
  const verify = (args: string[], input: Buffer, wanted: string, keys: unknown[] = [jwk]) =>
    run("verify-file-list.mjs", args, input, { OC_WANT_FILES: wanted, OC_FRAME_KEYS_JS: `self.OC_FRAME_KEYS = ${JSON.stringify(keys)};` });

  it("accepts the member list in a server when one of the frame's keys signed it", () => {
    expect(verify(["members"], inServer(signedMembers), members, [other(), jwk])).toEqual({
      status: 0,
      stdout: "2 files, key 2 of 2\n",
      stderr: "",
    });
  });

  it("accepts a release list for its version", () => {
    expect(verify(["release", "v1.2.3"], signedRelease, release)).toEqual({ status: 0, stdout: "2 files, v1.2.3, key 1 of 1\n", stderr: "" });
  });

  it("names every file that is changed, missing or not signed", () => {
    const wanted = `${sha("e")}=/linux-amd64/ocwarden ${sha("b")}=/linux-arm64/ocagent`;
    expect(verify(["members"], signedMembers, wanted)).toEqual({
      status: 1,
      stdout: "",
      stderr:
        "these files are not the signed ones: linux-amd64/ocagent (missing), linux-amd64/ocwarden (changed), linux-arm64/ocagent (not signed)\n",
    });
  });

  const changed = (signed: Buffer, from: string, to: string) => Buffer.from(signed.toString("latin1").replace(from, to), "latin1");
  it.each([
    ["the frame lists no key", () => verify(["members"], signedMembers, members, []), "frontend/frame/keys.js lists no public key, so nothing installed could check this list\n"],
    ["another key signed it", () => verify(["members"], signedMembers, members, [other()]), "none of the 1 public keys in frontend/frame/keys.js made this signature\n"],
    [
      "the list was changed after signing",
      () => verify(["members"], changed(signedMembers, "aaaa", "eeee"), members),
      "none of the 1 public keys in frontend/frame/keys.js made this signature\n",
    ],
    ["it is for another version", () => verify(["release", "v1.2.4"], signedRelease, release), "the signed list is for version v1.2.3, not v1.2.4\n"],
    ["the server has none", () => verify(["members"], inServer(), members), "found 0 signed members lists instead of one\n"],
    ["the server has two", () => verify(["members"], inServer(signedMembers, signedMembers), members), "found 2 signed members lists instead of one\n"],
    ["it is the other kind", () => verify(["members"], signedRelease, release), "found 0 signed members lists instead of one\n"],
    ["it is cut off", () => verify(["members"], signedMembers.subarray(0, -1), members), "the signed members list is cut off\n"],
    ["something follows a release list", () => verify(["release", "v1.2.3"], Buffer.concat([signedRelease, Buffer.from("\n")]), release), "the file holds more than the signed release list\n"],
    [
      "a release is asked for without a version",
      () => verify(["release"], signedRelease, release),
      "usage: OC_FRAME_KEYS_JS=<keys.js> OC_WANT_FILES=<list> verify-file-list.mjs members | release <version>, with what holds the signed list on standard input\n",
    ],
  ])("refuses when %s", (_, refused, stderr) => {
    expect(refused()).toEqual({ status: 1, stdout: "", stderr });
  });
});

describe("gen-release-keys", () => {
  const publicKey = (namedCurve = "P-256") => generateKeyPairSync("ec", { namedCurve }).publicKey.export({ format: "jwk" });
  // The script reads the keys.js beside its own folder.
  const generate = (keysJs: string) => {
    const dir = mkdtempSync(join(root, "keys-"));
    mkdirSync(join(dir, "scripts"));
    mkdirSync(join(dir, "frame"));
    copyFileSync(join(HERE, "gen-release-keys.mjs"), join(dir, "scripts/gen-release-keys.mjs"));
    writeFileSync(join(dir, "frame/keys.js"), keysJs);
    const out = join(dir, "keys.go");
    const { status, stdout, stderr } = spawnSync("node", [join(dir, "scripts/gen-release-keys.mjs"), out], { encoding: "utf8" });
    return { status, stdout, stderr, written: existsSync(out) ? readFileSync(out, "utf8") : null };
  };
  const listing = (...keys: unknown[]) => `self.OC_FRAME_KEYS = ${JSON.stringify(keys)};`;

  it("writes the keys as uncompressed points, in the frame's order", () => {
    const x = Buffer.alloc(32, 0x11).toString("base64url");
    const y = Buffer.alloc(32, 0x22).toString("base64url");
    const key = { kty: "EC", crv: "P-256", x, y };
    expect(generate(listing(key, { ...key, x: y, y: x }))).toEqual({
      status: 0,
      stdout: "",
      stderr: "",
      written: `// Code generated by frontend/scripts/gen-release-keys.mjs from frontend/frame/keys.js; DO NOT EDIT.

package shared

var releaseKeyPoints = []string{
\t"04${"11".repeat(32)}${"22".repeat(32)}",
\t"04${"22".repeat(32)}${"11".repeat(32)}",
}
`,
    });
  });

  const twoKeys = "Error: frame/keys.js must list two different keys, the main one and the spare\n";
  const wrongKind = "Error: frame/keys.js lists a key that is not ECDSA P-256\n";
  it.each([
    ["no key", () => "self.OTHER = [];", twoKeys],
    ["one key", () => listing(publicKey()), twoKeys],
    ["one key twice", () => ((key) => listing(key, key))(publicKey()), twoKeys],
    ["a P-384 key", () => listing(publicKey(), publicKey("P-384")), wrongKind],
    ["an RSA key", () => listing(publicKey(), generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ format: "jwk" })), wrongKind],
    ["a key cut short", () => listing(publicKey(), { ...publicKey(), x: "AAAA" }), wrongKind],
  ])("refuses %s and writes nothing", (_, keysJs, stderr) => {
    expect(generate(keysJs())).toEqual({ status: 1, stdout: "", stderr: expect.stringContaining(stderr), written: null });
  });
});
