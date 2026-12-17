import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseDirectory, readFuseFile, resolveFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { spongeCommands } from "../../src/commands/sponge/index.js";

test("published sponge spills through the shell filesystem after its resident cache fills", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/output", new TextEncoder().encode("OLD"));
  const directory = await resolveFusePath(fs, "/scratch");
  const createAnonymous = fs.createAnonymous!;
  let opened = 0;
  fs.createAnonymous = async (parent, mode, options) => {
    assert.equal(parent, directory.ino);
    opened++;
    return createAnonymous(parent, mode, options);
  };
  const shell = new Shell({ fs, cwd: "/", limits: { maxMemoryBytes: 131072 } }).use(spongeCommands());
  try {
    const small = await shell.exec("TMPDIR=/missing sponge output", { stdin: "NEW" });
    assert.equal(small.exitCode, 0, small.stderr);
    assert.equal(opened, 0);
    const bytes = new Uint8Array(60000).fill(42);
    const invalid = await shell.exec("TMPDIR=/missing sponge output", { stdin: bytes });
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "NEW");
    const result = await shell.exec("TMPDIR=/scratch sponge output", { stdin: bytes });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/output"), bytes);
    assert.equal(opened, 1);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  } finally {
    await directory.forget();
    await shell.dispose();
    await fs.destroy();
  }
});
