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

for (const match of [false, true]) test(`relaxed multiline ${match ? "matches" : "misses"} read bounded blocks`, async t => {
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
    await patch.load(toByteSource("*** Begin Patch\n*** Update File: input\n@@\n a\n-old\n+new\n*** End Patch\n"));
    const [file] = await parseDocument(patch, work, metadata);
    const line = t.mock.method(original, "line");
    const read = t.mock.method(original.data, "read");
    if (match) {
      result = await storedContents(file!, original, work);
      assert.equal(new TextDecoder().decode(await collectBytes(result!.range(0, result!.size), {})), prefix + "new\n");
    } else {
      await assert.rejects(storedContents(file!, original, work), { message: "expected context not found: input" });
    }
    assert.ok(line.mock.callCount() <= 16, `read ${line.mock.callCount()} candidate line records`);
    assert.ok(read.mock.callCount() <= 24, `read ${read.mock.callCount()} data blocks`);
    assert.ok(read.mock.calls.every(call => call.arguments[1] <= 16384));
    assert.equal(new TextDecoder().decode(await collectBytes(original.range(0, original.size), {})), input);
  } finally { await result?.close(); await metadata.close(); await original.close(); await patch.close(); work.close(); }
  assert.deepEqual(await readFuseDirectory(fs, "/work"), []);
});

const cases = [
  { lines: ["‘old’—", "tail", " 'old'-", "tail", "'old'- ", "tail", "'old'-", "tail"], key: "'old'-", selected: 6 },
  { lines: ["‘old’—", "tail", " 'old'-", "tail", "'old'- ", "tail", "'old'-\t", "tail"], key: "'old'-", selected: 4 },
  { lines: ["‘old’—", "tail", " 'old'-", "tail", "\t'old'- ", "tail"], key: "'old'-", selected: 2 },
  { lines: ["‘old’—", "tail", "’old’−", "tail"], key: "'old'-", selected: 0 },
  { lines: ["\ufeffold", "tail", "old ", "tail"], key: "old", selected: 2 },
  { lines: ["old ", "tail", "\ufeffold ", "tail"], key: "\ufeffold", selected: 2 },
  { lines: ["\u0085old\u0085", "tail", "old\t", "tail"], key: "old", selected: 2 },
  { lines: ["👩‍💻 漢\u00a0", "tail", "👩‍💻 漢\t", "tail"], key: "👩‍💻 漢", selected: 0 },
  { lines: ["x".repeat(4096), "old ", "tail"], key: "old", selected: 1 },
  { lines: ["x".repeat(4097), "old ", "tail"], key: "old", selected: 1 },
  { lines: ["‘old’—", "tail", " ".repeat(20000) + "'old'-", "tail", "'old'- ", "tail"], key: "'old'-", selected: 4 },
  { lines: ["‘old’—", "tail", " ".repeat(20000) + "'old'-", "tail"], key: "'old'-", selected: 2 },
  { lines: ["x".repeat(4094) + " ", "tail"], key: "x".repeat(4094), selected: 0 },
];
for (const ending of ["\n", "\r\n", "\r"]) for (const terminated of [false, true]) test(`relaxed multiline priority and ties: ${JSON.stringify(ending)}, terminated=${terminated}`, async () => {
  for (const { lines, key, selected } of cases) {
    // Ignore a better match before the named anchor, and retain context bytes.
    const prefix = key + ending + "tail" + ending + "anchor" + ending;
    const input = prefix + lines.join(ending) + (terminated ? ending : "");
    const output = [...lines]; output[selected] = "new";
    const fs = await fixture({ input });
    const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(),
      stdin: `*** Begin Patch\n*** Update File: input\n@@ anchor\n-${key}\n+new\n tail\n*** End Patch\n` });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(new TextDecoder("utf-8", { ignoreBOM: true }).decode(await readFuseFile(fs, "/work/input")), prefix + output.join(ending) + ending);
  }
});

for (const boundary of ["CRLF", "UTF8", "text"]) test(`relaxed multiline carries ${boundary} across blocks`, async () => {
  const prefix = "anchor\n" + "x\n".repeat(8191) + (boundary === "CRLF" ? "x\r\n" : boundary === "UTF8" ? "😀 " : "old");
  const key = boundary === "UTF8" ? "😀 old" : "old";
  const input = prefix + (boundary === "text" ? " \n" : "old \n") + "tail";
  const fs = await fixture({ input });
  const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(),
    stdin: `*** Begin Patch\n*** Update File: input\n@@ anchor\n-${key}\n+new\n tail\n*** End Patch\n` });
  assert.equal(result.exitCode, 0, result.stderr);
  const retained = "anchor\n" + "x\n".repeat(8191) + (boundary === "CRLF" ? "x\r\n" : "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input")), retained + "new\ntail\n");
});

for (const key of ["a", "'a'-", ""]) test(`relaxed multiline retains overlapping candidates: ${JSON.stringify(key)}`, async () => {
  const value = key === "'a'-" ? "‘a’—" : key + " ";
  const input = [value, value, value, "tail "].join("\n");
  const fs = await fixture({ input });
  const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(),
    stdin: `*** Begin Patch\n*** Update File: input\n@@\n ${key}\n ${key}\n-tail\n+new\n*** End Patch\n` });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input")), `${value}\n${value}\n${value}\nnew\n`);
});

for (const pass of [2, 3, 4]) for (const block of [0, 1, 3]) test(`relaxed multiline aborts in scan ${pass}, block ${block}`, async t => {
  const input = "a\n".repeat(32768);
  const fs = await fixture({ input });
  const entries = await readFuseDirectory(fs, "/work");
  const controller = new AbortController();
  const reason = new Error("cancel relaxed multiline scan");
  const range = IndexedDocument.prototype.range;
  let scans = 0, blocks = 0;
  t.mock.method(IndexedDocument.prototype, "range", async function* (this: IndexedDocument, start: number, end: number) {
    const fallback = this.size === input.length && ++scans === pass;
    for await (const bytes of range.call(this, start, end)) {
      if (fallback && blocks++ === block) controller.abort(reason);
      yield bytes;
    }
  });
  await assert.rejects(async () => createApplyPatchCommands()[0]!.execute({
    command: "apply_patch", args: [], cwd: "/work", env: {}, fs, signal: controller.signal,
    stdin: toByteSource("*** Begin Patch\n*** Update File: input\n@@\n a\n-absent\n+new\n*** End Patch\n"),
    stdout: { async write() { assert.fail("unexpected output"); } }, stderr: { async write() { assert.fail("unexpected diagnostic"); } },
  }), error => error === reason);
  assert.equal(scans, pass);
  assert.equal(blocks, block + 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input")), input);
  assert.deepEqual(await readFuseDirectory(fs, "/work"), entries);
});
