import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createApplyPatchCommands } from "./index.js";
import { contents } from "./matcher.js";
import { parse } from "./parser.js";
import { settings } from "./options.js";
import { Work } from "./shared.js";
import { fixture, run } from "./helpers.test-support.js";

for (const [name, original, body, expected] of [
  ["untouched NUL", "a\0b\nold\n", "*** Update File: /f\n@@\n-old\n+new", "a\0b\nnew\n"],
  ["added NUL", undefined, "*** Add File: /f\n+x\0y", "x\0y\n"],
  ["NUL context and replacement", "a\0b\r\nold\n", "*** Update File: /f\n@@\n a\0b\n-old\n+x\0y", "a\0b\r\nx\0y\r\n"],
  ["NUL anchor", "a\0b\nold\n", "*** Update File: /f\n@@ a\0b\n-old\n+new", "a\0b\nnew\n"],
] as const) {
  const patch = `*** Begin Patch\n${body}\n*** End Patch\n`;
  test(`apply_patch preserves ${name}`, async () => {
    const fs = await fixture();
    if (original !== undefined) await writeFuseFile(fs, "/f", Buffer.from(original));
    const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(), stdin: patch });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/f"), new Uint8Array(Buffer.from(expected)));
  });
  test(`buffered parser and matcher preserve ${name}`, async () => {
    const work = new Work({ command: "apply_patch", args: [], cwd: "/", env: {}, fs: await fixture(),
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} }, signal: new AbortController().signal }, settings({}));
    try {
      const [file] = await parse(patch, work);
      assert.deepEqual(await contents(file!, original === undefined ? undefined : Buffer.from(original), work), new Uint8Array(Buffer.from(expected)));
    } finally { work.close(); }
  });
}

for (const body of [
  "*** Add File: f\0x\n+new",
  "*** Update File: f\0x\n@@\n-old\n+new",
  "*** Delete File: f\0x",
  "*** Update File: f\n*** Move to: dest\0x",
]) test(`NUL path is rejected before any mutation: ${JSON.stringify(body)}`, async () => {
  const fs = await fixture({ f: "old\n" });
  const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(),
    stdin: `*** Begin Patch\n*** Add File: added\n+new\n${body}\n*** End Patch\n` });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stderr, "apply_patch: control character in path\n");
  assert.equal(result.stdout, "");
  assert.deepEqual(await readFuseFile(fs, "/work/f"), new Uint8Array(Buffer.from("old\n")));
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString()), ["f"]);
});

test("invalid UTF-8 target with NUL is rejected before mutation", async () => {
  const original = new Uint8Array([255, 0, 10, 111, 108, 100, 10]);
  const fs = await fixture({ f: original });
  const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(),
    stdin: "*** Begin Patch\n*** Add File: added\n+new\n*** Update File: f\n@@\n-old\n+new\n*** End Patch\n" });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "apply_patch: invalid UTF-8\n");
  assert.equal(result.stdout, "");
  assert.deepEqual(await readFuseFile(fs, "/work/f"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString()), ["f"]);
});

for (const limit of ["maxPatchBytes", "maxFileBytes", "maxReadBytes", "maxStagedBytes", "maxWork"] as const) {
  test(`NUL text still respects ${limit}`, async () => {
    const original = "a\0b\nold\n";
    const fs = await fixture({ f: original });
    const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands({ limits: { [limit]: 7 } }),
      stdin: "*** Begin Patch\n*** Update File: f\n@@\n-old\n+x\0y\n*** End Patch\n" });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.deepEqual(await readFuseFile(fs, "/work/f"), new Uint8Array(Buffer.from(original)));
  });
}
