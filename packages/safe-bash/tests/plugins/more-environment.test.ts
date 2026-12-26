import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, moreCommands } from "../../src/index.js";

test("more applies environment defaults through its published engine", async t => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode("skip\nmatch\n\n\ntail\n");
  await writeFuseFile(fs, "/input", input);
  const shell = new Shell({ fs }).use(moreCommands());
  t.after(() => shell.dispose());
  const selected = await shell.exec("MORE='-s +2' more /input");
  assert.equal(selected.stdout, "::::::::::::::\n/input\n::::::::::::::\nmatch\n\ntail\n");
  assert.equal(selected.stderr, "");
  assert.equal(selected.exitCode, 0);
  const overridden = await shell.exec("MORE='+2' more +/tail /input");
  assert.equal(overridden.stdout, "::::::::::::::\n/input\n::::::::::::::\ntail\n");
  assert.equal(overridden.stderr, "");
  assert.equal(overridden.exitCode, 0);
  const rejected = await shell.exec("MORE='--lines=65536' more /input");
  assert.equal(rejected.stdout, "");
  assert.equal(rejected.stderr, "more: numeric value required after --lines\n");
  assert.equal(rejected.exitCode, 1);
  assert.deepEqual(await readFuseFile(fs, "/input"), input);
});
