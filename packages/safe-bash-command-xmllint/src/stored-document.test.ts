import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments } from "safe-bash-contracts";
import { createXmllintCommand } from "./index.js";

for (const args of [[], ["--recover", "--noout"], ["--recover"], ["--recover", "--nocdata"], ["--recover", "--xpath", "count(//x)"], ["--xpath", "concat(/r, /r)"], ["--nocdata"], ["--noblanks", "--xpath", "count(//x)"], ["--noblanks"], ["--encode", "UTF-16"], ["--xpath", "count(//x)"], ["--xpath", "//x[last()]"]])
for (const cancel of [false, true]) test(`XML formatting uses injected paged storage and retires it (${args.join(" ")}, cancel=${cancel})`, async t => {
  const allocate = PagedStorage.prototype.allocate;
  t.mock.method(PagedStorage.prototype, "allocate", function (this: PagedStorage, length: number) {
    Reflect.set(this, "maxPages", 2);
    const cache = Reflect.get(this, "cache");
    if (cache) Reflect.set(cache, "maxPages", 2);
    return allocate.call(this, length);
  });
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("sink stopped");
  const core = fs;
  let opened = 0, closed = 0, written = 0, output = 0, outstanding = 0;
  const injected = { ...core,
    async createAnonymous(...args: Parameters<NonNullable<typeof core.createAnonymous>>) {
      const created = await core.createAnonymous!(...args); opened++; return created;
    },
    async write(...args: Parameters<NonNullable<typeof core.write>>) {
      const bytes = args[3];
      assert.ok(bytes.byteLength <= 16384);
      outstanding += bytes.byteLength;
      assert.ok(outstanding <= 16384, "only one storage page may be awaiting write");
      try { await Promise.resolve(); written += bytes.byteLength; return await core.write!(...args); }
      finally { outstanding -= bytes.byteLength; }
    },
    async read(...args: Parameters<typeof core.read>) { assert.ok(args[3] <= 16384); return core.read(...args); },
    async release(...args: Parameters<typeof core.release>) { closed++; await core.release(...args); },
  };
  const payload = "a".repeat(16384), encoder = new TextEncoder();
  const records = args.includes("concat(/r, /r)") ? 20 : 80;
  const result = Promise.resolve(createXmllintCommand().execute({ command: "xmllint",
    ...createCommandArguments(args), cwd: "/", env: {}, fs: injected, signal: controller.signal,
    stdin: { async *[Symbol.asyncIterator]() {
      yield encoder.encode("<r>");
      const reused = encoder.encode(`<x>${payload}</x>`);
      for (let index = 0; index < records; index++) yield reused;
      if (!args.includes("--recover")) yield encoder.encode("</r>");
    } },
    stdout: { async write(bytes) {
      await Promise.resolve(); output += bytes.length;
      assert.ok(bytes.length <= 16384);
      if (cancel) controller.abort(failure);
    } },
    stderr: { async write(bytes) {
      const text = new TextDecoder().decode(bytes);
      if (args.includes("--recover")) {
        assert.equal(text, "xmllint: incomplete document (recovered)\n");
        if (cancel && args.includes("--noout")) controller.abort(failure);
      }
      else assert.fail(text);
    } },
  }));
  if (cancel) await assert.rejects(result, error => error === failure);
  else {
    assert.equal((await result).exitCode, 0);
    const expected = encoder.encode('<?xml version="1.0"?>\n<r></r>\n').length + records * (payload.length + 7);
    assert.equal(output, args.includes("--noout") ? 0 : args.includes("concat(/r, /r)") ? 2 * records * payload.length + 1 : args.includes("count(//x)") ? 3 : args.includes("//x[last()]") ? payload.length + 8 : args.includes("UTF-16") ? (expected + ' encoding="UTF-16"'.length) * 2 + 2 : expected);
  }
  assert.ok(opened >= 1 && opened <= 3, "only source, ancestry and document backing may be opened");
  assert.equal(closed, opened);
  assert.equal(outstanding, 0);
  assert.ok(written >= 1024 * 1024, "document data must reach the caller's backing store");
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});
