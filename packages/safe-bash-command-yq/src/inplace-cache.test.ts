import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { createCommandArguments } from "safe-bash-contracts";
import { InPlaceOutput } from "./inplace.js";
import { NativeWork, limitsFor } from "./native-work.js";

test("in-place output inherits the shared byte budget and spills only beyond it", async t => {
  const memory = createMemoryFuseFileSystem();
  const fs = { ...memory, createAnonymous: memory.createAnonymous! };
  const open = t.mock.method(fs, "createAnonymous");
  const readers = t.mock.method(fs, "open");
  const release = t.mock.method(fs, "release");
  const work = new NativeWork({
    command: "yq", ...createCommandArguments([]), fs, cwd: "/", env: {},
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write() { assert.fail("unexpected stderr"); } },
  }, limitsFor());
  const output = new InPlaceOutput(work);
  try {
    // PagedStorage reserves eight bytes for its absent-pointer sentinel.
    const text = "x".repeat(defaultStorageCacheBytes - 8);
    await output.append(text);
    assert.equal(open.mock.callCount(), 0);
    await output.append("é😀");
    assert.equal(open.mock.callCount(), 1);
    const decoder = new TextDecoder();
    let actual = "";
    for await (const bytes of output.bytes()) {
      assert.ok(bytes.length <= 16384);
      actual += decoder.decode(bytes, { stream: true });
    }
    actual += decoder.decode();
    assert.equal(actual, text + "é😀");
  } finally { await work.close(); }
  assert.equal(release.mock.callCount(), open.mock.callCount() + readers.mock.callCount());
  await fs.destroy();
});
