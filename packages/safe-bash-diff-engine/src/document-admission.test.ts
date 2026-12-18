import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { collectBytes, toByteSource } from "safe-bash-contracts";
import { IndexedDocument, closeDocumentResources } from "./document.js";
import { Budget } from "./shared.js";

for (const text of ["x\n".repeat(32), "\n".repeat(1024)]) {
  for (const admitted of [false, true]) test(`document admits ${text.length} bytes before storage and scanning: ${admitted}`, async t => {
    const budget = new Budget({ command: "diff", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
    }, { maxWork: admitted ? text.length : 1 });
    const document = new IndexedDocument(budget);
    const append = t.mock.method(PagedStorage.prototype, "append");
    const decode = t.mock.method(TextDecoder.prototype, "decode");
    const hash = t.mock.method(Math, "imul");
    const close = t.mock.method(PagedStorage.prototype, "close");
    let retired = false;
    const source = (async function* () {
      try { yield new TextEncoder().encode(text); }
      finally { await Promise.resolve(); retired = true; }
    })();
    try {
      if (admitted) {
        await document.load(source);
        assert.equal(budget.remainingWork, 0);
        assert.equal(document.size, text.length);
        const width = text.startsWith("x") ? 2 : 1;
        assert.equal(document.length, text.length / width);
        for (let i = 0; i < document.length; i++) {
          const line = await document.line(i);
          assert.equal(line.start, i * width);
          assert.equal(line.end, (i + 1) * width);
        }
        // Replay has its own byte charge.
        const replayBudget = new Budget(budget.context, { maxWork: text.length });
        t.mock.method(budget, "step", replayBudget.step.bind(replayBudget));
        try {
          assert.deepEqual(await collectBytes(document.range(0, document.size), {}), new TextEncoder().encode(text));
          assert.equal(replayBudget.remainingWork, 0);
        } finally { await replayBudget.close(); }
      } else {
        await assert.rejects(document.load(source), { message: "work limit exceeded" });
        assert.equal(append.mock.callCount(), 0);
        assert.equal(decode.mock.callCount(), 0);
        assert.equal(hash.mock.callCount(), 0);
        assert.equal(document.size, 0);
        assert.equal(document.length, 0);
      }
      assert.equal(retired, true);
    } finally { await closeDocumentResources([document, budget]); }
    assert.equal(close.mock.callCount(), 2);
  });
}

for (const failure of ["cancel", "source"] as const) test(`document drains source and storage after ${failure}`, async t => {
  const controller = new AbortController(), reason = new Error(failure);
  const budget = new Budget({ command: "diff", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: controller.signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
  }, {});
  const document = new IndexedDocument(budget);
  const close = t.mock.method(PagedStorage.prototype, "close");
  let retired = false;
  const source = (async function* () {
    try {
      yield new TextEncoder().encode("first\n");
      if (failure === "cancel") controller.abort(reason);
      throw reason;
    } finally { await Promise.resolve(); retired = true; }
  })();
  try {
    await assert.rejects(document.load(source), error => error === reason);
    assert.equal(retired, true);
    assert.equal(document.size, 6);
  } finally { await closeDocumentResources([document, budget]); }
  assert.equal(close.mock.callCount(), 2);
});
