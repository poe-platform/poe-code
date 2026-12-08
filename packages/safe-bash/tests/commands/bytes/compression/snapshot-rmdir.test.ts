import assert from "node:assert/strict";
import test from "node:test";
import { run, wrap } from "./helpers.js";
import { createMemoryFileSystem } from "../../../../src/fs/memory/index.js";

for (const markerRemoval of [false, true]) test(`native publication does not depend on directory marker cleanup, markerRemoval=${markerRemoval}`, async () => {
  const memory = createMemoryFileSystem();
  await memory.writeFile("/input", Uint8Array.of(65, 10));
  let publications = 0;
  const fs = wrap(memory, {
    async mkdir() { assert.fail("compression must not acquire named staging directories"); },
    ...(markerRemoval ? { async rmdir() { assert.fail("compression must not remove directory markers"); } } : { rmdir: undefined }),
    async publish(...args) { publications++; return memory.fuse!.publish!(...args); },
  });
  const result = await run("gzip", ["input"], undefined, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(publications, 1);
  assert.deepEqual(await memory.readdir("/"), [{ name: "input.gz", type: "file" }]);
});

test("native publication cancellation preserves unrelated foreign entries", async () => {
  const memory = createMemoryFileSystem();
  await memory.writeFile("/input", Uint8Array.of(65, 10));
  const controller = new AbortController();
  const fs = wrap(memory, { async publish(parent, name, source, options) {
    return memory.fuse!.publish!(parent, name, { async *[Symbol.asyncIterator]() {
      for await (const chunk of source) {
        await memory.writeFile("/foreign", Uint8Array.of(70));
        controller.abort(false);
        yield chunk;
      }
    } }, options);
  } });
  await assert.rejects(run("gzip", ["input"], undefined, { fs, signal: controller.signal }), error => error === false);
  assert.deepEqual(await memory.readFile("/foreign"), Uint8Array.of(70));
  assert.deepEqual((await memory.readdir("/")).map(entry => entry.name).sort(), ["foreign", "input"]);
});
