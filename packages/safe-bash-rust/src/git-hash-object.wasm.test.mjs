import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";

const files = {
  "/workspace/a.txt": "alpha\nbeta\ngamma\n",
  "/workspace/binary": Uint8Array.of(0, 255, 254, 128, 10, 13, 65),
  "/workspace/empty": "",
  "/workspace/chunks": new Uint8Array(65537).fill(255),
};

test("forceNative WASM git hash-object reads text and binary SafeFS files", async () => {
  const shell = new RustWasmBash({ cwd: "/workspace", forceNative: true, files });
  try {
    for (const [name, oid] of [
      ["a.txt", "85c30401ce288f253613cb07ee32e62128089caa"],
      ["binary", "22e85b01861e891b288b423ba082fbb763b08e8a"],
      ["empty", "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391"],
      ["chunks", "9608069073f1610ad9bcf4ecbfd893b429266a9e"],
    ]) {
      const result = await shell.exec(`git hash-object ${name}`);
      assert.deepEqual([result.stdout, result.stderr, result.exitCode], [`${oid}\n`, "", 0]);
    }
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});

test("forceNative WASM git hash-object preserves limits and subsequent execution", async () => {
  const shell = new RustWasmBash({ cwd: "/workspace", forceNative: true, files });
  try {
    for (const limits of [
      { maxInputBytes: 4 },
      { maxMemoryBytes: 1024 },
      { maxFileSystemOperations: 0 },
      { maxLoopIterations: 0 },
    ]) {
      shell.setLimits(limits);
      const diagnostic = await shell.exec("git hash-object a.txt").then(result => {
        assert.notEqual(result.exitCode, 0);
        assert.equal(result.stdout, "");
        return result.stderr;
      }, error => error.message);
      assert.match(diagnostic, /limit|budget/i);
      shell.setLimits({ maxInputBytes: 1024 * 1024, maxMemoryBytes: 1024 * 1024, maxFileSystemOperations: 1000, maxLoopIterations: 1000 });
      assert.equal((await shell.exec("git hash-object a.txt")).stdout, "85c30401ce288f253613cb07ee32e62128089caa\n");
    }
    const controller = new AbortController();
    controller.abort(new Error("cancel hash"));
    await assert.rejects(shell.exec("git hash-object a.txt", { signal: controller.signal }), /cancel hash/);
    assert.equal((await shell.exec("git hash-object binary")).exitCode, 0);
  } finally { await shell.dispose(); }
});

test("forceNative WASM git has no host filesystem or network access", async () => {
  const shell = new RustWasmBash({ cwd: "/workspace", forceNative: true, files });
  try {
    for (const command of ["git hash-object /etc/passwd", "git hash-object missing", "git hash-object -w a.txt", "git clone https://example.invalid/repo.git"]) {
      const result = await shell.exec(command);
      assert.notEqual(result.exitCode, 0, command);
      assert.equal(result.stdout, "", command);
    }
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});
