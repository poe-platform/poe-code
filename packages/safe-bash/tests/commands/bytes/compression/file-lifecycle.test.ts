import { mkdirFusePath, readFuseDirectory, readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { run, wrap } from "./helpers.js";
import { FsError, type InvocationCleanup } from "../../../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { Shell } from "../../../../src/shell/shell.js";
import { agentCommands } from "../../../../src/index.js";

test("gzip and gunzip preserve source permissions, including with -k", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  try {
    const result = await shell.exec("echo x > a; chmod 644 a; gzip a; stat -c %a a.gz; gunzip a.gz; stat -c %a a; chmod 755 a; gzip -k a; stat -c %a a.gz");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "644\n644\n755\n");
    assert.equal((await statFusePath(fs, "/work/a")).mode! & 0o777, 0o755);
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/a")).toString(), "x\n");
  } finally { await shell.dispose(); }
});

test("gzip preserves read-only source permissions after writing output", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("hello\n"));
  await setattrFusePath(fs, "/input", {mode:0o444});
  const result = await run("gzip", ["-k", "input"], undefined, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await statFusePath(fs, "/input.gz")).mode! & 0o777, 0o444);
});

test("gzip retains input when native publication rejects requested permissions", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/input", Buffer.from("hello\n"));
  const fs = wrap(memory, { async publish(_parent, _name, _source, options) {
    assert.equal(options.mode, 0o644);
    throw new FsError("EPERM");
  } });
  assert.notEqual((await run("gzip", ["input"], undefined, { fs })).exitCode, 0);
  assert.deepEqual((await readFuseDirectory(memory, "/")).map(entry => Buffer.from(entry.name).toString()), ["input"]);
});

for (const command of ["bzip2", "xz", "zstd"]) {
  test(`${command}: registers cleanup before native publication`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/input", Buffer.from("hello\n"));
    const cleanups: InvocationCleanup[] = [];
    let registered = 0;
    const fs = wrap(memory, { async publish(...args) { registered = cleanups.length; return memory.publish!(...args); } });
    const result = await run(command, ["-k", "input"], undefined, { fs, registerCleanup: cleanup => { cleanups.push(cleanup); } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(registered > 0);
    await Promise.all(cleanups.map(cleanup => cleanup()));
  });

  test(`${command}: unsupported publication refuses before exposing bytes`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/input", Buffer.from("hello\n"));
    const fs = wrap(memory, { publish: undefined, async read() { assert.fail("source consumed"); } });
    const result = await run(command, ["input"], undefined, { fs });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /ENOTSUP/);
    assert.deepEqual((await readFuseDirectory(memory, "/")).map(entry => Buffer.from(entry.name).toString()), ["input"]);
  });
}
