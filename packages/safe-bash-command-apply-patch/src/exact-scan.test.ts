import assert from "node:assert/strict";
import test from "node:test";
import { collectBytes, toByteSource } from "safe-bash-contracts";
import { IndexedDocument } from "safe-bash-diff-engine/document";
import { readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { fixture, run } from "./helpers.test-support.js";
import { createApplyPatchCommands } from "./index.js";
import { PatchMetadata } from "./metadata.js";
import { settings } from "./options.js";
import { Work } from "./shared.js";
import { storedContents } from "./stored-matcher.js";
import { parseDocument } from "./stored-parser.js";

for (const abort of [false, true]) test(`short exact matching scans bounded blocks${abort ? " and observes cancellation" : ""}`, async t => {
  const fs = await fixture();
  const controller = new AbortController();
  const reason = new Error("cancel exact scan");
  const work = new Work({ command: "apply_patch", args: [], cwd: "/work", env: {}, fs,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} }, signal: controller.signal }, settings({}));
  const original = new IndexedDocument(work), patch = new IndexedDocument(work);
  const metadata = new PatchMetadata(patch, work);
  let result: IndexedDocument | undefined;
  try {
    const prefix = "x\n".repeat(16384);
    await original.load(toByteSource(prefix + "old\n"), "universal");
    await patch.load(toByteSource("*** Begin Patch\n*** Update File: input\n@@\n-old\n+new\n*** End Patch\n"));
    const [file] = await parseDocument(patch, work, metadata);
    const line = t.mock.method(original, "line");
    const read = original.data.read.bind(original.data);
    let blocks = 0;
    let iterators = 0;
    t.mock.method(original.data, "read", async (start: number, length: number) => {
      assert.ok(length <= 16384);
      const bytes = await read(start, length);
      const iterator = bytes[Symbol.iterator].bind(bytes);
      t.mock.method(bytes, Symbol.iterator, () => { iterators++; return iterator(); });
      if (length === 16384 && ++blocks === 2 && abort) controller.abort(reason);
      return bytes;
    });
    if (abort) {
      await assert.rejects(storedContents(file!, original, work), error => error === reason);
    } else {
      result = await storedContents(file!, original, work);
      assert.equal(new TextDecoder().decode(await collectBytes(result!.range(0, result!.size), {})), prefix + "new\n");
    }
    assert.ok(line.mock.callCount() <= 8, `read ${line.mock.callCount()} candidate line records`);
    assert.ok(blocks >= 2);
    assert.equal(iterators, 0, "block scanning must avoid per-byte iterator allocations");
  } finally { await result?.close(); await metadata.close(); await original.close(); await patch.close(); work.close(); }
  assert.deepEqual(await readFuseDirectory(fs, "/work"), []);
});

const cases = [
  { input: " old \nold\nold\n", edit: "-old\n+new", output: " old \nnew\nold\n" },
  { input: "prefix\rold\r\nold", edit: "-old\n+new", output: "prefix\rnew\rold\r" },
  { input: "oldx\nold", edit: "-old\n+new", output: "oldx\nnew\n" },
  { input: "x\n\n\n", edit: "-\n+new", output: "x\nnew\n\n" },
  { input: "x\n", edit: "-\n+new", output: "new\nx\n" },
  { input: "x\n old \n", edit: "-old\n+new", output: "x\nnew\n" },
  { input: "x\n‘old’—\n", edit: "-'old'-\n+new", output: "x\nnew\n" },
  { input: "old\nold\n", edit: "-old\n+new\n*** End of File", output: "old\nnew\n" },
  { input: "old\nold\n", edit: "-old\n+one\n@@\n-old\n+two", output: "one\ntwo\n" },
  { input: "old\nold", edit: "-old\n+one\n@@\n-old\n+two\n ", output: "one\ntwo\n" },
  { input: "anchor\nold\n", edit: "-old\n+new", anchor: "anchor", output: "anchor\nnew\n" },
];
for (const maxWork of [Infinity, 100000]) test(`exact scan preserves selection and fallback with maxWork=${maxWork}`, async () => {
  for (const { input, edit, anchor = "", output } of cases) {
    const fs = await fixture({ input });
    const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands({ limits: { maxWork } }),
      stdin: `*** Begin Patch\n*** Update File: input\n@@${anchor ? " " + anchor : ""}\n${edit}\n*** End Patch\n` });
    assert.equal(result.exitCode, 0, JSON.stringify({ input, edit, stderr: result.stderr }));
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input")), output, JSON.stringify({ input, edit }));
  }
});

for (const boundary of ["CRLF", "UTF8"] as const) test(`exact matching carries ${boundary} across storage blocks`, async () => {
  const prefix = boundary === "CRLF" ? "x".repeat(16383) + "\r\n" : "x".repeat(16382) + "\n";
  const input = prefix + "😀漢\r\n\rnext";
  const fs = await fixture({ input });
  const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(),
    stdin: "*** Begin Patch\n*** Update File: input\n@@\n-😀漢\n+new\n@@\n-\n+blank\n*** End Patch\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  const ending = boundary === "CRLF" ? "\r\n" : "\n";
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input")), prefix + `new${ending}blank${ending}next${ending}`);
});
