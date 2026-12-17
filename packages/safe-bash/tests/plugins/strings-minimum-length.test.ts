import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { stringsCommands } from "../../src/commands/strings/index.js";

test("published strings parses base-zero minimum lengths through the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(stringsCommands());
  t.after(() => shell.dispose());
  const input = new TextEncoder().encode("eight888\0sixteen000000000\0");
  await writeFuseFile(fs, "/input", input);
  const file = await shell.exec("strings --bytes=010 /input > /labels");
  assert.equal(file.exitCode, 0, file.stderr);
  assert.equal(file.stdout, "");
  assert.equal(file.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/labels")), "eight888\nsixteen000000000\n");
  assert.deepEqual(await readFuseFile(fs, "/input"), input);

  const stdin = await shell.exec("strings -n 0x10", { stdin: input });
  assert.equal(stdin.exitCode, 0, stdin.stderr);
  assert.equal(stdin.stdout, "sixteen000000000\n");
  assert.equal(stdin.stderr, "");

  const invalid = await shell.exec("strings -n 4294967295 /input");
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  assert.equal(invalid.stderr, "strings: invalid number '4294967295'\n");
  assert.deepEqual(await readFuseFile(fs, "/input"), input);
});
