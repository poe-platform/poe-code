import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { contents, run } from "./helpers.test.js";
import { evalSyncPatch } from "./sync.js";

// Recorded GNU patch 2.7.6/2.8.1 file sets: deletion removes target,
// named output preserves target, and an empty edit leaves an empty target.
const deletion = "--- target\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n";
const creation = "--- /dev/null\n+++ target\n@@ -0,0 +1 @@\n+old\n";

for (const reverse of [false, true]) {
  for (const mode of ["ordinary", "quiet", "output", "empty edit"] as const) {
    test(`sync patch deletion lifecycle: reverse=${reverse}, ${mode}`, async () => {
      const input = (reverse ? creation : deletion).replace("/dev/null", mode === "empty edit" ? "target" : "/dev/null");
      const args = ["-t", ...(reverse ? ["-R"] : []), ...(mode === "quiet" ? ["-s"] : []), ...(mode === "output" ? ["-o", "out"] : [])];
      const files = new Map([["target", Buffer.from("old\n")]]);
      const writes: string[] = [];
      const result = evalSyncPatch(Buffer.from(input), args, path => files.get(path), (path, bytes, append) => {
        assert.equal(append, false);
        writes.push(path);
        files.set(path, Buffer.from(bytes));
        return true;
      });
      const removesTarget = mode === "ordinary" || mode === "quiet";
      const stdout = mode === "quiet" ? "" : mode === "output" ? "patching file out (read from target)\n" : "patching file target\n";
      const expected = mode === "output" ? { out: "", target: "old\n" } : mode === "empty edit" ? { target: "" } : {};
      assert.deepEqual(writes, removesTarget ? [] : [mode === "output" ? "out" : "target"]);
      assert.equal(result, removesTarget ? undefined : stdout);
      assert.deepEqual(Object.fromEntries([...files].map(([path, bytes]) => [path, bytes.toString()])), removesTarget ? { target: "old\n" } : expected);

      const retained = await run("patch", args, { files: { target: "old\n" }, input });
      assert.equal(retained.exitCode, 0);
      assert.equal(retained.stdout, stdout);
      assert.equal(retained.stderr, "");
      const paths = await readFuseDirectory(retained.fs, "/work");
      assert.deepEqual(paths.map(entry => Buffer.from(entry.name).toString()).sort(), Object.keys(expected).sort());
      for (const [path, text] of Object.entries(expected)) assert.equal(await contents(retained.fs, path), text);
    });
  }
}

for (const reverse of [false, true]) {
  test(`sync patch still creates files: reverse=${reverse}`, () => {
    const files = new Map<string, Uint8Array>();
    const result = evalSyncPatch(Buffer.from(reverse ? deletion : creation), reverse ? ["-t", "-R"] : ["-t"], path => files.get(path), (path, bytes) => {
      files.set(path, bytes);
      return true;
    });
    assert.equal(result, "patching file target\n");
    assert.deepEqual(files, new Map([["target", new TextEncoder().encode("old\n")]]));
  });
}
