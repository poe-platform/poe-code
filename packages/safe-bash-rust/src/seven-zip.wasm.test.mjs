import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

const archive = await readFile(new URL("../tests/fixtures/seven-zip.zip", import.meta.url));

test("forceNative 7zz extracts the recorded ZIP without a bridge", async () => {
  const shell = new RustWasmBash({ forceNative: true, cwd: "/" });
  try {
    await writeFuseFile(shell.fs, "/fixture.zip", archive);
    const result = await shell.exec("7zz x -so fixture.zip");
    assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
    assert.equal(result.stdoutBytes.length, 65536);
    assert.equal(createHash("sha256").update(result.stdoutBytes).digest("hex"),
      "7daca2095d0438260fa849183dfc67faa459fdf4936e1bc91eec6b281b27e4c2");
    const unsupported = await shell.exec("7zz x -so -psecret fixture.zip");
    assert.equal(unsupported.exitCode, 7);
    assert.match(unsupported.stderr, /supported profile/);
    assert.equal(unsupported.stdout, "");
    for (const [limits, diagnostic] of [
      [{ maxInputBytes: archive.length - 1 }, /maxInputBytes/],
      [{ maxOutputBytes: 65535 }, /maxOutputBytes/],
      [{ maxMemoryBytes: 32768 }, /[Mm]emory/],
    ]) {
      await assert.rejects(async () => {
        const failed = await shell.exec("7zz x -so fixture.zip", { limits });
        assert.notEqual(failed.exitCode, 0);
        assert.equal(failed.stdout, "");
        throw new Error(failed.stderr);
      }, diagnostic);
    }
    await assert.rejects(shell.exec("7zz x -so fixture.zip", { signal: AbortSignal.abort() }));
    assert.equal((await shell.exec("7z x -so fixture.zip")).exitCode, 0);
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});

test("forceNative 7zz observes cancellation while reading the ZIP", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/fixture.zip", archive);
  const controller = new AbortController();
  const observed = new Proxy(fs, { get(target, key) {
    const value = Reflect.get(target, key, target);
    if (key === "read") return (...args) => {
      controller.abort(new Error("cancel ZIP read"));
      return value.apply(target, args);
    };
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const shell = new RustWasmBash({ forceNative: true, cwd: "/", fs: observed });
  try {
    await assert.rejects(shell.exec("7zz x -so fixture.zip", { signal: controller.signal }), /cancel ZIP read|abort|cancel/i);
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
