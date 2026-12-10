import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { run, wrap } from "./helpers.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";

for (const [command, suffix] of [["gzip", ".gz"], ["bzip2", ".bz2"], ["xz", ".xz"], ["zstd", ".zst"]]) {
  test(`${command}: atomic no-replace alone admits a new target`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/input", Buffer.from("hello\n"));
    let renamed = 0;
    const fs = wrap(memory, {
      async publish(parent, name, source, options) {
        renamed++;
        assert.equal(options.expected, null);
        return memory.publish!(parent, name, source, options);
      },
    });
    const result = await run(command!, ["-k", "input"], undefined, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(renamed, 1);
    assert.deepEqual((await readFuseDirectory(memory, "/")).map(entry => Buffer.from(entry.name).toString()).sort(), ["input", "input" + suffix]);
    if (command === "gzip") assert.equal(gunzipSync(await readFuseFile(memory, "/input.gz")).toString(), "hello\n");
  });

  test(`${command}: stdout does not require file-publication capabilities`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/input", Buffer.from("hello\n"));
    const fs = wrap(memory, { publish: undefined, async mkdir() { assert.fail("stdout cannot acquire output"); } });
    const result = await run(command!, ["-c", "input"], undefined, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(result.stdout.length > 0);
    assert.deepEqual((await readFuseDirectory(memory, "/")).map(entry => Buffer.from(entry.name).toString()), ["input"]);
  });
}
