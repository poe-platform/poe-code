import { readFuseDirectory, scopeFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { run, wrap, deferred } from "./helpers.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { Shell } from "../../../../src/shell/shell.js";
import { CommandRegistry } from "../../../../src/contracts/index.js";
import { createCompressionCommands } from "../../../../src/commands/bytes/compression/index.js";

for (const host of ["Shell", "direct"] as const) test(`${host} retires a native handle returned after cancellation`, { timeout: 3000 }, async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/input", Buffer.from("hello\n"));
  const controller = new AbortController(), retiring = deferred(), release = deferred();
  let opens = 0, reads = 0, closes = 0, settled = false, disposed = false;
  const fs = wrap(memory, {
    async open(...args) { const fh = await memory.open(...args); opens++; controller.abort(false); return fh; },
    async read(...args) { reads++; return memory.read(...args); },
    async release(...args) { closes++; retiring.resolve(); await release.promise; await memory.release(...args); },
  });
  const shell = host === "Shell" ? new Shell({ fs: scopeFuseFileSystem(fs, () => {}, new AbortController().signal), commands: new CommandRegistry(createCompressionCommands()) }) : undefined;
  const executing = (shell ? shell.exec("bzip2 -k input", { signal: controller.signal })
    : run("bzip2", ["-k", "input"], undefined, { fs, signal: controller.signal })).then(value => ({ value }), reason => ({ reason }));
  void executing.then(() => { settled = true; });
  let disposing: Promise<void> | undefined;
  try {
    await Promise.race([retiring.promise, executing.then(() => assert.fail("handle retirement not reached"))]);
    if (shell) { disposing = shell.dispose(); void disposing.then(() => { disposed = true; }); }
    await setImmediate();
    assert.equal(settled, false); assert.equal(disposed, false);
    assert.deepEqual({ opens, reads, closes }, { opens: 1, reads: 0, closes: 1 });
    release.resolve();
    assert.deepEqual(await executing, { reason: false });
    await disposing;
    assert.deepEqual((await readFuseDirectory(memory, "/")).map(entry => Buffer.from(entry.name).toString()), ["input"]);
  } finally { release.resolve(); await executing; await (disposing ?? shell?.dispose()); }
});
