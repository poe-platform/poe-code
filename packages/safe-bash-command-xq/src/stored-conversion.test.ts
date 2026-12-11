import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments } from "safe-bash-contracts";
import { createXqCommand } from "./index.js";

for (const scenario of ["success", "cancel", "write", "early"] as const) test(`xq converts generated XML through caller-backed pages (${scenario})`, async t => {
  // Keep spill and cancellation coverage independent of the shared default.
  const allocate = PagedStorage.prototype.allocate;
  t.mock.method(PagedStorage.prototype, "allocate", function (this: PagedStorage, length: number) {
    Reflect.set(this, "maxPages", 2);
    const cache = Reflect.get(this, "cache");
    if (cache) Reflect.set(cache, "maxPages", 2);
    return allocate.call(this, length);
  });
  const fs = createMemoryFuseFileSystem(), encoder = new TextEncoder(), controller = new AbortController(), failure = new Error("conversion backing failed");
  const core = fs;
  let inputFinished = false;
  let opened = 0, closed = 0, written = 0, output = "";
  const injected = {
    ...core,
    async createAnonymous(...args: Parameters<NonNullable<typeof core.createAnonymous>>) {
      const created = await core.createAnonymous!(...args);
      opened++;
      return created;
    },
    async write(...args: Parameters<NonNullable<typeof core.write>>) {
      assert.ok(args[3].length <= 16384);
      written += args[3].length;
      if (inputFinished && (scenario === "cancel" || scenario === "write")) {
        if (scenario === "cancel") controller.abort(failure);
        throw failure;
      }
      return core.write!(...args);
    },
    async release(...args: Parameters<typeof core.release>) {
      closed++;
      await core.release(...args);
    }
  };
  const result = Promise.resolve(createXqCommand().execute({ command: "xq", ...createCommandArguments(scenario === "early" ? ["--stream", "halt"] : [".r.x | length"]), cwd: "/", env: {}, fs: injected,
    signal: controller.signal,
    stdin: { async *[Symbol.asyncIterator]() {
      try {
        yield encoder.encode("<r>"); const bytes = encoder.encode(`<x>${"a".repeat(16384)}</x>`);
        for (let index = 0; index < 80; index++) yield bytes;
        yield encoder.encode("</r>");
      } finally { inputFinished = true; }
    } }, stdout: { async write(bytes) { await Promise.resolve(); output += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { if (bytes.length) assert.fail(new TextDecoder().decode(bytes)); } },
  }));
  if (scenario === "success") { assert.equal((await result).exitCode, 0); assert.equal(output, "80\n"); }
  else if (scenario === "early") { assert.equal((await result).exitCode, 0); assert.equal(output, ""); }
  else { await assert.rejects(result, error => error === failure); assert.equal(output, ""); }
  assert.ok(written > 1024 * 1024, "XML conversion must spill into caller backing");
  assert.ok(opened >= 1 && opened <= 3, "only source, ancestry and document backing may be opened"); assert.equal(closed, opened);
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});
