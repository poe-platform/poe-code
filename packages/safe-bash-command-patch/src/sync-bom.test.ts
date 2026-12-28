import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncPatch } from "./sync.js";

// Recorded GNU patch 2.7.6/2.8.1 bytes for a later-line replacement.
for (const bom of ["", "efbbbf"]) {
  for (const namedOutput of [false, true]) {
    test(`sync patch preserves target bytes, BOM=${Boolean(bom)}, named output=${namedOutput}`, () => {
      const original = Buffer.from(`${bom}616c7068610a6f6c640a`, "hex");
      const expected = Buffer.from(`${bom}616c7068610a6e65770a`, "hex");
      const files = new Map<string, Uint8Array>([["target", original]]);
      const result = evalSyncPatch(
        Buffer.from("--- target\n+++ target\n@@ -2 +2 @@\n-old\n+new\n"),
        namedOutput ? ["-t", "-o", "result"] : ["-t"],
        path => files.get(path),
        (path, bytes, append) => {
          assert.equal(append, false);
          files.set(path, bytes);
          return true;
        },
      );
      assert.equal(result, namedOutput ? "patching file result (read from target)\n" : "patching file target\n");
      assert.deepEqual(
        [...files].map(([path, bytes]) => [path, Buffer.from(bytes).toString("hex")]),
        namedOutput
          ? [["target", original.toString("hex")], ["result", expected.toString("hex")]]
          : [["target", expected.toString("hex")]],
      );
    });
  }
}
