import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { createCipheriv, pbkdf2Sync } from "node:crypto";
import test, { mock } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { CommandContext } from "safe-bash-contracts";
import { RustHash } from "safe-bash-checksum-engine";
import { RustAes } from "safe-bash-checksum-engine/aes";
import { encrypt } from "./encryption.js";
import { Io } from "./io.js";
import {readFileSync} from "node:fs";
import {deriveLegacyKey, RustCipher} from "./signatures.js";

test("legacy Wasm derivation matches native OpenSSL key and IV vectors", () => {
  for (const length of [0, -1, 49, Infinity, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => deriveLegacyKey(new Uint8Array(), new Uint8Array(), length), /derivation size/);
  }
  for (const line of readFileSync(new URL("../tests/evp-bytes-to-key.txt", import.meta.url), "utf8").trim().split("\n")) {
    const [password, salt, expected] = line.split(" ").map(value => Buffer.from(value === "-" ? "" : value, "hex"));
    for (const length of [32, 48]) {
      assert.deepEqual(deriveLegacyKey(password!, salt!, length), new Uint8Array(expected!.subarray(0, length)));
    }
  }
});

for (const mode of ["aes-128-cbc", "aes-256-cbc", "aes-256-ctr", "cancel", "invalid-iv"]) {
  test(`OpenSSL uses cooperative Rust password derivation: ${mode}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel OpenSSL KDF");
    const input = Uint8Array.from({ length: 257 }, (_, i) => i * 197 + 11);
    await writeFuseFile(fs, "/input", input);
    const context: CommandContext = { command: "openssl", args: [], cwd: "/", env: {}, fs: fs, signal: controller.signal,
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write() { assert.fail("unexpected stderr"); } } };
    const original = RustHash.pbkdf2Async, passwords: Uint8Array[] = [], derived: Uint8Array[] = [];
    const derivation = mock.method(RustHash, "pbkdf2Async", async (...args: Parameters<typeof original>) => {
      passwords.push(args[1]);
      const pending = original(...args);
      if (mode === "cancel") controller.abort(reason);
      const bytes = await pending; derived.push(bytes); return bytes;
    });
    try {
      const cipher = mode.startsWith("aes-") ? mode : "aes-256-cbc";
      const args = [`-${cipher}`, "-pbkdf2", "-iter", "513", "-k", "password", "-S", "0102030405060708", "-in", "/input", "-out", "/output"];
      if (mode === "invalid-iv") args.push("-iv", "invalid");
      const pending = encrypt(args, new Io(context, 1e6), 10000, 100);
      if (mode === "cancel") await assert.rejects(pending, error => error === reason);
      else if (mode === "invalid-iv") await assert.rejects(pending, /invalid hex/);
      else {
        await pending;
        const keyBytes = cipher === "aes-128-cbc" ? 16 : 32;
        const key = pbkdf2Sync("password", Buffer.from("0102030405060708", "hex"), 513, keyBytes + 16, "sha256");
        const native = createCipheriv(cipher, key.subarray(0, keyBytes), key.subarray(keyBytes));
        assert.deepEqual(await readFuseFile(fs, "/output"), new Uint8Array(Buffer.concat([native.update(input), native.final()])));
      }
      assert.equal(derivation.mock.callCount(), 1);
      for (const bytes of [...passwords, ...derived]) assert.ok(bytes.every(byte => byte === 0));
      if (mode === "cancel" || mode === "invalid-iv") await assert.rejects(readFuseFile(fs, "/output"), { code: "ENOENT" });
    } finally { derivation.mock.restore(); }
  });
}

for (const cipher of ["aes-128-cbc", "aes-256-cbc", "aes-256-ctr"]) {
  test(`OpenSSL shares bounded Rust ${cipher} encryption and decryption`, async () => {
    const fs = createMemoryFuseFileSystem(), key = Buffer.alloc(cipher === "aes-128-cbc" ? 16 : 32, 173), iv = Buffer.alloc(16, 255);
    const context: CommandContext = { command: "openssl", args: [], cwd: "/", env: {}, fs: fs, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } }, stderr: { async write() {} } };
    const destroy = mock.method(RustAes.prototype, "destroy");
    const methods = ["encryptCbc", "decryptCbc", "xorCtr"] as const;
    const transforms = methods.map(method => mock.method(RustAes.prototype, method));
    try {
      for (const length of [0, 1, 16, 65535, 65536, 65537]) {
        const input = Uint8Array.from({ length }, (_, i) => i * 197 + 11);
        await writeFuseFile(fs, "/input", input);
        const args = [`-${cipher}`, "-K", key.toString("hex"), "-iv", iv.toString("hex")];
        await encrypt([...args, "-in", "/input", "-out", "/cipher"], new Io(context, 1e6), 10000, 100);
        const native = createCipheriv(cipher, key, iv), expected = Buffer.concat([native.update(input), native.final()]);
        assert.deepEqual(await readFuseFile(fs, "/cipher"), new Uint8Array(expected));
        await encrypt([...args, "-d", "-in", "/cipher", "-out", "/plain"], new Io(context, 1e6), 10000, 100);
        assert.deepEqual(await readFuseFile(fs, "/plain"), input);
      }
      assert.equal(destroy.mock.callCount(), 12);
      for (const transform of transforms) for (const call of transform.mock.calls) assert.ok(call.arguments[0].length <= 65536);
      for (const call of destroy.mock.calls) {
        const aes = call.this; assert.ok(aes instanceof RustAes);
        assert.throws(() => aes.xorZipCtr(new Uint8Array()), /destroyed/);
      }
    } finally { destroy.mock.restore(); for (const transform of transforms) transform.mock.restore(); }
  });
}

for (const mode of ["cancel", "padding", "truncated"]) {
  test(`OpenSSL Rust CBC clears its key and prevents output on ${mode}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel cipher");
    const key = Buffer.alloc(32, 173), iv = Buffer.alloc(16, 11), native = createCipheriv("aes-256-cbc", key, iv);
    const input = mode === "cancel" ? new Uint8Array(131073) : mode === "truncated" ? new Uint8Array(7)
      : new Uint8Array(Buffer.concat([native.update(new Uint8Array(16)), native.final()]));
    if (mode === "padding") input[15] = input[15]! ^ 16;
    await writeFuseFile(fs, "/input", input);
    const context: CommandContext = { command: "openssl", args: [], cwd: "/", env: {}, fs: fs, signal: controller.signal,
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } }, stderr: { async write() {} } };
    const destroy = mock.method(RustAes.prototype, "destroy"), original = RustAes.prototype.encryptCbc;
    const encryptCbc = mock.method(RustAes.prototype, "encryptCbc", function(this: RustAes, ...args: Parameters<typeof original>) {
      const bytes = original.apply(this, args); controller.abort(reason); return bytes;
    });
    try {
      const pending = encrypt(["-aes-256-cbc", "-K", key.toString("hex"), "-iv", iv.toString("hex"),
        "-in", "/input", "-out", "/output", ...(mode === "cancel" ? [] : ["-d"])], new Io(context, 1e6), 10000, 100);
      await assert.rejects(pending, error => mode === "cancel" ? error === reason : error instanceof Error);
      assert.equal(destroy.mock.callCount(), 1);
      await assert.rejects(readFuseFile(fs, "/output"), { code: "ENOENT" });
    } finally { destroy.mock.restore(); encryptCbc.mock.restore(); }
  });
}

test("OpenSSL cancels and destroys added cipher states before writing output", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel cipher");
  await writeFuseFile(fs, "/input", new Uint8Array(65537));
  const context: CommandContext = { command: "openssl", args: [], cwd: "/", env: {}, fs, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } }, stderr: { async write() {} } };
  const original = RustCipher.prototype.transform, states: RustCipher[] = [];
  const transform = mock.method(RustCipher.prototype, "transform", function(this: RustCipher, bytes: Uint8Array) {
    assert.ok(bytes.length <= 65536);
    states.push(this);
    const output = original.call(this, bytes);
    controller.abort(reason);
    return output;
  });
  try {
    await assert.rejects(encrypt(["-camellia-192-cbc", "-K", "00".repeat(24), "-iv", "00".repeat(16), "-in", "/input", "-out", "/output"], new Io(context, 1e6), 10000, 100), error => error === reason);
    assert.equal(states.length, 1);
    assert.throws(() => states[0]!.transform(new Uint8Array()), /destroyed/);
    await assert.rejects(readFuseFile(fs, "/output"), { code: "ENOENT" });
  } finally { transform.mock.restore(); }
});
