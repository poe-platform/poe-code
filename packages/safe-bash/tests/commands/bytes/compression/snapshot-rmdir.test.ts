import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { run, wrap } from "./helpers.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";

for (const markerRemoval of [false, true]) test(`native publication does not depend on directory marker cleanup, markerRemoval=${markerRemoval}`, async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/input", Uint8Array.of(65, 10));
  let publications = 0;
  const fs = wrap(memory, {
    async mkdir() { assert.fail("compression must not acquire named staging directories"); },
    ...(markerRemoval ? { async rmdir() { assert.fail("compression must not remove directory markers"); } } : { rmdir: undefined }),
    async publish(...args) { publications++; return memory.publish!(...args); },
  });
  const result = await run("gzip", ["input"], undefined, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(publications, 1);
  assert.deepEqual((await readFuseDirectory(memory, "/")).map(({ name, type }) => ({ name: Buffer.from(name).toString(), type })), [{ name: "input.gz", type: "file" }]);
});

test("native publication cancellation preserves unrelated foreign entries", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/input", Uint8Array.of(65, 10));
  const controller = new AbortController();
  const fs = wrap(memory, { async publish(parent, name, source, options) {
    return memory.publish!(parent, name, { async *[Symbol.asyncIterator]() {
      for await (const chunk of source) {
        await writeFuseFile(memory, "/foreign", Uint8Array.of(70));
        controller.abort(false);
        yield chunk;
      }
    } }, options);
  } });
  await assert.rejects(run("gzip", ["input"], undefined, { fs, signal: controller.signal }), error => error === false);
  assert.deepEqual(await readFuseFile(memory, "/foreign"), Uint8Array.of(70));
  assert.deepEqual((await readFuseDirectory(memory, "/")).map(entry => Buffer.from(entry.name).toString()).sort(), ["foreign", "input"]);
});
