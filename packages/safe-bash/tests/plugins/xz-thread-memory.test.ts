import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, xzCommands } from "../../src/index.js";

test("XZ thread requests preserve pipeline output and command-substitution memory limits", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/data", new TextEncoder().encode("threadless xz\n"));
  const shell = new Shell({ fs }).use(xzCommands());
  try {
    const pipeline = await shell.exec("xz -0cT2 -M16MiB /data | xz -dcT0 --memlimit-mt-decompress=1");
    assert.equal(pipeline.exitCode, 0, pipeline.stderr);
    assert.equal(pipeline.stdout, "threadless xz\n");
    assert.equal(pipeline.stderr, "");
    const encoded = await shell.exec("xz -0kT2 /data");
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    const limited = await shell.exec("value=$(xz -dcT2 -M1KiB /data.xz)");
    assert.equal(limited.exitCode, 1);
    assert.equal(limited.stdout, "");
    assert.match(limited.stderr, /memory limit/);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/data")), "threadless xz\n");
  } finally { await shell.dispose(); }
});
