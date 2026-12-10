import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import {createDecipheriv, pbkdf2Sync} from "node:crypto";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import {execFileSync} from "node:child_process";

test("native OpenSSL passwd obtains a separate host salt for each password", async t => {
  const shell = new RustWasmBash({forceNative: true});
  let calls = 0;
  t.mock.method(globalThis.crypto, "getRandomValues", bytes => {
    assert.equal(bytes.length, 8);
    for (let i = 0; i < bytes.length; i++) bytes[i] = 64 + 8 * calls + i;
    calls++;
    return bytes;
  });
  try {
    for (const mode of ["1", "apr1", "5", "6"]) {
      calls = 0;
      const result = await shell.exec(`openssl passwd -${mode} password password`);
      const expected = ["./012345", "6789ABCD"].map(salt =>
        execFileSync("openssl", ["passwd", `-${mode}`, "-salt", salt, "password"], {encoding: "utf8"})
      ).join("");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected);
      assert.equal(calls, 2);
    }
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});

test("native OpenSSL passwd fails closed without entropy and accepts explicit salts", async t => {
  const shell = new RustWasmBash({forceNative: true});
  const random = t.mock.method(globalThis.crypto, "getRandomValues", () => { throw new Error("entropy unavailable"); });
  try {
    const failed = await shell.exec("openssl passwd -1 password");
    assert.equal(failed.exitCode, 1);
    assert.equal(failed.stdout, "");
    assert.match(failed.stderr, /entropy/);
    const explicit = await shell.exec("openssl passwd -1 -salt ./012345 password");
    assert.equal(explicit.exitCode, 0, explicit.stderr);
    assert.equal(explicit.stdout, execFileSync("openssl", ["passwd", "-1", "-salt", "./012345", "password"], {encoding: "utf8"}));
    assert.equal(random.mock.callCount(), 1);
  } finally { await shell.dispose(); }
});

test("native OpenSSL rand obtains bounded host entropy for binary, hex, and Base64 output", async t => {
  const shell = new RustWasmBash({forceNative: true});
  const sizes = [];
  t.mock.method(globalThis.crypto, "getRandomValues", bytes => {
    assert.ok(bytes.length <= 65536);
    sizes.push(bytes.length);
    return bytes.fill(0x5a);
  });
  try {
    for (const [flags, expected] of [
      ["", "Z".repeat(32)],
      ["-hex", "5a".repeat(32) + "\n"],
      ["-base64", Buffer.alloc(32, 0x5a).toString("base64") + "\n"],
    ]) {
      const result = await shell.exec(`openssl rand ${flags} 32`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected);
    }
    const large = await shell.exec("openssl rand -out /random 65537");
    assert.equal(large.exitCode, 0, large.stderr);
    assert.deepEqual(await readFuseFile(shell.fs, "/random"), new Uint8Array(65537).fill(0x5a));
    assert.deepEqual(sizes, [32, 32, 32, 65536, 1]);
    const empty = await shell.exec("openssl rand 0");
    assert.equal(empty.exitCode, 0, empty.stderr);
    assert.equal(empty.stdout, "");
    assert.equal(sizes.length, 5);
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});

test("native OpenSSL AES salts come from host entropy and retain independent decryption", async t => {
  const shell = new RustWasmBash({forceNative: true, files: {"/message": "private message"}});
  let calls = 0;
  t.mock.method(globalThis.crypto, "getRandomValues", bytes => {
    assert.equal(bytes.length, 8);
    return bytes.fill(++calls);
  });
  try {
    for (let i = 1; i <= 2; i++) {
      const result = await shell.exec("openssl enc -aes-256-cbc -pbkdf2 -iter 2 -k password -in /message -out /encrypted");
      assert.equal(result.exitCode, 0, result.stderr);
      const encrypted = Buffer.from(await readFuseFile(shell.fs, "/encrypted"));
      assert.equal(encrypted.subarray(0, 8).toString(), "Salted__");
      assert.deepEqual(encrypted.subarray(8, 16), Buffer.alloc(8, i));
      const key = pbkdf2Sync("password", encrypted.subarray(8, 16), 2, 48, "sha256");
      const cipher = createDecipheriv("aes-256-cbc", key.subarray(0, 32), key.subarray(32));
      assert.equal(Buffer.concat([cipher.update(encrypted.subarray(16)), cipher.final()]).toString(), "private message");
    }
    assert.equal(calls, 2);
  } finally { await shell.dispose(); }
});

test("native OpenSSL entropy failures preserve output files and explicit salts remain usable", async t => {
  const shell = new RustWasmBash({forceNative: true, files: {"/message": "message", "/out": "preserve"}});
  const random = t.mock.method(globalThis.crypto, "getRandomValues", () => { throw new Error("entropy unavailable"); });
  try {
    for (const command of [
      "openssl rand -out /out 32",
      "openssl enc -aes-256-cbc -pbkdf2 -iter 2 -k password -in /message -out /out",
    ]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /entropy/);
      assert.equal(Buffer.from(await readFuseFile(shell.fs, "/out")).toString(), "preserve");
    }
    assert.equal(random.mock.callCount(), 2);
    let chunks = 0;
    random.mock.mockImplementation(bytes => {
      if (++chunks === 2) throw new Error("entropy unavailable");
      return bytes.fill(0x5a);
    });
    const partial = await shell.exec("openssl rand -out /out 65537");
    assert.equal(partial.exitCode, 1);
    assert.equal(partial.stdout, "");
    assert.match(partial.stderr, /entropy/);
    assert.equal(Buffer.from(await readFuseFile(shell.fs, "/out")).toString(), "preserve");
    assert.equal(chunks, 2);
    for (const flags of ["-nosalt", "-S 0102030405060708"]) {
      const result = await shell.exec(`openssl enc -aes-256-cbc -pbkdf2 -iter 2 -k password ${flags} -in /message -out /out`);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    assert.equal(random.mock.callCount(), 4);
  } finally { await shell.dispose(); }
});
