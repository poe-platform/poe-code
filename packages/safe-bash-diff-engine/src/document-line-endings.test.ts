import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { collectBytes, toByteSource } from "safe-bash-contracts";
import { IndexedDocument } from "./document.js";
import { Budget } from "./shared.js";

for (const [name, chunks, expected] of [
  ["bare CR", ["first\rold\rtail\r"], ["first\r", "old\r", "tail\r"]],
  ["mixed endings across chunks", ["first\r", "\nold\r", "tail\nlast"], ["first\r\n", "old\r", "tail\n", "last"]],
  ["consecutive CR", ["\r", "\r"], ["\r", "\r"]],
  ["LF", ["first\nold\n"], ["first\n", "old\n"]],
  ["empty", [""], []],
  ["storage block boundary", ["x".repeat(16383) + "\r\ntail"], ["x".repeat(16383) + "\r\n", "tail"]],
] as const) test(`universal document lines: ${name}`, async () => {
  const budget = new Budget({ command: "diff", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } }, {});
  const document = new IndexedDocument(budget);
  const lf = new IndexedDocument(budget);
  const whole = new IndexedDocument(budget);
  try {
    await document.load({ async *[Symbol.asyncIterator]() { for (const chunk of chunks) yield new TextEncoder().encode(chunk); } }, "universal");
    await whole.load(toByteSource(chunks.join("")), "universal");
    assert.equal(document.length, expected.length);
    for (const [index, text] of expected.entries()) {
      const line = await document.line(index);
      assert.equal(new TextDecoder().decode(await collectBytes(document.range(line.start, line.end), {})), text);
      assert.equal(await document.equal(index, whole, index), true, "hashes must not depend on chunk boundaries");
    }
    await lf.load(toByteSource("first\rold\rtail\r"));
    assert.equal(lf.length, 1, "ordinary diff still treats bare CR as content");
  } finally { await document.close(); await whole.close(); await lf.close(); await budget.close(); }
});
