import assert from "node:assert/strict";
import test from "node:test";
import {readFuseFile} from "@poe-code/safe-fs/runtime-core";
import {RustWasmBash} from "./index.js";

// Also run with --wasm-max-mem-pages=2048 to exercise the 128 MiB Wasm ceiling.
for (const miss of [false, true]) {
  test(`native apply_patch indexes dense records within bounded Wasm memory (${miss ? "miss" : "edit"})`, async () => {
    const input = "a\n".repeat(1536 * 1024 - 2) + "b\na\n";
    const patch = `*** Begin Patch\n*** Update File: /input\n@@\n a\n-${miss ? "absent" : "b"}\n+changed\n*** End Patch\n`;
    const bash = new RustWasmBash({forceNative: true, files: {"/input": input, "/patch": patch}});
    try {
      const result = await bash.exec("apply_patch < /patch");
      assert.equal(result.exitCode, miss ? 1 : 0, result.stderr);
      assert.equal(result.stderr, miss ? "apply_patch: expected context not found: /input\n" : "");
      assert.equal(bash._companion, null);
      assert.equal(Buffer.from(await readFuseFile(bash.fs, "/input")).toString(), miss ? input : input.slice(0, -4) + "changed\na\n");
      assert.ok(bash.instance.exports.memory.buffer.byteLength <= 128 * 1024 * 1024);
    } finally { await bash.dispose(); }
  });
}

for (const [hunks, expected, error] of [
  ["@@\n+X", "a\nb\nX\n"],
  ["@@ a\n+X", "a\nb\nX\n"],
  ["@@ a\n+X\n@@\n-b\n+B\n@@\n+Y", "a\nB\nX\nY\n"],
  ["@@\n a\n+X", "a\nX\nb\n"],
  ["@@ a\n+X\n@@\n+Y\n@@ b\n+Z", "a\nb\nX\nY\nZ\n"],
  ["@@ missing\n+X", "a\nb\n", "apply_patch: context anchor not found: /input\n"],
  ["@@ b\n+X\n@@ a\n+Y", "a\nb\n", "apply_patch: context anchor not found: /input\n"],
]) {
  test(`native apply_patch appends insertion-only hunks after contextual edits: ${hunks}`, async () => {
    const patch = `*** Begin Patch\n${error ? "*** Add File: /new\n+new\n" : ""}*** Update File: /input\n${hunks}\n*** End Patch\n`;
    const bash = new RustWasmBash({forceNative: true, files: {"/input": "a\nb\n", "/patch": patch}});
    try {
      const result = await bash.exec("apply_patch < /patch");
      assert.equal(result.exitCode, error ? 1 : 0);
      assert.equal(result.stdout, error ? "" : "Success. Updated the following files:\nM /input\n");
      assert.equal(result.stderr, error ?? "");
      assert.equal(bash._companion, null);
      assert.equal(Buffer.from(await readFuseFile(bash.fs, "/input")).toString(), expected);
      if (error) await assert.rejects(readFuseFile(bash.fs, "/new"), {code: "ENOENT"});
    } finally { await bash.dispose(); }
  });
}
