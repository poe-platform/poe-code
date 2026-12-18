import { readFuseDirectory, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test, { afterEach, beforeEach, mock } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { IndexedDocument } from "safe-bash-diff-engine/document";
import { PatchMetadata } from "./metadata.js";
import { parseDocument } from "./stored-parser.js";
import { createApplyPatchCommand } from "./index.js";
import { Work } from "./shared.js";
import { settings } from "./options.js";
import { PagedStorage } from "@poe-code/safe-fs/storage";

beforeEach(() => {
  const write = PagedStorage.prototype.write;
  mock.method(PagedStorage.prototype, "write", function(this: PagedStorage, ...args: Parameters<typeof write>) {
    // Only metadata has an independent cache; keep document storage unchanged.
    if (!Reflect.get(this, "cache")) Reflect.set(this, "maxPages", 2);
    return write.apply(this, args);
  });
});
afterEach(() => mock.restoreAll());

for (const kind of ["add", "update"] as const) test(`patch ${kind} descriptors spill instead of retaining line and hunk arrays`, async t => {
  const fs = createMemoryFuseFileSystem();
  let opens = 0;
  const core = fs, open = core.createAnonymous!.bind(core);
  t.mock.method(core as Required<typeof core>, "createAnonymous", async (...args: Parameters<NonNullable<typeof core.createAnonymous>>) => { opens++; return open(...args); });
  const context: CommandContext = { command: "apply_patch", args: [], cwd: "/", env: {}, fs: fs,
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } };
  const work = new Work(context, settings({}));
  const document = new IndexedDocument(work);
  const metadata = new PatchMetadata(document, work);
  const batches = kind === "add" ? 16 : 4;
  const encoder = new TextEncoder();
  const block = encoder.encode((kind === "add" ? "+x\n" : "@@ anchor\n-old\n+new\n").repeat(512));
  try {
    await document.load({ async *[Symbol.asyncIterator]() {
      yield encoder.encode(`*** Begin Patch\n*** ${kind === "add" ? "Add" : "Update"} File: /file\n`);
      for (let index = 0; index < batches; index++) yield block;
      yield encoder.encode("*** End Patch\n");
    } });
    const before = opens;
    const files = await parseDocument(document, work, metadata);
    const list = kind === "add" ? files[0]!.added : files[0]!.hunks;
    assert.equal(list.length, batches * 512);
    assert.equal(Array.isArray(list), false, "descriptor collections must not scale resident memory with patch lines");
    assert.equal(opens - before, 1, "all descriptors must share one caller-backed store");
    let count = 0;
    for await (const entry of list) {
      if ("anchors" in entry) {
        assert.equal(Array.isArray(entry.anchors), false);
        assert.equal(Array.isArray(entry.lines), false);
        assert.equal(entry.lines.length, 2);
      }
      count++;
    }
    assert.equal(count, batches * 512);
  } finally { await metadata.close(); await document.close(); work.close(); }
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

for (const failure of ["write", "cancel"] as const) test(`metadata spill ${failure} retires storage without publishing targets`, async t => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  await writeFuseFile(fs, "/existing", new TextEncoder().encode("unchanged\n"));
  let writes = 0, opens = 0, closes = 0;
  const core = fs, open = core.createAnonymous!.bind(core), release = core.release.bind(core);
  t.mock.method(core as Required<typeof core>, "createAnonymous", async (...args: Parameters<NonNullable<typeof core.createAnonymous>>) => {
    opens++; return open(...args);
  });
  t.mock.method(core as Required<typeof core>, "write", async () => {
    writes++;
    const error = new Error("metadata spill failed");
    if (failure === "cancel") controller.abort(error);
    throw error;
  });
  t.mock.method(core, "release", async (...args: Parameters<typeof core.release>) => { closes++; await release(...args); });
  const block = new TextEncoder().encode("+x\0y\n".repeat(512));
  await assert.rejects(Promise.resolve(createApplyPatchCommand().execute({
    command: "apply_patch", args: [], cwd: "/", env: {}, fs: fs, signal: controller.signal,
    stdin: { async *[Symbol.asyncIterator]() {
      yield new TextEncoder().encode("*** Begin Patch\n*** Add File: /new\n");
      for (let index = 0; index < 12; index++) yield block;
      yield new TextEncoder().encode("*** End Patch\n");
    } },
    stdout: { async write() { assert.fail("failure must not publish success"); } }, stderr: { async write() {} },
  })), /metadata spill failed/u);
  assert.ok(writes > 0); assert.equal(opens, closes);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["existing"]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/existing")), "unchanged\n");
});

test("matching replays a spilled context pattern without collecting its lines", async () => {
  const fs = createMemoryFuseFileSystem();
  const encoder = new TextEncoder();
  const old = encoder.encode("same\n".repeat(512));
  await writeFuseFile(fs, "/file", { async *[Symbol.asyncIterator]() {
    for (let index = 0; index < 8; index++) yield old;
    yield encoder.encode("old\n");
  } });
  const block = encoder.encode(" same\n".repeat(512));
  let error = "";
  const result = await createApplyPatchCommand().execute({
    command: "apply_patch", args: [], cwd: "/", env: {}, fs: fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {
      yield encoder.encode("*** Begin Patch\n*** Update File: /file\n@@\n");
      for (let index = 0; index < 8; index++) yield block;
      yield encoder.encode("-old\n+new\n*** End Patch\n");
    } }, stdout: { async write() { await Promise.resolve(); } }, stderr: { async write(bytes) { error += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, error);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/file")), "same\n".repeat(4096) + "new\n");
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["file"]);
});
