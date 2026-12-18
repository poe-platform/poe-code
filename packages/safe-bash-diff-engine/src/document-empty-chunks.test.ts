import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { collectBytes, toByteSource } from "safe-bash-contracts";
import { IndexedDocument, closeDocumentResources } from "./document.js";
import { Budget } from "./shared.js";

for (const failure of ["work", "cancel"] as const) {
  test(`empty document chunks observe ${failure} before draining the source`, async () => {
    const controller = new AbortController(), reason = new Error("cancel empty input");
    const budget = new Budget({ command: "diff", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      signal: controller.signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
    }, { maxWork: failure === "work" ? 1 : 8192 });
    const document = new IndexedDocument(budget), empty = new Uint8Array(0);
    let pulled = 0, retired = 0;
    const source = (async function* () {
      try {
        for (let i = 0; i < 4097; i++) { pulled++; yield empty; }
      } finally { await Promise.resolve(); retired++; }
    })();
    const scheduled = setImmediate(() => controller.abort(reason));
    try {
      await assert.rejects(document.load(source), failure === "work"
        ? { message: "work limit exceeded" }
        : (error: unknown) => error === reason);
      assert.equal(pulled, failure === "work" ? 2 : 4096);
      assert.equal(retired, 1);
      assert.equal(document.size, 0);
      assert.equal(document.length, 0);
    } finally {
      clearImmediate(scheduled);
      await closeDocumentResources([document, budget]);
    }
  });
}

for (const text of ["", "é\n🙂\r\ntail"]) {
  test(`empty chunks preserve document bytes, UTF-8 and backpressure: ${JSON.stringify(text)}`, async () => {
    const budget = new Budget({ command: "diff", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
    }, { maxWork: 1000 });
    const document = new IndexedDocument(budget), empty = new Uint8Array(0);
    const bytes = new TextEncoder().encode(text);
    try {
      await document.load((async function* () {
        yield empty;
        for (let i = 0; i < bytes.length; i++) {
          assert.equal(document.size, i, "finish each chunk before pulling the next");
          yield bytes.subarray(i, i + 1);
          yield empty;
        }
      })());
      assert.equal(budget.remainingWork, 1000 - bytes.length - (bytes.length + 1));
      assert.equal(document.size, bytes.length);
      assert.equal(document.length, text ? 3 : 0);
      assert.equal(document.validUtf8, true);
      assert.equal(document.binary, false);
      assert.deepEqual(await collectBytes(document.range(0, document.size), {}), bytes);
    } finally { await closeDocumentResources([document, budget]); }
  });
}
