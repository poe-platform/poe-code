import assert from "node:assert/strict";
import { createCipheriv, pbkdf2Sync } from "node:crypto";
import test, { mock } from "node:test";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
import type { CommandContext } from "safe-bash-contracts";
import { RustHash } from "safe-bash-checksum-engine";
import { encrypt } from "./encryption.js";
import { Io } from "./io.js";

for (const mode of ["aes-128-cbc", "aes-256-cbc", "aes-256-ctr", "cancel", "invalid-iv"]) {
  test(`OpenSSL uses cooperative Rust password derivation: ${mode}`, async () => {
    const fs = createMemoryFileSystem(), controller = new AbortController(), reason = new Error("cancel OpenSSL KDF");
    const input = Uint8Array.from({ length: 257 }, (_, i) => i * 197 + 11);
    await fs.writeFile("/input", input);
    const context: CommandContext = { command: "openssl", args: [], cwd: "/", env: {}, fs, signal: controller.signal,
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
        assert.deepEqual(await fs.readFile("/output"), new Uint8Array(Buffer.concat([native.update(input), native.final()])));
      }
      assert.equal(derivation.mock.callCount(), 1);
      for (const bytes of [...passwords, ...derived]) assert.ok(bytes.every(byte => byte === 0));
      if (mode === "cancel" || mode === "invalid-iv") await assert.rejects(fs.readFile("/output"), { code: "ENOENT" });
    } finally { derivation.mock.restore(); }
  });
}
