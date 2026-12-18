import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "safe-bash-contracts/filesystem";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { rgCommands } from "../../src/commands/rg/index.js";

test("rg composes backreferences with patterns, Unicode folding, and lookaround", async t => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode("aa bb ab Éé Éa\n");
  await writeFuseFile(fs, "/input", input);
  const shell = new Shell({ fs }).use(rgCommands());
  t.after(() => shell.dispose());
  for (const [options, expected] of [
    [String.raw`-oP -e '(a)\1' -e '(b)\1'`, "aa\nbb\n"],
    [String.raw`-oiP '(é)\1'`, "Éé\n"],
    [String.raw`-oP '(a)(?=\1)'`, "a\n"],
  ]) {
    const result = await shell.exec(`rg ${options} /input > /matches`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/matches")), expected);
  }
  const missing = await shell.exec(String.raw`rg -P '(c)\1' /input`);
  assert.equal(missing.exitCode, 1);
  assert.equal(missing.stdout, "");
  assert.equal(missing.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/input"), input);
});
