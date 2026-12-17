import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, symlinkFusePath, statFusePath } from "@poe-code/safe-fs";
import { FsError } from "safe-bash-contracts";
import { run, wrapped } from "./fixtures.js";
import { evalSyncTruncate } from "./sync.js";

// GNU coreutils 9.7: each operand observes the preceding operand's resize.
for (const [size, operands, expected] of [
  ["+1", ["/file", "/file"], "abcde\0\0"],
  ["-1", ["/file", "/file"], "abc"],
  ["+1", ["/file", "/alias"], "abcde\0\0"],
  ["-1", ["/alias", "/file"], "abc"],
  ["+1", ["/file"], "abcde\0"],
  ["3", ["/file", "/alias"], "abc"],
] as const) {
  test(`truncate applies ${size} sequentially to ${operands.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", new TextEncoder().encode("abcde"));
    await symlinkFusePath(fs, "/file", "/alias");
    assert.deepEqual(await run([`-s${size}`, ...operands], fs), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/file")), expected);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/alias")), expected);
  });
}

test("truncate snapshots the reference size before resizing repeated operands", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new TextEncoder().encode("abcde"));
  assert.deepEqual(await run(["-r/file", "-s+1", "/file", "/file"], fs), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/file")), "abcde\0");
});

test("declined sync truncate falls back once and reports denied operands", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new TextEncoder().encode("hello"));
  await writeFuseFile(fs, "/denied", new TextEncoder().encode("denied"));
  const denied = (await statFusePath(fs, "/denied")).ino;
  const host = wrapped(fs, { async open(ino, ...args) {
    if ((await fs.getattr(ino)).ino === denied) throw new FsError("EACCES");
    return fs.open(ino, ...args);
  } });
  const args = ["-c", "-s+1", "/file", "/denied"];
  assert.equal(evalSyncTruncate(args, () => { assert.fail("must decline before reading"); },
    () => { assert.fail("must decline before writing"); }), undefined);
  assert.deepEqual(await run(args, host), {
    exitCode: 1, stdout: "", stderr: "truncate: cannot open '/denied' for writing: Permission denied\n",
  });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/file")), "hello\0");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/denied")), "denied");
});
