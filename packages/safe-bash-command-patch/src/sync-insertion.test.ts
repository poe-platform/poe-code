import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncPatch } from "./sync.js";

const encoder = new TextEncoder();
const original = "a\nb\nc\n";

// Recorded GNU patch 2.7.6/2.8.1 insertion results.
for (const [position, expected] of [
  [0, "NEW\na\nb\nc\n"],
  [1, "a\nNEW\nb\nc\n"],
  [2, "a\nb\nNEW\nc\n"],
  [3, "a\nb\nc\nNEW\n"],
] as const) {
  for (const reverse of [false, true]) {
    for (const { args, destination, stdout } of [
      { args: [], destination: "target", stdout: "patching file target\n" },
      { args: ["-s"], destination: "target", stdout: "" },
      { args: ["-o", "result"], destination: "result", stdout: "patching file result (read from target)\n" },
    ]) {
      test(`sync insertion at ${position}, reverse=${reverse}, args=${args.join(" ")}`, () => {
        const files = new Map<string, Uint8Array>([["target", encoder.encode(original)]]);
        const hunk = reverse
          ? `@@ -${position + 1} +${position},0 @@\n-NEW\n`
          : `@@ -${position},0 +${position + 1} @@\n+NEW\n`;
        const result = evalSyncPatch(
          encoder.encode(`--- target\n+++ target\n${hunk}`),
          ["-t", ...args, ...(reverse ? ["-R"] : [])],
          path => files.get(path),
          (path, bytes, append) => {
            assert.equal(append, false);
            files.set(path, bytes);
            return true;
          },
        );
        assert.equal(result, stdout);
        const expectedFiles = new Map([["target", encoder.encode(original)]]);
        expectedFiles.set(destination, encoder.encode(expected));
        assert.deepEqual(files, expectedFiles);
      });
    }
  }
}

for (const reverse of [false, true]) {
  test(`sync replacement retains one-based coordinates, reverse=${reverse}`, () => {
    const files = new Map<string, Uint8Array>([["target", encoder.encode(reverse ? "a\nNEW\nc\n" : original)]]);
    const result = evalSyncPatch(
      encoder.encode("--- target\n+++ target\n@@ -2 +2 @@\n-b\n+NEW\n"),
      reverse ? ["-t", "-R"] : ["-t"],
      path => files.get(path),
      (path, bytes) => { files.set(path, bytes); return true; },
    );
    assert.equal(result, "patching file target\n");
    assert.deepEqual(files, new Map([["target", encoder.encode(reverse ? original : "a\nNEW\nc\n")]]));
  });
}
