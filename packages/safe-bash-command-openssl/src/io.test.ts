import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { generateKeyPairSync } from "node:crypto";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { CommandContext, InvocationCleanup } from "safe-bash-contracts";
import { createOpensslCommand } from "./index.js";
import { Io, pem, der } from "./io.js";
import { RustSigningKey } from "./signatures.js";

test("PEM decoding rejects mismatched or incomplete boundaries", () => {
  for (const input of [
    "-----BEGIN PRIVATE KEY-----\nAQID\n-----END CERTIFICATE-----",
    "-----BEGIN PRIVATE KEY\nAQID\n-----END PRIVATE KEY-----",
    "-----BEGIN PRIVATE KEY-----\nAQID\n-----END PRIVATE KEY",
  ]) assert.throws(() => der(new TextEncoder().encode(input), "PEM"), /invalid PEM/);
});

test("PEM decoding preserves whitespace and arbitrary body wrapping", () => {
  for (const input of [
    "-----BEGIN PRIVATE KEY-----\nAQIDBAU=\n-----END PRIVATE KEY-----\n",
    " \n-----BEGIN PRIVATE KEY-----\r\nAQ\r\nIDB\r\nAU=\r\n-----END PRIVATE KEY-----\r\n\t",
    "-----BEGIN PRIVATE KEY-----\nA Q\tI D B A U=\n-----END PRIVATE KEY-----",
  ]) assert.deepEqual(der(new TextEncoder().encode(input), "PEM"), new Uint8Array([1, 2, 3, 4, 5]));
});

test("input owns producer fragments before advancing a reused buffer", async () => {
  const buffer = new Uint8Array([1, 2]);
  const context = {
    fs: createMemoryFuseFileSystem(), cwd: "/", signal: new AbortController().signal,
    stdin: (async function* () { yield buffer; buffer.set([3, 4]); yield buffer; buffer.fill(0); })(),
  } as unknown as CommandContext;
  assert.deepEqual(await new Io(context, 4).read(), new Uint8Array([1, 2, 3, 4]));
});

test("resource and option errors fail before writing output files", async () => {
  for (const args of [
    ["rand", "-out", "/result", "1000000000"],
    ["rand", "-out", "/result", "12garbage"],
    ["enc", "-aes-256-cbc", "-k", "pw", "-pbkdf2", "-iter", "1000000000", "-out", "/result"],
    ["genrsa", "-out", "/result", "1000000"],
    ["dgst", "-unknown", "-out", "/result"],
    ["pkey", "-in", "/bad", "-check", "-noout"],
    ["x509", "-in", "/bad", "-noout", "-subject"],
  ]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/bad", new TextEncoder().encode("garbage"));
    const output: Uint8Array[] = [];
    const context = { args, cwd: "/", env: {}, fs: fs, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write(bytes: Uint8Array) { output.push(bytes); } }, stderr: { async write() {} },
    } as unknown as CommandContext;
    assert.equal((await createOpensslCommand().execute(context)).exitCode, 1, args.join(" "));
    assert.equal(output.length, 0);
    await assert.rejects(readFuseFile(fs, "/result"), { code: "ENOENT" });
  }
});

test("cancellation stops source collection and prevents output", async () => {
  const controller = new AbortController();
  const reason = new Error("cancelled by caller");
  const context = {
    args: ["sha256"], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: controller.signal,
    stdin: (async function* () { yield new Uint8Array([1]); controller.abort(reason); yield new Uint8Array([2]); })(),
    stdout: { async write() { assert.fail("no output after cancellation"); } }, stderr: { async write() { assert.fail("preserve abort reason"); } },
  } as unknown as CommandContext;
  await assert.rejects(async () => createOpensslCommand().execute(context), (error: unknown) => error === reason);
});

for (const held of ["/key", "/message"]) {
  test(`signing cleanup closes admission and keys during a pending ${held} read`, async t => {
    const {privateKey} = generateKeyPairSync("ed25519");
    const fs = createMemoryFuseFileSystem();
    const encoded = Buffer.from(privateKey.export({type: "pkcs8", format: "pem"}));
    await writeFuseFile(fs, "/key", encoded);
    await writeFuseFile(fs, "/message", new Uint8Array([1]));
    let release!: (value: Uint8Array) => void, started!: () => void;
    const pending = new Promise<Uint8Array>(resolve => { release = resolve; });
    const reading = new Promise<void>(resolve => { started = resolve; });
    const entry = await fs.lookup(fs.root, new TextEncoder().encode(held.slice(1)));
    t.after(() => fs.forget(entry.ino, 1));
    const read = fs.read;
    t.mock.method(fs, "read", (...args: Parameters<typeof read>) => {
      if (args[0] === entry.ino) { started(); return pending; }
      return read(...args);
    });
    const close = t.mock.method(RustSigningKey.prototype, "close");
    const execute = t.mock.method(RustSigningKey.prototype, "execute");
    const controller = new AbortController(), reason = new Error("cancelled signing");
    const cleanups: InvocationCleanup[] = [];
    const context = {
      args: ["pkeyutl", "-sign", "-rawin", "-inkey", "/key", "-in", "/message"],
      cwd: "/", env: {}, fs: fs, signal: controller.signal,
      registerCleanup(cleanup: InvocationCleanup) { cleanups.push(cleanup); },
      stdin: (async function* () {})(),
      stdout: {async write() { assert.fail("no output after cleanup"); }},
      stderr: {async write() { assert.fail("preserve cancellation"); }},
    } as unknown as CommandContext;
    const result = createOpensslCommand().execute(context);
    const rejected = assert.rejects(async () => result, error => error === reason);
    await reading;
    try {
      controller.abort(reason);
      for (const cleanup of cleanups) await cleanup();
      assert.equal(cleanups.length, 1);
      assert.equal(close.mock.callCount(), held === "/key" ? 0 : 1);
    } finally {
      release(held === "/key" ? encoded : new Uint8Array([1]));
      await rejected;
    }
    assert.equal(execute.mock.callCount(), 0);
  });
}

test("OpenSSL PEM encoding works without the host btoa helper", t => {
  t.mock.method(globalThis, "btoa", () => { throw new Error("btoa unavailable"); });
  for (const length of [0, 1, 2, 3, 47, 48, 49, 65535, 65536, 65537]) {
    const bytes = Uint8Array.from({length}, (_, index) => index & 255);
    const expected = Buffer.from(bytes).toString("base64");
    const lines: string[] = [];
    for (let offset = 0; offset < expected.length; offset += 64) lines.push(expected.slice(offset, offset + 64));
    assert.equal(pem("PRIVATE KEY", bytes), `-----BEGIN PRIVATE KEY-----\n${lines.join("\n")}\n-----END PRIVATE KEY-----\n`);
  }
});
