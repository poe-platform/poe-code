import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { lsCommands } from "../../src/commands/ls/index.js";

test("bundled ls resolves GNU option aliases and diagnoses invalid sorting", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new Uint8Array());
  const shell = new Shell({ fs, env: { LC_ALL: "C", TZ: "UTC" } }).use(lsCommands());
  t.after(() => shell.dispose());
  const listing = await shell.exec("ls --num --no-g --time-st=+fixed --col=never /file");
  assert.equal(listing.exitCode, 0, listing.stderr);
  assert.equal(listing.stderr, "");
  assert.equal(listing.stdout, "-rw-rw-rw- 1 0 0 fixed /file\n");
  const invalid = await shell.exec("ls --sor=invalid /file");
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  assert.ok(invalid.stderr.includes("invalid argument 'invalid' for '--sort'"), invalid.stderr);
  assert.ok(invalid.stderr.includes("'width'"), invalid.stderr);
});
