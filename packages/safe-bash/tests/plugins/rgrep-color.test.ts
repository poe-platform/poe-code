import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { rgrepCommands } from "../../src/commands/rgrep/index.js";

test("bundled rgrep honors GREP_COLORS in captured and redirected output", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/src");
  const input = new TextEncoder().encode("needle here\nother\n");
  await writeFuseFile(fs, "/src/input", input);
  const shell = new Shell({ fs, env: { LC_ALL: "C" } }).use(rgrepCommands());
  t.after(() => shell.dispose());
  const colored = await shell.exec("GREP_COLORS='mt=32:fn=:se=:ne' rgrep --color=always needle /src > /matches");
  assert.deepEqual({ code: colored.exitCode, stdout: colored.stdout, stderr: colored.stderr }, {
    code: 0, stdout: "", stderr: "",
  });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/matches")),
    "/src/input:\x1b[32mneedle\x1b[m here\n");
  const plain = await shell.exec("GREP_COLORS='mt=32:ne' rgrep --color=auto needle /src");
  assert.deepEqual({ code: plain.exitCode, stdout: plain.stdout, stderr: plain.stderr }, {
    code: 0, stdout: "/src/input:needle here\n", stderr: "",
  });
  assert.deepEqual(await readFuseFile(fs, "/src/input"), input);
});
