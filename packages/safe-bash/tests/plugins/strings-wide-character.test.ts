import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { stringsCommands } from "../../src/commands/strings/index.js";

test("published strings finds unaligned wide text through shell files and stdin", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(stringsCommands());
  t.after(() => shell.dispose());
  const input = Uint8Array.from([255, 104, 0, 101, 0, 108, 0, 108, 0, 111, 0]);
  await writeFuseFile(fs, "/input", input);
  const file = await shell.exec("strings -e l -t d /input > /labels");
  assert.equal(file.exitCode, 0, file.stderr);
  assert.equal(file.stdout, "");
  assert.equal(file.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/labels")), "      1 hello\n");
  assert.deepEqual(await readFuseFile(fs, "/input"), input);

  const stdin = await shell.exec("strings -e L", {
    stdin: Uint8Array.from([255, 104, 0, 0, 0, 101, 0, 0, 0, 108, 0, 0, 0, 108, 0, 0, 0, 111, 0, 0, 0]),
  });
  assert.equal(stdin.exitCode, 0, stdin.stderr);
  assert.equal(stdin.stdout, "hello\n");
  assert.equal(stdin.stderr, "");
});
