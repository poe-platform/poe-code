import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { openFuseFile, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ddCommands } from "../../src/commands/dd/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled dd applies retained filesystem flags and preserves guarded output", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ddCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const bytes = new TextEncoder().encode("abcd");
  await writeFuseFile(fs, "/input", bytes);
  const input = await openFuseFile(fs, "/input", { flag: "r" });
  try {
    await fs.setattr!(input.ino, { atimeNs: 1n }, input.fh);
    const result = await shell.exec("dd if=/input of=/output iflag=noatime,sync oflag=nocache,nonblock status=none");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal((await fs.getattr(input.ino, input.fh)).atimeNs, 1n);
    assert.deepEqual(await readFuseFile(fs, "/output"), bytes);
    await fs.link!(input.ino, fs.root, new TextEncoder().encode("alias"));
    const guarded = await shell.exec("dd if=/output of=/input oflag=nolinks status=none");
    assert.equal(guarded.exitCode, 1);
    assert.match(guarded.stderr, /Too many links/);
    assert.deepEqual(await readFuseFile(fs, "/input"), bytes);
    assert.equal((await shell.exec("dd if=/ iflag=directory count=0 status=none")).exitCode, 0);
  } finally { await input.release(); }
});
