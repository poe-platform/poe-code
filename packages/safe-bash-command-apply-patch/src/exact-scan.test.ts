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

for (const mode of ["single-line", "multi-line", "named anchor"]) for (const abort of [false, true]) test(`${mode} exact matching scans bounded blocks${abort ? " and observes cancellation" : ""}`, async t => {
  const multiline = mode === "multi-line";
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
    const before = multiline ? "x\n" : "";
    const after = multiline ? "tail\n" : "";
    await original.load(toByteSource(prefix + "old\n" + after), "universal");
    await patch.load(toByteSource(`*** Begin Patch\n*** Update File: input\n@@${mode === "named anchor" ? " old" : ""}\n${before ? " " + before : ""}-old\n+new\n${after ? " " + after : ""}*** End Patch\n`));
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
      assert.equal(new TextDecoder().decode(await collectBytes(result!.range(0, result!.size), {})), prefix + "new\n" + after);
    }
    assert.ok(line.mock.callCount() <= 12, `read ${line.mock.callCount()} candidate line records`);
    assert.ok(blocks >= 2);
    assert.equal(iterators, 0, "block scanning must avoid per-byte iterator allocations");
  } finally { await result?.close(); await metadata.close(); await original.close(); await patch.close(); work.close(); }
  assert.deepEqual(await readFuseDirectory(fs, "/work"), []);
});

const cases = [
  { input: "x\nold\ntail\nold\ntail\n", edit: "-old\n+new\n tail", output: "x\nnew\ntail\nold\ntail\n" },
  { input: "old \ntail \nold\ntail\n", edit: "-old\n+new\n tail", output: "old \ntail \nnew\ntail\n" },
  { input: "old \ntail \n", edit: "-old\n+new\n tail", output: "new\ntail \n" },
  { input: " old\n tail\n", edit: "-old\n+new\n tail", output: "new\n tail\n" },
  { input: "‘old’—\n tail \n", edit: "-'old'-\n+new\n tail", output: "new\n tail \n" },
  { input: "xold\ntail\nold\ntail", edit: "-old\n+new\n tail", output: "xold\ntail\nnew\ntail\n" },
  { input: "old\ntail\nold\ntail", edit: "-old\n+new\n tail\n*** End of File", output: "old\ntail\nnew\ntail\n" },
  { input: "old\ntail\nanchor\rold\r\ntail", edit: "-old\n+new\n tail", anchor: "anchor", output: "old\ntail\nanchor\rnew\ntail\n" },
  { input: "old\ntail\n", edit: " old\n-tail\n+new", anchor: "old", output: "old\nnew\n" },
  { input: "a\na\na\nb\n", edit: " a\n a\n-b\n+new", output: "a\na\na\nnew\n" },
  { input: "x\n\n\ntail", edit: " \n-\n+new\n tail", output: "x\n\nnew\ntail\n" },
  { input: "old\ntail", edit: "-old\n+new\n tail\n ", output: "new\ntail\n" },
  { input: "old\ntail\nold\ntail\n", edit: "-old\n+one\n tail\n@@\n-old\n+two\n tail", output: "one\ntail\ntwo\ntail\n" },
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
  { input: "old \nold\n", edit: "-old\n+new", anchor: "old", output: "old \nnew\n" },
  { input: "old \n", edit: "-old\n+new", anchor: "old", output: "new\n" },
  { input: " old \n", edit: "-old\n+new", anchor: "old", output: "new\n" },
  { input: "‘old’—\n", edit: "-'old'-\n+new", anchor: "'old'-", output: "new\n" },
  { input: "anchor\nold\nanchor\nold\n", edit: "-old\n+one\n@@ anchor\n-old\n+two", anchor: "anchor", output: "anchor\none\nanchor\ntwo\n" },
  { input: "anchor\nold\nanchor\nold\n", edit: "@@ anchor\n-old\n+new", anchor: "anchor", output: "anchor\nold\nanchor\nnew\n" },
];
for (const maxWork of [Infinity, 100000]) test(`exact scan preserves selection and fallback with maxWork=${maxWork}`, async () => {
  const commands = createApplyPatchCommands({ limits: { maxWork } });
  for (const { input, edit, anchor = "", output } of cases) {
    const fs = await fixture({ input });
    const result = await run("apply_patch", [], { fs, commands,
      stdin: `*** Begin Patch\n*** Update File: input\n@@${anchor ? " " + anchor : ""}\n${edit}\n*** End Patch\n` });
    assert.equal(result.exitCode, 0, JSON.stringify({ input, edit, stderr: result.stderr }));
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input")), output, JSON.stringify({ input, edit }));
  }
});

