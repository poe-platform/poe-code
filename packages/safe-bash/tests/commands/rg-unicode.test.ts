import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "safe-bash-contracts/filesystem";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { rgCommands } from "../../src/commands/rg/index.js";

test("bundled rg preserves Unicode classes and smart case", async t => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode("١2\nαβ\né\n\u00a0\n");
  await writeFuseFile(fs, "/input", input);
  const shell = new Shell({ fs }).use(rgCommands());
  t.after(() => shell.dispose());
  for (const [options, expected, exitCode] of [
    [String.raw`-o '\d+'`, "١2\n", 0],
    [String.raw`-o '\s+'`, "\u00a0\n", 0],
    [String.raw`-o '\p{greek}+'`, "αβ\n", 0],
    ["-S É", "", 1],
    ["-FS É", "", 1],
    ["-S é", "é\n", 0],
  ] as const) {
    const result = await shell.exec(`rg ${options} /input > /matches`);
    assert.equal(result.exitCode, exitCode, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/matches")), expected);
  }
  assert.deepEqual(await readFuseFile(fs, "/input"), input);
});
