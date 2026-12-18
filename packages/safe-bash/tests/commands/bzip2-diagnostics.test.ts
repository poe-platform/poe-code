import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { bzip2Commands } from "../../src/commands/bzip2/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled bzip2 preserves help and recovery guidance through stderr redirection", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(bzip2Commands());
  t.after(() => shell.dispose());
  const help = await shell.exec("bzip2 --help 2>/help");
  assert.equal(help.exitCode, 0, help.stderr);
  assert.equal(help.stdout, "");
  assert.equal(help.stderr, "");
  const usage = new TextDecoder().decode(await readFuseFile(fs, "/help"));
  for (const text of ["-s, --small", "-q, --quiet", "BZIP2", "BZIP"])
    assert.ok(usage.includes(text), usage);

  const damaged = await shell.exec("bzip2 -t 2>/diagnostic", { stdin: "plain" });
  assert.equal(damaged.exitCode, 2, damaged.stderr);
  assert.equal(damaged.stdout, "");
  assert.equal(damaged.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/diagnostic")),
    "bzip2: (stdin): bad magic number (file not created by bzip2)\n\n" +
    "You can use the `bzip2recover' program to attempt to recover\n" +
    "data from undamaged sections of corrupted files.\n\n");

  const valid = await shell.exec("bzip2 -c | bzcat", { stdin: "payload" });
  assert.equal(valid.exitCode, 0, valid.stderr);
  assert.equal(valid.stdout, "payload");
  assert.equal(valid.stderr, "");
});
