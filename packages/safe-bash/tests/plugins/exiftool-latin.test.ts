import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool preserves Latin1 bytes directly, redirected and in substitutions", async t => {
  const fs = createMemoryFuseFileSystem();
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000f695458745469746c650000000000636166c3a9596630080000000b49444154789c6360000200000500017a5eab3f0000000049454e44ae426082", "hex");
  await writeFuseFile(fs, "/a.png", png);
  const shell = new Shell({ fs }).use(exiftoolCommands()).use(printfCommands());
  t.after(() => shell.dispose());
  for (const script of [
    "exiftool -L -s3 -Title a.png",
    'value=$(exiftool -latin -s3 -Title a.png); printf "%s\\n" "$value"',
  ]) {
    const result = await shell.exec(script);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), "636166e90a");
    assert.equal(result.stderr, "");
  }
  const redirected = await shell.exec("exiftool -L -s3 -Title a.png > title.txt");
  assert.equal(redirected.exitCode, 0, redirected.stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/title.txt")).toString("hex"), "636166e90a");
  const json = await shell.exec("exiftool -L -j -Title a.png");
  assert.equal(json.exitCode, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout), [{ SourceFile: "a.png", Title: "café" }]);
  assert.deepEqual(await readFuseFile(fs, "/a.png"), new Uint8Array(png));
});
