import assert from "node:assert/strict";
import { test } from "vitest";
import { MemoryFileSystem } from "../src/fs/memory/index.js";
import { readFuseFile, readFuseFileStream, resolveFusePath } from "../src/fs/fuse-runtime.js";

async function fixture() {
  const fs = new MemoryFileSystem();
  await fs.writeFile("/file", new TextEncoder().encode("abcdef"));
  return fs.fuse!;
}

test("native stream snapshots its range when created", async () => {
  const core = await fixture();
  const options = { start: 0, endExclusive: 2 };
  const stream = readFuseFileStream(core, "/file", options);
  options.start = 4;
  options.endExclusive = 6;
  try { assert.equal(new TextDecoder().decode((await stream.next()).value), "ab"); }
  finally { await stream.return(undefined); }
});

test("native stream does not forward mutable caller controls to the backend", async () => {
  const core = await fixture();
  const options = { signal: new AbortController().signal, chunkSize: 2 };
  const stream = readFuseFileStream(core, "/file", options);
  assert.equal(new TextDecoder().decode((await stream.next()).value), "ab");
  options.signal = AbortSignal.abort(new Error("mutated caller signal"));
  try { assert.equal(new TextDecoder().decode((await stream.next()).value), "cd"); }
  finally { await stream.return(undefined); }
});

test("whole-file reads ignore undeclared stream and resolver options", async () => {
  const core = await fixture();
  const value = await Reflect.apply(readFuseFile, undefined, [core, "/file", { start: 4, endExclusive: 6, root: {} }]);
  assert.equal(new TextDecoder().decode(value), "abcdef");
});

test("native path validation reports EINVAL for invalid path values", async () => {
  const core = await fixture();
  for (const value of [42, null, undefined, {}, new Uint8Array([102])]) {
    await assert.rejects(Reflect.apply(resolveFusePath, undefined, [core, value]), { code: "EINVAL" });
  }
});
