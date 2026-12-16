import assert from "node:assert/strict";
import test from "node:test";
import { BytePath } from "@poe-code/safe-fs/contracts";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { openFileOutput } from "./filesystem-output.js";
import { bindFileOutputBudget } from "./filesystem-output-budget.js";

test("file output accepts native byte paths without aliasing decoded names or bypassing budgets", async t => {
  const memory = createMemoryFuseFileSystem();
  t.after(() => memory.destroy());
  await writeFuseFile(memory, "/�", Uint8Array.of(9));
  const name = (bytes: Uint8Array) => bytes.length === 1 && bytes[0] === 255 ? new TextEncoder().encode("native") : bytes;
  const fs = { ...memory,
    lookup: (...[parent, bytes, options]: Parameters<typeof memory.lookup>) => memory.lookup(parent, name(bytes), options),
    create: (...[parent, bytes, options]: Parameters<NonNullable<typeof memory.create>>) => memory.create!(parent, name(bytes), options),
  };
  let charged = 0;
  const context = { fs, signal: new AbortController().signal, registerCleanup() {} };
  bindFileOutputBudget(context, sink => sink, async (bytes, write) => { charged += bytes.length; return write(); });
  const output = await openFileOutput(context, new BytePath(Uint8Array.of(47, 255)), { flag: "wx" });
  await output.sink.write(Uint8Array.of(1, 2));
  await output.finish();
  assert.equal(charged, 2);
  assert.deepEqual(await readFuseFile(memory, "/native"), Uint8Array.of(1, 2));
  assert.deepEqual(await readFuseFile(memory, "/�"), Uint8Array.of(9));
});
