import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { collectBytes, toByteSource } from "safe-bash-contracts";
import { IndexedDocument } from "safe-bash-diff-engine/document";
import { createApplyPatchCommand, createApplyPatchCommands } from "./index.js";
import { fixture, run } from "./helpers.test-support.js";
import { parse } from "./parser.js";
import { settings } from "./options.js";
import { Work } from "./shared.js";
import { storedContents } from "./stored-matcher.js";

for (const position of ["prefix", "tail"] as const) test(`unchanged ${position} reads scale with blocks, not short lines`, async t => {
  const retained = "x\r\n\r\ny\rz\n".repeat(2048);
  const input = position === "prefix" ? retained + "old\n" : "old\n" + retained;
  const fs = await fixture();
  const work = new Work({ command: "apply_patch", args: [], cwd: "/work", env: {}, fs,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} }, signal: new AbortController().signal }, settings({}));
  const original = new IndexedDocument(work);
  await original.load(toByteSource(input), "universal");
  const [file] = await parse(`*** Begin Patch\n*** Update File: input\n@@\n-old\n+new\n${position === "prefix" ? "*** End of File\n" : ""}*** End Patch\n`, work);
  const line = t.mock.method(original, "line");
  const read = original.data.read.bind(original.data);
  let iterators = 0;
  const reads = t.mock.method(original.data, "read", async (start: number, length: number) => {
    assert.ok(length <= 16384, "retained reads must stay bounded");
    const bytes = await read(start, length);
    const iterator = bytes[Symbol.iterator].bind(bytes);
    t.mock.method(bytes, Symbol.iterator, () => { iterators++; return iterator(); });
    return bytes;
  });
  const step = work.step.bind(work);
  let charged = 0;
  t.mock.method(work, "step", (amount = 1) => { charged += amount; step(amount); });
  let result: IndexedDocument | undefined;
  try {
    result = await storedContents(file!, original, work);
    assert.ok(result);
    assert.equal(iterators, 0, "retained spans must avoid per-byte iterator allocations");
    // Matching, replacement, and output indexing plus each retained non-separator byte once.
    assert.equal(charged, Buffer.byteLength(input) + 3 * 2048 + (position === "prefix" ? 18 : 17));
    assert.ok(line.mock.callCount() <= 8, `read ${line.mock.callCount()} line records`);
    assert.ok(reads.mock.callCount() <= Math.ceil(Buffer.byteLength(input) / 16384) + 8,
      `read ${reads.mock.callCount()} byte ranges`);
    const expected = position === "prefix" ? retained + "new\r\n" : "new\n" + retained;
    assert.equal(new TextDecoder().decode(await collectBytes(result.range(0, result.size), {})), expected);
  } finally { await result?.close(); await original.close(); work.close(); }
});

for (const boundary of ["CRLF", "UTF8"] as const) test(`multiple unchanged spans preserve mixed separators and ${boundary} split across blocks`, async () => {
  const span = "x".repeat(16382) + (boundary === "CRLF" ? "x\r\n" : "漢😀\r\n") + "\r漢\n😀\r";
  const input = span + "old\r\n" + span + "other\n" + span + "tail";
  const expected = span + "new\r\n" + span + "second\r\n" + span + "tail\r\nappend\r\n";
  const fs = await fixture({ input });
  const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(),
    stdin: "*** Begin Patch\n*** Update File: input\n@@\n-old\n+new\n@@\n-other\n+second\n@@\n+append\n*** End Patch\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(Buffer.from(await readFuseFile(fs, "/work/input")).equals(Buffer.from(expected)));
});

for (const limit of ["maxStagedBytes", "maxFileBytes", "maxWork"] as const) test(`unchanged spans respect finite ${limit} before publication`, async () => {
  const input = "old\n" + "x\r\n\r".repeat(8192);
  const expected = "new\n" + input.slice(4) + "append\n";
  for (const allowed of [false, true]) {
    const fs = await fixture({ input });
    const maximum = limit === "maxWork" ? allowed ? 1_000_000 : 50_000 : Buffer.byteLength(expected) - (allowed ? 0 : 1);
    const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands({ limits: { [limit]: maximum } }),
      stdin: "*** Begin Patch\n*** Update File: input\n@@\n-old\n+new\n@@\n+append\n*** End Patch\n" });
    assert.equal(result.exitCode, allowed ? 0 : 1, result.stderr);
    if (!allowed) { assert.ok(result.stderr.includes(limit)); assert.equal(result.stdout, ""); }
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input")), allowed ? expected : input);
    assert.equal((await readFuseDirectory(fs, "/work")).length, 1);
  }
});

for (const failure of ["write", "abort"] as const) test(`unchanged short-line spans roll back an interrupted ${failure}`, async () => {
  const input = "old\n" + "x\r\n\r".repeat(8192);
  const fs = await fixture({ input });
  const controller = new AbortController();
  const reason = new Error("interrupted span publication");
  let chunks = 0;
  const operation = Promise.resolve(createApplyPatchCommand().execute({
    command: "apply_patch", args: [], cwd: "/work", env: {}, signal: controller.signal,
    fs: { ...fs, async publish(parent, name, source, options) {
      return fs.publish!(parent, name, { async *[Symbol.asyncIterator]() {
        for await (const bytes of source) {
          assert.ok(bytes.length <= 16384);
          if (++chunks === 2) {
            if (failure === "write") throw reason;
            controller.abort(reason);
          }
          yield bytes;
        }
      } }, options);
    } },
    stdin: toByteSource("*** Begin Patch\n*** Update File: input\n@@\n-old\n+new\n*** End Patch\n"),
    stdout: { async write() { assert.fail("interrupted update must not report success"); } }, stderr: { async write() {} },
  }));
  await assert.rejects(operation, error => error === reason);
  assert.ok(chunks >= 2);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input")), input);
  assert.equal((await readFuseDirectory(fs, "/work")).length, 1);
});

test("empty-line spans check cancellation even without chargeable content", async t => {
  const fs = await fixture();
  const controller = new AbortController();
  const reason = new Error("cancel empty-line span");
  const work = new Work({ command: "apply_patch", args: [], cwd: "/work", env: {}, fs,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} }, signal: controller.signal }, settings({}));
  const original = new IndexedDocument(work);
  await original.load(toByteSource("\r\n".repeat(8193) + "old\n"), "universal");
  const [file] = await parse("*** Begin Patch\n*** Update File: input\n@@\n-old\n+new\n*** End of File\n*** End Patch\n", work);
  const read = original.data.read.bind(original.data);
  let cancelled = false;
  t.mock.method(original.data, "read", async (start: number, length: number) => {
    const bytes = await read(start, length);
    if (length === 16384) {
      assert.ok(bytes.every(byte => byte === 10 || byte === 13));
      cancelled = true;
      controller.abort(reason);
    }
    return bytes;
  });
  try {
    await assert.rejects(storedContents(file!, original, work), error => error === reason);
    assert.ok(cancelled);
  } finally { await original.close(); work.close(); }
  assert.deepEqual(await readFuseDirectory(fs, "/work"), []);
});
