import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { stringsCommands } from "../../src/commands/strings/index.js";

test("published strings expands response arguments and redirects information through the shell", async t => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(stringsCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/args", new TextEncoder().encode("-H"));
  const help = await shell.exec("strings @/args > /help");
  assert.equal(help.exitCode, 0, help.stderr);
  assert.equal(help.stdout, "");
  assert.equal(help.stderr, "");
  const text = new TextDecoder().decode(await readFuseFile(fs, "/help"));
  assert.ok(text.startsWith("Usage: strings "), text);
  assert.ok(text.includes("@FILE"));
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/args")), "-H");

  const scan = await shell.exec("strings -n 4", { stdin: "\0hello\0abc\0" });
  assert.equal(scan.exitCode, 0, scan.stderr);
  assert.equal(scan.stdout, "hello\n");
  assert.equal(scan.stderr, "");
});
