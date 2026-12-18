import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { collectBytes, toByteSource } from "safe-bash-contracts";
import { IndexedDocument } from "safe-bash-diff-engine/document";
import { fixture } from "./helpers.test-support.js";
import { contents } from "./matcher.js";
import { PatchMetadata } from "./metadata.js";
import { settings } from "./options.js";
import { parse } from "./parser.js";
import { Work } from "./shared.js";
import { storedContents } from "./stored-matcher.js";
import { parseDocument } from "./stored-parser.js";
import { equalText } from "./stored-text.js";

// Unicode White_Space, excluding CR/LF record separators.
const whitespace = "\t\v\f \u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000";
const cases = [
  { lines: ["old\u0085"], key: "old", selected: 0 },
  { lines: ["\u0085old\u0085"], key: "old", selected: 0 },
  { lines: ["old"], key: "\u0085old\u0085", selected: 0 },
  { lines: [whitespace + "old" + whitespace], key: "old", selected: 0 },
  { lines: ["\ufeffold"], key: "old", selected: -1 },
  { lines: ["old\ufeff"], key: "old", selected: -1 },
  { lines: ["old"], key: "\ufeffold", selected: -1 },
  { lines: ["\ufeffold"], key: "\ufeffold", selected: 0 },
  { lines: ["\u0085\ufeffold\u0085"], key: "\ufeffold", selected: 0 },
  { lines: ["\u0085old\u0085", "old\u0085", "old"], key: "old", selected: 2 },
  { lines: ["\u0085old\u0085", "old\u0085", "old\t"], key: "old", selected: 1 },
  { lines: ["\u0085old\u0085", " old "], key: "old", selected: 0 },
  { lines: ["o\u0085ld"], key: "o ld", selected: -1 },
  { lines: ["\ufeff‘old’—"], key: "'old'-", selected: -1 },
  { lines: ["\u0085‘old’—\u0085"], key: "'old'-", selected: 0 },
  { lines: ["‐‑‒–—―−‘’‚‛“”„‟a\u00a0\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u202f\u205f\u3000b"],
    key: "-------''''\"\"\"\"a" + " ".repeat(15) + "b", selected: 0 },
];

for (const mode of ["buffered", "stored", "single-line scan", "multiline scan"]) {
  for (const ending of ["\r\n", ""]) test(`Unicode whitespace context: ${mode}, ending=${JSON.stringify(ending)}`, async () => {
    const fs = await fixture();
    const context = { command: "apply_patch", args: [], cwd: "/work", env: {}, fs,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} }, signal: new AbortController().signal };
    for (const { lines, key, selected } of cases) {
      const separator = ending || "\n";
      const multiline = mode === "multiline scan";
      const records = multiline ? lines.flatMap(line => [line, "tail"]) : lines;
      const input = records.join(separator) + ending;
      const patchText = `*** Begin Patch\n*** Update File: input\n@@\n-${key}\n+new\n${multiline ? " tail\n" : ""}*** End Patch\n`;
      const work = new Work(context, settings(mode === "stored" ? { limits: { maxWork: 100000 } } : {}));
      const original = new IndexedDocument(work), patch = new IndexedDocument(work);
      const metadata = new PatchMetadata(patch, work);
      let result: IndexedDocument | undefined;
      try {
        const apply = async () => {
          if (mode === "buffered") {
            const [file] = await parse(patchText, work);
            return contents(file!, new TextEncoder().encode(input), work);
          }
          await original.load(toByteSource(input), "universal");
          await patch.load(toByteSource(patchText));
          const [file] = await parseDocument(patch, work, metadata);
          result = await storedContents(file!, original, work);
          return collectBytes(result!.range(0, result!.size), {});
        };
        if (selected < 0) await assert.rejects(apply, { message: "expected context not found: input" });
        else {
          const output = [...records]; output[selected * (multiline ? 2 : 1)] = "new";
          assert.equal(new TextDecoder("utf-8", { ignoreBOM: true }).decode(await apply()), output.join(separator) + separator,
            JSON.stringify({ lines, key }));
        }
      } finally { await result?.close(); await metadata.close(); await patch.close(); await original.close(); work.close(); }
      assert.deepEqual(await readFuseDirectory(fs, "/work"), []);
    }
  });
}

for (const stop of ["maxWork", "cancel"]) test(`long Unicode whitespace stops on ${stop} and closes its iterator`, async t => {
  const fs = await fixture();
  const controller = new AbortController();
  const context = { command: "apply_patch", args: [], cwd: "/work", env: {}, fs,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} }, signal: controller.signal };
  const loading = new Work(context, settings({}));
  const original = new IndexedDocument(loading);
  const chunk = new TextEncoder().encode("\u0085".repeat(4096));
  const work = new Work(context, settings({ limits: { maxWork: stop === "maxWork" ? 4096 : 100000 } }));
  const reason = new Error("cancel Unicode whitespace comparison");
  let blocks = 0, closed = false;
  try {
    await original.load({ async *[Symbol.asyncIterator]() {
      for (let i = 0; i < 8; i++) yield chunk;
      yield new TextEncoder().encode("old");
    } });
    const range = original.range;
    t.mock.method(original, "range", async function* (start: number, end: number) {
      try {
        for await (const bytes of range.call(original, start, end)) {
          blocks++;
          if (stop === "cancel") controller.abort(reason);
          yield bytes;
        }
      } finally { closed = true; }
    });
    const step = t.mock.method(work, "step");
    const comparison = equalText({ document: original, start: 0, end: original.size }, "old", 2, work);
    if (stop === "cancel") await assert.rejects(comparison, error => error === reason);
    else await assert.rejects(comparison, { message: "maxWork limit exceeded" });
    assert.equal(blocks, 1);
    assert.ok(step.mock.callCount() <= 4097);
    assert.equal(closed, true);
  } finally { await original.close(); loading.close(); work.close(); }
  assert.deepEqual(await readFuseDirectory(fs, "/work"), []);
});
