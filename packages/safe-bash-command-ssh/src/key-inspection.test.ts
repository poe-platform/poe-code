import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {createPublicKey, verify} from "node:crypto";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {readFuseFile, writeFuseFile, readFuseDirectory, setattrFusePath} from "@poe-code/safe-fs/runtime-core";
import type {CommandContext} from "safe-bash-contracts";
import {createSshKeygenCommand} from "./index.js";

const fixture: {files: Record<string, string>; cases: {args: string[]; exitCode: number; stdout: string; stderr: string}[]; certArgs: string[]; krlBase64: string} = JSON.parse(readFileSync(new URL("../tests/fixtures/key-inspection.json", import.meta.url), "utf8"));
async function setup(maxBufferedBytes?: number) {
  const fs = createMemoryFuseFileSystem();
  for (const [name, text] of Object.entries(fixture.files)) await writeFuseFile(fs, "/" + name, new TextEncoder().encode(text));
  await writeFuseFile(fs, "/revoked", Buffer.from(fixture.krlBase64, "base64"));
  const command = createSshKeygenCommand(maxBufferedBytes === undefined ? {} : {maxBufferedBytes});
  return {fs, async run(args: string[], signal = new AbortController().signal) {
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await command.execute({args, cwd: "/", env: {TZ: "UTC", USER: "user", HOSTNAME: "safe-bash"}, fs, signal,
      stdin: (async function* () {})(), stdout: {write: async (b: Uint8Array) => {stdout.push(b.slice());}}, stderr: {write: async (b: Uint8Array) => {stderr.push(b.slice());}},
    } as unknown as CommandContext);
    return {...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString()};
  }};
}

// Recorded OpenSSH 9.6/9.8 status contract; diagnostics may name VFS errors.
for (const args of [
  ["-y", "-f", "missing"], ["-l", "-f", "missing"],
  ["-y", "-f", "bad"], ["-l", "-f", "bad"],
  ["-e", "-m", "PKCS8", "-f", "ed.pub"], ["-e", "-m", "PEM", "-f", "ed.pub"],
]) test(`fatal key errors exit 255: ${args.join(" ")}`, async () => {
  const {fs, run} = await setup();
  await writeFuseFile(fs, "/bad", new TextEncoder().encode("not a key\n"));
  const before = await readFuseDirectory(fs, "/");
  const result = await run(args);
  assert.equal(result.exitCode, 255, result.stderr);
  assert.equal(result.stdout, "");
  assert.notEqual(result.stderr, "");
  assert.deepEqual(await readFuseDirectory(fs, "/"), before);
  for (const [name, content] of Object.entries(fixture.files)) {
    assert.equal(Buffer.from(await readFuseFile(fs, "/" + name)).toString(), content);
  }
});

test("key errors preserve usage statuses, read limits and cancellation", async () => {
  const {fs, run} = await setup();
  assert.deepEqual(await run(["-y", "-f", "ca"]), {exitCode: 0, stdout: fixture.files["ed.pub"], stderr: ""});
  for (const args of [["-y", "-?"], ["-l", "-E", "invalid"], ["-e", "-m", "invalid"]]) {
    assert.equal((await run(args)).exitCode, 1);
  }
  const bounded = await setup(16);
  for (const args of [["-y", "-f", "ca"], ["-l", "-f", "ed.pub"], ["-e", "-m", "PKCS8", "-f", "ed.pub"]]) {
    const result = await bounded.run(args);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("maximum buffered size"));
    const reason = new Error("cancel key read");
    await assert.rejects(run(args, AbortSignal.abort(reason)), error => error === reason);
  }
  for (const file of ["ca", "ed.pub"]) await setattrFusePath(fs, "/" + file, {mode: 0});
  for (const args of [["-y", "-f", "ca"], ["-l", "-f", "ed.pub"], ["-e", "-m", "PKCS8", "-f", "ed.pub"]]) {
    const result = await run(args);
    assert.equal(result.exitCode, 255);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("EACCES"), result.stderr);
  }
  for (const file of ["ca", "ed.pub"]) {
    await setattrFusePath(fs, "/" + file, {mode: 0o600});
    assert.equal(Buffer.from(await readFuseFile(fs, "/" + file)).toString(), fixture.files[file]);
  }
});