for (const mode of ["single-line", "multi-line", "named anchor"]) for (const boundary of ["CRLF", "UTF8"] as const) test(`${mode} exact matching carries ${boundary} across storage blocks`, async () => {
  const multiline = mode === "multi-line";
  const prefix = boundary === "CRLF" ? "x".repeat(16383) + "\r\n" : "x".repeat(16382) + "\n";
  const input = prefix + "😀漢\r\n\rnext";
  const fs = await fixture({ input });
  const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(),
    stdin: `*** Begin Patch\n*** Update File: input\n@@${mode === "named anchor" ? " 😀漢" : ""}\n-😀漢\n+new\n${multiline ? "" : "@@\n"}-\n+blank\n${multiline ? " next\n" : ""}*** End Patch\n` });
  assert.equal(result.exitCode, 0, result.stderr);
  const ending = boundary === "CRLF" ? "\r\n" : "\n";
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input")), prefix + `new${ending}blank${ending}next${ending}`);
});

for (const length of [4092, 4093, 4096]) test(`multi-line context handles the byte cap: ${length}`, async () => {
  const line = "x".repeat(length);
  const fs = await fixture({ input: `prefix\n${line}\ny\n` });
  const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(),
    stdin: `*** Begin Patch\n*** Update File: input\n@@\n ${line}\n-y\n+new\n*** End Patch\n` });
  assert.deepEqual(result, { exitCode: 0, stdout: "Success. Updated the following files:\nM input\n", stderr: "" });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input")), `prefix\n${line}\nnew\n`);
});

test("multi-line exact misses preserve the context diagnostic and target", async () => {
  const input = "old\nwrong\n";
  for (const maxWork of [Infinity, 100000]) {
    const fs = await fixture({ input });
    const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands({ limits: { maxWork } }),
      stdin: "*** Begin Patch\n*** Update File: input\n@@\n-old\n+new\n tail\n*** End Patch\n" });
    assert.deepEqual(result, { exitCode: 1, stdout: "", stderr: "apply_patch: expected context not found: input\n" });
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input")), input);
  }
});

for (const length of [4096, 4097]) test(`named anchors handle the byte cap: ${length}`, async () => {
  const anchor = "x".repeat(length);
  const fs = await fixture({ input: `prefix\n${anchor}\nold\n` });
  const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(),
    stdin: `*** Begin Patch\n*** Update File: input\n@@ ${anchor}\n-old\n+new\n*** End Patch\n` });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input")), `prefix\n${anchor}\nnew\n`);
});

for (const maxWork of [Infinity, 100000, 50]) test(`named anchor failures preserve every target with maxWork=${maxWork}`, async () => {
  const fs = await fixture({ first: "old\n", input: "anchor\nold\n" });
  const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands({ limits: { maxWork } }),
    stdin: "*** Begin Patch\n*** Update File: first\n@@\n-old\n+new\n*** Update File: input\n@@ missing\n-old\n+new\n*** End Patch\n" });
  assert.deepEqual(result, { exitCode: 1, stdout: "", stderr: maxWork === 50
    ? "apply_patch: maxWork limit exceeded\n" : "apply_patch: context anchor not found: input\n" });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/first")), "old\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input")), "anchor\nold\n");
});
