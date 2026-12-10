import { writeFuseFile, readFuseFile, mkdirFusePath, renameFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { publishFileOutput } from "./filesystem-output.js";

const bytes = (text: string) => new TextEncoder().encode(text);
for (const failure of ["none", "producer", "destination", "cancel"] as const) test(`atomic command publication owns direct core resources: ${failure}`, async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/output", bytes("old"));
  const raw = memory, controller = new AbortController(), reason = new Error("producer failed");
  let lookups = 0, forgets = 0;
  const fs = { ...raw,
    async lookup(...args: Parameters<typeof raw.lookup>) { const entry = await raw.lookup(...args); lookups++; return entry; },
    async forget(...args: Parameters<typeof raw.forget>) { forgets += args[1]; return raw.forget(...args); },
    async publish(...args: Parameters<NonNullable<typeof raw.publish>>) {
      const entry = await raw.publish!(...args); lookups++; return entry;
    },
    async destroy() { assert.fail("borrowed backing filesystem destroyed"); },
  };
  const source = (async function* () {
    yield bytes("new");
    if (failure === "producer") throw reason;
    if (failure === "cancel") controller.abort(reason);
    if (failure === "destination") await writeFuseFile(memory, "/output", bytes("concurrent"));
  })();
  const pending = publishFileOutput({ fs, signal: controller.signal }, "/output", source);
  if (failure === "none") await pending;
  else if (failure === "destination") await assert.rejects(pending, { code: "EAGAIN" });
  else await assert.rejects(pending, error => error === reason);
  assert.deepEqual(await readFuseFile(memory, "/output"), bytes(failure === "none" ? "new" : failure === "destination" ? "concurrent" : "old"));
  assert.equal(lookups, forgets);
});

test("publication guards the retained parent and preserves existing permissions", async () => {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/dir");
  await writeFuseFile(memory, "/dir/output", bytes("old"), { mode: 0o640 });
  const signal = new AbortController().signal;
  await publishFileOutput({ fs: memory, signal }, "/dir/output", [bytes("new")]);
  const stat = await statFusePath(memory, "/dir/output");
  assert.notEqual(stat.mode, undefined);
  assert.equal(stat.mode! & 0o7777, 0o640);
  const raw = memory;
  const fs = { ...raw, async publish(...args: Parameters<NonNullable<typeof raw.publish>>) {
    await renameFusePath(memory, "/dir", "/moved");
    await mkdirFusePath(memory, "/dir");
    return raw.publish!(...args);
  } };
  await assert.rejects(publishFileOutput({ fs, signal }, "/dir/output", [bytes("bad")]), { code: "EAGAIN" });
  assert.deepEqual(await readFuseFile(memory, "/moved/output"), bytes("new"));
  await assert.rejects(statFusePath(memory, "/dir/output"), { code: "ENOENT" });
});
