import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { collectBytes, FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { grepRequirements, requiredFileInput } from "./commands/search/requirements.js";

test("search input uses bounded child reads and preserves input and file budgets", async () => {
  const backing = createMemoryFuseFileSystem(), bytes = Uint8Array.of(1, 2, 3);
  await writeFuseFile(backing, "/file", bytes);
  let childReads = 0, opens = 0;
  const totals: number[] = [], cleanups: (() => void | Promise<void>)[] = [];
  const context: CommandContext = {
    fs: { ...backing,
      async readChild(_parent, _name, maxBytes) { childReads++; assert.equal(maxBytes, 65536); return bytes; },
      async open(...args) { opens++; return backing.open(...args); },
      async openSnapshot(...args) { opens++; return backing.openSnapshot!(...args); },
    },
    command: "grep", args: [], cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: toByteSource("stdin"), stdout: { async write() {} }, stderr: { async write() {} },
    registerCleanup(cleanup) { cleanups.push(cleanup); },
    inputBudget: { maxBytes: 10, check(total) { totals.push(total); } },
  };
  const read = (maxBytes: number) => collectBytes(requiredFileInput(context, grepRequirements, "file", "file", maxBytes), { maxBytes: 10 });
  try {
    assert.deepEqual(await read(3), bytes);
    assert.equal(childReads, 1);
    assert.equal(opens, 0);
    assert.deepEqual(totals, [3]);
    await assert.rejects(read(2), { code: "EFBIG" });
    const failure = new FsError("EFBIG");
    const limited = { ...context, inputBudget: { maxBytes: 2, check() { throw failure; } } };
    await assert.rejects(collectBytes(requiredFileInput(limited, grepRequirements, "file", "file", 10), { maxBytes: 10 }), error => error === failure);
    assert.equal(new TextDecoder().decode(await collectBytes(requiredFileInput(context, grepRequirements, "file", "-", 10), { maxBytes: 10 })), "stdin");
    for (const cleanup of cleanups) await cleanup();
  } finally { await backing.destroy(); }
});

test("search input streams oversized children and releases them on early return", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", new Uint8Array(65537).fill(7));
  let releases = 0, reads = 0;
  const cleanups: (() => void | Promise<void>)[] = [];
  const context: CommandContext = {
    fs: { ...backing,
      async readChild() { throw new FsError("EFBIG"); },
      async read(...args) { reads++; return backing.read(...args); },
      async release(...args) { releases++; return backing.release(...args); },
    },
    command: "grep", args: [], cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
    registerCleanup(cleanup) { cleanups.push(cleanup); },
  };
  try {
    for await (const chunk of requiredFileInput(context, grepRequirements, "file", "file", Infinity)) {
      assert.equal(chunk.byteLength, 65536);
      break;
    }
    for (const cleanup of cleanups) await cleanup();
    assert.equal(reads, 1);
    assert.equal(releases, 1);
  } finally { await backing.destroy(); }
});
