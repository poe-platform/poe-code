import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncPatch } from "./sync.js";

const noNewline = "\\ No newline at end of file\n";

for (const targetTerminated of [false, true]) {
  for (const oldTerminated of [false, true]) {
    for (const newTerminated of [false, true]) {
      test(`sync patch newline matching: target=${targetTerminated}, old=${oldTerminated}, new=${newTerminated}`, () => {
        const original = Buffer.from(`old${targetTerminated ? "\n" : ""}`);
        const files = new Map([["target", original]]);
        const writes: string[] = [];
        const patch = `--- target\n+++ target\n@@ -1 +1 @@\n-old\n${oldTerminated ? "" : noNewline}+new\n${newTerminated ? "" : noNewline}`;
        const result = evalSyncPatch(Buffer.from(patch), ["-t"], path => files.get(path), (path, bytes, append) => {
          assert.equal(append, false);
          writes.push(path);
          files.set(path, Buffer.from(bytes));
          return true;
        });

        if (targetTerminated !== oldTerminated) {
          assert.equal(result, undefined);
          assert.deepEqual(writes, []);
          assert.deepEqual(files, new Map([["target", original]]));
        } else {
          assert.equal(result, "patching file target\n");
          assert.deepEqual(writes, ["target"]);
          assert.deepEqual(files.get("target"), Buffer.from(`new${newTerminated ? "\n" : ""}`));
        }
      });
    }
  }
}

for (const reverse of [false, true]) {
  for (const targetTerminated of [false, true]) {
    for (const oldTerminated of [false, true]) {
      test(`sync context newline matching: reverse=${reverse}, target=${targetTerminated}, old=${oldTerminated}`, () => {
        const original = Buffer.from(`${reverse ? "new" : "old"}\ntail${targetTerminated ? "\n" : ""}`);
        const files = new Map([["target", original]]);
        const writes: string[] = [];
        const patch = `--- target\n+++ target\n@@ -1,2 +1,2 @@\n-old\n+new\n tail\n${oldTerminated ? "" : noNewline}`;
        const result = evalSyncPatch(Buffer.from(patch), reverse ? ["-t", "-R"] : ["-t"], path => files.get(path), (path, bytes) => {
          writes.push(path);
          files.set(path, Buffer.from(bytes));
          return true;
        });

        if (targetTerminated !== oldTerminated) {
          assert.equal(result, undefined);
          assert.deepEqual(writes, []);
          assert.deepEqual(files, new Map([["target", original]]));
        } else {
          assert.equal(result, "patching file target\n");
          assert.deepEqual(writes, ["target"]);
          assert.deepEqual(files.get("target"), Buffer.from(`${reverse ? "old" : "new"}\ntail${targetTerminated ? "\n" : ""}`));
        }
      });
    }
  }
}
