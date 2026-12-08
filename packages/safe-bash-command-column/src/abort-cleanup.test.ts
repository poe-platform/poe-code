import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
import { ColumnInputs } from "./internal.js";
import { settings } from "./options.js";

test("column releases stat listeners after successful and failed opens", async () => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/input", new TextEncoder().encode("one two\n"));
  const context: CommandContext = { command: "column", args: [], fs: fs.fuse!, signal: new AbortController().signal, cwd: "/", env: {},
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } };
  const inputs = new ColumnInputs(context, settings({}));
  const baseline = getEventListeners(inputs.signal, "abort").length;
  try {
    await inputs.open("/input");
    assert.equal(getEventListeners(inputs.signal, "abort").length, baseline);
    await assert.rejects(inputs.open("/missing"));
    assert.equal(getEventListeners(inputs.signal, "abort").length, baseline);
  } finally { await inputs.close(); }
});

test("column owns its native acquisitions and closes retained authority without destroying the host", async () => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/input", Uint8Array.of(65));
  const backing = fs.fuse!;
  let released = 0, forgotten = 0;
  Object.defineProperty(fs, "fuse", { value: {
    ...backing,
    async release(...args: Parameters<typeof backing.release>) { released++; await backing.release(...args); },
    async forget(...args: Parameters<typeof backing.forget>) { forgotten += args[1]; await backing.forget(...args); },
    async destroy() { assert.fail("column destroyed a borrowed filesystem"); },
  } });
  const context: CommandContext = { command: "column", args: [], fs: fs.fuse!, signal: new AbortController().signal, cwd: "/", env: {},
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } };
  const inputs = new ColumnInputs(context, settings({}));
  const core = inputs.budget.context.fs;
  const entry = await core.lookup(core.root, new TextEncoder().encode("input"));
  const fh = await core.open(entry.ino);
  await inputs.close();
  assert.equal(released, 1);
  assert.equal(forgotten, 1);
  await assert.rejects(core.read(entry.ino, fh, 0n, 1), { code: "EBADF" });
  await assert.rejects(core.lookup(core.root, new TextEncoder().encode("input")), { code: "EBADF" });
  assert.equal((await backing.getattr(backing.root)).type, "directory");
});
