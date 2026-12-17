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

for (const match of [false, true]) test(`relaxed single-line ${match ? "matches" : "misses"} read bounded blocks`, async t => {
  const fs = await fixture();
  const work = new Work({ command: "apply_patch", args: [], cwd: "/work", env: {}, fs,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} }, signal: new AbortController().signal }, settings({}));
  const original = new IndexedDocument(work), patch = new IndexedDocument(work);
  const metadata = new PatchMetadata(patch, work);
  let result: IndexedDocument | undefined;
  try {
    const prefix = "a\n".repeat(8192);
    const input = prefix + (match ? " old \n" : "");
    await original.load(toByteSource(input), "universal");
    await patch.load(toByteSource("*** Begin Patch\n*** Update File: input\n@@\n-old\n+new\n*** End Patch\n"));
    const [file] = await parseDocument(patch, work, metadata);
    const line = t.mock.method(original, "line");
    const read = t.mock.method(original.data, "read");
    if (match) {
      result = await storedContents(file!, original, work);
      assert.equal(new TextDecoder("utf-8", { ignoreBOM: true }).decode(await collectBytes(result!.range(0, result!.size), {})), prefix + "new\n");
    } else {
      await assert.rejects(storedContents(file!, original, work), { message: "expected context not found: input" });
    }
    assert.ok(line.mock.callCount() <= 12, `read ${line.mock.callCount()} candidate line records`);
    assert.ok(read.mock.callCount() <= 20, `read ${read.mock.callCount()} data blocks`);
    assert.ok(read.mock.calls.every(call => call.arguments[1] <= 16384));
    assert.equal(new TextDecoder("utf-8", { ignoreBOM: true }).decode(await collectBytes(original.range(0, original.size), {})), input);
  } finally { await result?.close(); await metadata.close(); await original.close(); await patch.close(); work.close(); }
  assert.deepEqual(await readFuseDirectory(fs, "/work"), []);
});

for (const anchor of [false, true]) for (const block of [0, 1, 3]) test(`relaxed ${anchor ? "anchor" : "context"} scan aborts in block ${block}`, async t => {
  const fs = await fixture({ input: "a\n".repeat(32768) });
  const entries = await readFuseDirectory(fs, "/work");
  const controller = new AbortController();
  const reason = new Error("cancel relaxed scan");
  const range = IndexedDocument.prototype.range;
  let scans = 0, blocks = 0;
  t.mock.method(IndexedDocument.prototype, "range", async function* (this: IndexedDocument, start: number, end: number) {
    const fallback = this.size === 65536 && ++scans === 2;
    for await (const bytes of range.call(this, start, end)) {
      if (fallback && blocks++ === block) controller.abort(reason);
      yield bytes;
    }
  });
  await assert.rejects(async () => createApplyPatchCommands()[0]!.execute({
    command: "apply_patch", args: [], cwd: "/work", env: {}, fs, signal: controller.signal,
    stdin: toByteSource(`*** Begin Patch\n*** Update File: input\n@@${anchor ? " absent" : ""}\n-absent\n+new\n*** End Patch\n`),
    stdout: { async write() { assert.fail("unexpected output"); } }, stderr: { async write() { assert.fail("unexpected diagnostic"); } },
  }), error => error === reason);
  assert.equal(scans, 2);
  assert.equal(blocks, block + 1);
  assert.equal(new TextDecoder("utf-8", { ignoreBOM: true }).decode(await readFuseFile(fs, "/work/input")), "a\n".repeat(32768));
  assert.deepEqual(await readFuseDirectory(fs, "/work"), entries);
});

const cases = [
  { lines: ["‘old’—", " 'old'-", "'old'- ", "'old'-"], key: "'old'-", selected: 3 },
  { lines: ["‘old’—", " 'old'-", "'old'- ", "'old'-\t"], key: "'old'-", selected: 2 },
  { lines: ["‘old’—", " 'old'-", "\t'old'- "], key: "'old'-", selected: 1 },
  { lines: ["‘old’—", "’old’−"], key: "'old'-", selected: 0 },
  { lines: ["\ufeffold", "old "], key: "old", selected: 1 },
  { lines: ["\ufeffold", "\ufeffold "], key: "\ufeffold", selected: 0 },
  { lines: ["\u0085old\u0085", "old\t"], key: "old", selected: 1 },
  { lines: ["", "\t", " "], key: "  ", selected: 0 },
  { lines: ["👩‍💻 漢\u00a0", "👩‍💻 漢\t"], key: "👩‍💻 漢", selected: 0 },
  { lines: ["x".repeat(4097), "old "], key: "old", selected: 1 },
  { lines: ["‘old’—", " ".repeat(20000) + "'old'-", "'old'- "], key: "'old'-", selected: 2 },
  { lines: ["‘old’—", " ".repeat(20000) + "'old'-"], key: "'old'-", selected: 1 },
];
for (const ending of ["\n", "\r\n", "\r"]) for (const terminated of [false, true]) test(`relaxed scan preserves priority and ties: ${JSON.stringify(ending)}, terminated=${terminated}`, async () => {
  for (const { lines, key, selected } of cases) {
    // An earlier eligible match must be ignored after the named anchor.
    const prefix = key + ending + "anchor" + ending;
    const input = prefix + lines.join(ending) + (terminated ? ending : "");
    const output = [...lines]; output[selected] = "new";
    const fs = await fixture({ input });
    const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(),
      stdin: `*** Begin Patch\n*** Update File: input\n@@ anchor\n-${key}\n+new\n*** End Patch\n` });
    assert.equal(result.exitCode, 0, JSON.stringify({ lines, key, stderr: result.stderr }));
    assert.equal(new TextDecoder("utf-8", { ignoreBOM: true }).decode(await readFuseFile(fs, "/work/input")), prefix + output.join(ending) + ending);
  }
});

for (const boundary of ["CRLF", "UTF8", "text"]) test(`relaxed scan carries ${boundary} across 16384-byte blocks after an anchor`, async () => {
  const prefix = "anchor\n" + "x\n".repeat(8191) + (boundary === "CRLF" ? "x\r\n" : boundary === "UTF8" ? "😀 " : "old");
  const key = boundary === "UTF8" ? "😀 old" : "old";
  const input = prefix + (boundary === "text" ? " \n" : "old \n");
  const fs = await fixture({ input });
  const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(),
    stdin: `*** Begin Patch\n*** Update File: input\n@@ anchor\n-${key}\n+new\n*** End Patch\n` });
  assert.equal(result.exitCode, 0, result.stderr);
  const retained = "anchor\n" + "x\n".repeat(8191) + (boundary === "CRLF" ? "x\r\n" : "");
  assert.equal(new TextDecoder("utf-8", { ignoreBOM: true }).decode(await readFuseFile(fs, "/work/input")), retained + "new\n");
});
