import assert from "node:assert/strict";
import {constants, publicDecrypt, verify} from "node:crypto";
import {readFileSync} from "node:fs";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import type {CommandContext} from "safe-bash-contracts";
import {createOpensslCommand} from "./index.js";

// OpenSSL 3.0.13: pkeyutl [-rawin] -inkey key.pem -in input.
// Without -rawin, RSA signs the supplied bytes with PKCS#1 padding and no
// DigestInfo prefix; ECDSA signs the supplied digest directly.
const reference = JSON.parse(readFileSync(new URL("../tests/pkeyutl.json", import.meta.url), "utf8")) as {
  message: string; digest: string;
  keys: {algorithm: string; key: string; publicKey: string; rawSignature: string; digestSignature: string | null}[];
};
const message = Buffer.from(reference.message, "hex");
const digest = Buffer.from(reference.digest, "hex");

async function setup(fixture = reference.keys[0]!) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/key", Buffer.from(fixture.key));
  await writeFuseFile(fs, "/public", Buffer.from(fixture.publicKey));
  await writeFuseFile(fs, "/message", message);
  await writeFuseFile(fs, "/digest", digest);
  const run = async (args: string[], maxBufferedBytes = Infinity) => {
    let stdout = "", stderr = "";
    const result = await createOpensslCommand({maxBufferedBytes}).execute({
      args: ["pkeyutl", ...args], cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: {async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); }},
      stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }},
    } as unknown as CommandContext);
    return {exitCode: result.exitCode, stdout, stderr};
  };
  return {fs, run};
}

for (const fixture of reference.keys) {
  for (const raw of fixture.digestSignature ? [false, true] : [true]) {
    test(`pkeyutl ${fixture.algorithm} ${raw ? "raw message" : "digest"} interoperates with recorded OpenSSL signatures`, async () => {
      const {fs, run} = await setup(fixture);
      const mode = raw ? ["-rawin"] : [];
      const input = raw ? "/message" : "/digest";
      await writeFuseFile(fs, "/signature", Buffer.from(raw ? fixture.rawSignature : fixture.digestSignature!, "hex"));
      const verification = [...mode, "-verify", "-pubin", "-inkey", "/public", "-in", input, "-sigfile", "/signature"];
      assert.deepEqual(await run(verification), {exitCode: 0, stdout: "Signature Verified Successfully\n", stderr: ""});
      for (const operation of [[], ["-sign"]]) {
        assert.deepEqual(await run([...mode, ...operation, "-inkey", "/key", "-in", input, "-out", "/signed"]), {exitCode: 0, stdout: "", stderr: ""});
        const signature = Buffer.from(await readFuseFile(fs, "/signed"));
        if (!raw && fixture.algorithm === "RSA") {
          assert.deepEqual(signature, Buffer.from(fixture.digestSignature!, "hex"));
          assert.deepEqual(publicDecrypt({key: fixture.publicKey, padding: constants.RSA_PKCS1_PADDING}, signature), digest);
        } else {
          assert.equal(verify(fixture.algorithm === "ED25519" ? null : "sha256", message, fixture.publicKey, signature), true);
        }
      }
      await writeFuseFile(fs, input, new Uint8Array([1, 2, 3]));
      assert.deepEqual(await run(verification), {exitCode: 1, stdout: "", stderr: "Signature Verification Failure\n"});
    });
  }
}

test("pkeyutl rejects -digest without -rawin before touching output", async () => {
  const {fs, run} = await setup();
  await writeFuseFile(fs, "/output", message);
  const result = await run(["-sign", "-digest", "sha256", "-inkey", "/key", "-in", "/digest", "-out", "/output"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /-digest can only be used with -rawin/);
  assert.deepEqual(await readFuseFile(fs, "/output"), new Uint8Array(message));
});

test("pkeyutl explicit raw digest and input bounds preserve neighboring behavior", async () => {
  const {fs, run} = await setup();
  assert.deepEqual(await run(["-rawin", "-digest", "sha256", "-inkey", "/key", "-in", "/message", "-out", "/signature"]), {exitCode: 0, stdout: "", stderr: ""});
  assert.equal(Buffer.from(await readFuseFile(fs, "/signature")).toString("hex"), reference.keys[0]!.rawSignature);
  await writeFuseFile(fs, "/oversize", new Uint8Array(65));
  const result = await run(["-sign", "-inkey", "/key", "-in", "/oversize", "-out", "/signature"]);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /too long to be a hash/);
  assert.equal(Buffer.from(await readFuseFile(fs, "/signature")).toString("hex"), reference.keys[0]!.rawSignature);
  const bounded = await run(["-rawin", "-sign", "-inkey", "/key", "-out", "/signature"], 16);
  assert.equal(bounded.exitCode, 1);
  assert.match(bounded.stderr, /maximum buffered size/);
});

test("pkeyutl Ed25519 requires raw input", async () => {
  const {fs, run} = await setup(reference.keys.find(key => key.algorithm === "ED25519")!);
  await writeFuseFile(fs, "/signature", message);
  const result = await run(["-sign", "-inkey", "/key", "-in", "/digest", "-out", "/signature"]);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /Ed25519 requires -rawin/);
  assert.deepEqual(await readFuseFile(fs, "/signature"), new Uint8Array(message));
});

for (const fixture of ["rsa-large-exponent", "rsa-multiprime"]) {
  test(`pkeyutl rejects prehashed ${fixture} operations instead of silently hashing`, async () => {
    const {fs, run} = await setup();
    await writeFuseFile(fs, "/key", readFileSync(new URL(`../tests/${fixture}.pem`, import.meta.url)));
    await writeFuseFile(fs, "/signature", message);
    const result = await run(["-inkey", "/key", "-in", "/digest", "-out", "/signature"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /prehashed signing is unsupported for this RSA key/);
    assert.deepEqual(await readFuseFile(fs, "/signature"), new Uint8Array(message));
    assert.equal((await run(["-rawin", "-inkey", "/key", "-in", "/message", "-out", "/signature"])).exitCode, 0);
  });
}

test("pkeyutl rejects conflicting operations without replacing output", async () => {
  const {fs, run} = await setup();
  await writeFuseFile(fs, "/signature", message);
  const result = await run(["-sign", "-verify", "-inkey", "/key", "-out", "/signature"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /at most one of -sign\/-verify/);
  assert.deepEqual(await readFuseFile(fs, "/signature"), new Uint8Array(message));
});
