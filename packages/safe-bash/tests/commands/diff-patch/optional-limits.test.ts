import { readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { Budget } from "../../../src/commands/diff-patch/shared.js";
import { decodeHeaderPath, safeTarget } from "../../../src/commands/diff-patch/patch-path.js";
import { unwrapPatch } from "../../../src/commands/diff-patch/patch-envelope.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { toByteSource, type CommandContext } from "../../../src/contracts/index.js";
import { filesystem, run } from "./helpers.js";
import { Shell } from "../../../src/shell/index.js";
import { createDiffPatchCommands } from "../../../src/commands/diff-patch/index.js";
import { createApplyPatchCommand } from "../../../src/commands/apply-patch/index.js";

for (const [command, patch] of [
  ["diff /work/left /work/right", ""],
  ["patch /work/left", "--- left\n+++ left\n@@ -1 +1 @@\n-old\n+new\n"],
  ["apply_patch", "*** Begin Patch\n*** Update File: /work/left\n@@\n-old\n+new\n*** End Patch\n"],
] as const) test(`Shell maxInputBytes bounds ${command}`, async () => {
  const fs = await filesystem({ left: "old\n", right: "new\n" });
  const originalEntries = await readFuseDirectory(fs, "/work");
  const originalIdentity = (await statFusePath(fs, "/work/left", {followFinal:false})).ino;
  let targetBytes = 0;
  const core = fs;
  const target = await core.lookup((await core.lookup(core.root, Buffer.from("work"))).ino, Buffer.from("left"));
  const read = core.read;
  core.read = async (ino, fh, offset, size, options) => {
    const bytes = await read(ino, fh, offset, size, options);
    if (ino === target.ino) targetBytes += bytes.length;
    return bytes;
  };
  const shell = new Shell({ fs: core, cwd: "/work" });
  for (const definition of createDiffPatchCommands()) shell.register(definition);
  shell.register(createApplyPatchCommand());
  try {
    const limit = Buffer.byteLength(patch) + 7;
    const result = await shell.exec(command, { stdin: patch, limits: { maxInputBytes: limit } });
    if (command.startsWith("patch ")) {
      assert.equal(result.exitCode, 2);
      assert.equal(result.stderr, "patch: commit stopped; 0/1 files committed; failing operation may have side effects; path /work/left: input byte limit exceeded\n");
      assert.equal(targetBytes, 4, "the second retained read is rejected from its size before consuming payload");
    }
    else if (command.startsWith("diff ")) assert.equal(result.exitCode, 2);
    else assert.notEqual(result.exitCode, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/left")), "old\n");
    assert.equal((await statFusePath(fs, "/work/left", {followFinal:false})).ino, originalIdentity);
    assert.deepEqual(await readFuseDirectory(fs, "/work"), originalEntries);
    targetBytes = 0;
    const admitted = await shell.exec(command, { stdin: patch, limits: { maxInputBytes: limit + 1 } });
    assert.equal(admitted.exitCode, command.startsWith("diff ") ? 1 : 0, admitted.stderr);
    if (command.startsWith("patch ")) assert.equal(targetBytes, 8);
  } finally { await shell.dispose(); }
});

test("patch preserves Shell maxInputBytes failure while consuming stdin", async () => {
  const fs = await filesystem({ left: "old\n" });
  const entries = await readFuseDirectory(fs, "/work");
  const identity = (await statFusePath(fs, "/work/left", {followFinal:false})).ino;
  const shell = new Shell({ fs: fs, cwd: "/work" });
  for (const definition of createDiffPatchCommands()) shell.register(definition);
  try {
    const patch = "--- left\n+++ left\n@@ -1 +1 @@\n-old\n+new\n";
    await assert.rejects(shell.exec("patch /work/left", { stdin: patch, limits: { maxInputBytes: Buffer.byteLength(patch) - 1 } }), {
      name: "ShellLimitError", limit: "maxInputBytes",
    });
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/left")), "old\n");
    assert.equal((await statFusePath(fs, "/work/left", {followFinal:false})).ino, identity);
    assert.deepEqual(await readFuseDirectory(fs, "/work"), entries);
  } finally { await shell.dispose(); }
});

function context(): CommandContext {
  return { command: "diff", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write() {} } };
}

test("diff/patch omitted quotas are unlimited and explicit settings are independent", () => {
  const budget = new Budget(context(), { maxFiles: 1 });
  for (const [key, value] of Object.entries(budget.limits)) assert.equal(value, key === "maxFiles" ? 1 : Infinity, key);
  for (const key of Object.keys(budget.limits)) {
    assert.equal(new Budget(context(), { [key]: Infinity }).limits[key as keyof typeof budget.limits], Infinity);
  }
  assert.throws(() => new Budget(context(), { maxInputBytes: 0 }));
  budget.file();
  assert.throws(() => budget.file(), /file\/entry limit exceeded/);
});

test("diff handles more than the former line quota through native reads", async () => {
  const text = "a\n".repeat(50_001);
  for (const options of [{}, { maxFiles: 2 }, { maxLines: 10 }]) {
    const fs = await filesystem();
    await writeFuseFile(fs, "/left", Buffer.from(text + "a\n"));
    await writeFuseFile(fs, "/right", Buffer.from(text + "b\n"));
    const result = await run("diff", ["/left", "/right"], { fs, options });
    assert.equal(result.exitCode, options.maxLines ? 2 : 1, result.stderr);
  }
});

test("patch path and mail envelope have no secondary length quotas", async () => {
  const path = "a".repeat(16_385);
  assert.equal(decodeHeaderPath(`"${path}"`), path);
  assert.equal(safeTarget(path, 0), path);
  const patch = "--- old\n+++ new\n@@ -1 +1 @@\n-a\n+b\n";
  const mail = "Subject: change\n" + "X-Header: value\n".repeat(1025) + patch;
  assert.equal(await unwrapPatch(mail, new Budget(context(), {})), patch);
  const signature = "x\n".repeat(4097);
  assert.equal(await unwrapPatch(patch + "-- \n" + signature, new Budget(context(), {})), patch);
});
