import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { createCommandArguments } from "safe-bash-contracts";
import { retainInput } from "./retained-input.js";

test("retained input inherits the shared byte budget and spills only beyond it", async t => {
  const fs = createMemoryFuseFileSystem();
  const open = t.mock.fn(fs.createAnonymous!);
  fs.createAnonymous = open;
  const readers = t.mock.method(fs, "open");
  const release = t.mock.method(fs, "release");
  const payload = new Uint8Array(defaultStorageCacheBytes - 8).fill(37);
  let accounted = 0;
  const source = { async *[Symbol.asyncIterator]() {
    yield payload;
    assert.equal(open.mock.callCount(), 0, "the full shared budget remains resident");
    yield Uint8Array.of(42);
  } };
  const input = await retainInput(source, {
    command: "sqlite3", ...createCommandArguments([]), fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: source,
    stdout: { async write() {} }, stderr: { async write() {} }
  }, bytes => { accounted += bytes; });
  try {
    assert.equal(open.mock.callCount(), 1);
    assert.equal(accounted, payload.length + 1);
    assert.equal(input.size, accounted);
    for (let replay = 0; replay < 2; replay++) {
      const chunks = [];
      for await (const chunk of input.bytes()) {
        assert.ok(chunk.length <= 16384);
        chunks.push(chunk);
      }
      assert.deepEqual(Buffer.concat(chunks), Buffer.concat([payload, Uint8Array.of(42)]));
    }
  } finally { await input.close(); }
  assert.equal(release.mock.callCount(), open.mock.callCount() + readers.mock.callCount());
});