for (const vector of fixture.cases) test(`key inspection: ${vector.args.join(" ")}`, async () => {
  const {fs, run} = await setup();
  const before = await readFuseDirectory(fs, "/");
  const actual = await run(vector.args);
  if (vector.args[0] === "-e" && !vector.args.includes("-m")) {
    // RFC4716's Comment contains the recorder's username/hostname.
    assert.equal(actual.exitCode, 0, actual.stderr);
    assert.equal(actual.stderr, "");
    assert.equal(actual.stdout.split("\n").filter(line => !line.startsWith("Comment:")).join("\n"), vector.stdout.split("\n").filter(line => !line.startsWith("Comment:")).join("\n"));
  } else assert.deepEqual(actual, {exitCode: vector.exitCode, stdout: vector.stdout, stderr: vector.stderr});
  assert.deepEqual(await readFuseDirectory(fs, "/"), before);
});

test("private-key inspection retains the existing Ed25519 comment and fingerprint", async () => {
  const {run} = await setup();
  const expected = fixture.cases[0]!.stdout.split("\n")[0] + "\n";
  assert.deepEqual(await run(["-l", "-f", "ca"]), {exitCode: 0, stdout: expected, stderr: ""});
});

test("certificate creation produces a valid OpenSSH signature and inspectable fields", async () => {
  const {fs, run} = await setup();
  assert.deepEqual(await run(fixture.certArgs), {exitCode: 0, stdout: "", stderr: ""});
  const expected = fixture.cases.find(c => c.args[0] === "-L")!;
  assert.equal((await run(expected.args)).stdout, expected.stdout);
  const cert = Buffer.from(Buffer.from(await readFuseFile(fs, "/ed-cert.pub")).toString().split(" ")[1]!, "base64");
  const signatureOffset = cert.length - (4 + 4 + 11 + 4 + 64);
  const pub = Buffer.from(fixture.files["ed.pub"]!.split(" ")[1]!, "base64").subarray(-32);
  const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), pub]);
  assert.equal(verify(null, cert.subarray(0, signatureOffset), createPublicKey({key: spki, format: "der", type: "spki"}), cert.subarray(-64)), true);
});

test("KRL creation, update and certificate serial revocation preserve unaffected keys", async () => {
  const {fs, run} = await setup();
  assert.equal((await run(["-k", "-f", "new.krl", "ed.pub"])).exitCode, 0);
  const vector = fixture.cases.find(c => c.args[0] === "-Q")!;
  assert.deepEqual(await run(["-Q", "-f", "new.krl", "ed.pub", "rsa.pub"]), {exitCode: vector.exitCode, stdout: vector.stdout, stderr: ""});
  assert.equal((await run(["-k", "-u", "-f", "new.krl", "rsa.pub"])).exitCode, 0);
  assert.equal((await run(["-Q", "-f", "new.krl", "rsa.pub"])).exitCode, 1);
  await writeFuseFile(fs, "/spec", new TextEncoder().encode("serial: 42-45\nid: revoked-id\n"));
  assert.equal((await run(["-k", "-s", "ed.pub", "-f", "cert.krl", "spec"])).exitCode, 0);
  assert.equal((await run(["-Q", "-f", "cert.krl", "ed-cert.pub"])).exitCode, 1);
  assert.equal((await run(["-Q", "-f", "cert.krl", "ed.pub"])).exitCode, 0);
});

test("inspection rejects malformed keys and options without writes, respects budgets and cancellation", async () => {
  const {fs, run} = await setup();
  await writeFuseFile(fs, "/bad", new TextEncoder().encode("ssh-rsa AAAA invalid\n"));
  const before = await readFuseDirectory(fs, "/");
  for (const args of [["-l", "-f", "bad"], ["-l", "-E", "invalid", "-f", "ed.pub"], ["-i", "-m", "invalid", "-f", "rfc"], ["-L", "-f", "ed.pub"], ["-k", "-f", "new", "bad"], ["-s", "ca", "-I", "bad", "-O", "invalid", "ed.pub"]]) {
    const result = await run(args);
    assert.notEqual(result.exitCode, 0, args.join(" "));
    assert.equal(result.stdout, "");
  }
  assert.deepEqual(await readFuseDirectory(fs, "/"), before);
  const bounded = await setup(16);
  for (const args of [["-l", "-f", "keys"], ["-i", "-f", "rfc"], ["-L", "-f", "ed-cert.pub"], ["-Q", "-f", "revoked", "ed.pub"]]) {
    assert.match((await bounded.run(args)).stderr, /maximum buffered size/);
  }
  const controller = new AbortController(); controller.abort(new Error("cancel inspection"));
  await assert.rejects(run(["-l", "-f", "keys"], controller.signal), /cancel inspection/);
});
