import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { grepCommands } from "../../src/commands/grep/index.js";

test("bundled grep preserves locale bytes through redirection", async t => {
  const fs = createMemoryFuseFileSystem();
  const bytes = Buffer.from("aGl0Cv9oaXQK", "base64");
  await writeFuseFile(fs, "/input", bytes);
  const shell = new Shell({ fs }).use(grepCommands());
  t.after(() => shell.dispose());
  for (const [locale, flags, expected] of [
    ["C", "", bytes],
    ["C", "-znbo", Buffer.from("MTowOmhpdAAxOjU6aGl0AA==", "base64")],
    ["C.UTF-8", "-znbo", Buffer.from("MTowOmhpdAAxOjU6aGl0AA==", "base64")],
  ] as const) {
    const result = await shell.exec(`LC_ALL=${locale} grep ${flags} hit /input > /matches`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/matches")), expected);
  }
});
