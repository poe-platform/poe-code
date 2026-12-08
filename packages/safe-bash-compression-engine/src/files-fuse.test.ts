import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import type { CommandContext, FuseFileSystem } from "safe-bash-contracts";
import { planOperands } from "./files.js";
import { runOperand } from "./operand.js";
import { parseOptions } from "./options.js";
import { DecodedBudget } from "./stream.js";

const bytes = (value: string) => new TextEncoder().encode(value);
function context(fs: FuseFileSystem): CommandContext {
  return { command: "gzip", args: [], cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } };
}

test("compression compares the destination revision in the atomic publication", async () => {
  const memory = new MemoryFileSystem();
  await memory.writeFile("/input", bytes("original"));
  await memory.writeFile("/input.gz", bytes("old destination"));
  const raw = memory.fuse!;
  const command = context({ ...raw, async publish(...args) {
    await memory.writeFile("/input.gz", bytes("concurrent destination"));
    return raw.publish!(...args);
  } });
  const options = parseOptions("gzip", ["-fk", "/input"]);
  const [plan] = await planOperands(command, options);
  await assert.rejects(runOperand(command, plan!, options, new DecodedBudget()), { code: "EAGAIN" });
  assert.deepEqual(await memory.readFile("/input.gz"), bytes("concurrent destination"));
  assert.deepEqual(await memory.readFile("/input"), bytes("original"));
});

test("compression refuses a replacement source after planning", async () => {
  const memory = new MemoryFileSystem();
  await memory.writeFile("/input", bytes("original"));
  const command = context(memory.fuse!);
  const options = parseOptions("gzip", ["-k", "/input"]);
  const [plan] = await planOperands(command, options);
  await memory.rename("/input", "/retained");
  await memory.writeFile("/input", bytes("replacement"));
  await assert.rejects(runOperand(command, plan!, options, new DecodedBudget()), { code: "EBUSY" });
  await assert.rejects(memory.stat("/input.gz"), { code: "ENOENT" });
  assert.deepEqual(await memory.readFile("/input"), bytes("replacement"));
});

test("compression never removes a source replaced after publication", async () => {
  const memory = new MemoryFileSystem();
  await memory.writeFile("/input", bytes("original"));
  const raw = memory.fuse!;
  const command = context({ ...raw, async publish(...args) {
    const entry = await raw.publish!(...args);
    await memory.rename("/input", "/retained");
    await memory.writeFile("/input", bytes("replacement"));
    return entry;
  } });
  const options = parseOptions("gzip", ["/input"]);
  const [plan] = await planOperands(command, options);
  await assert.rejects(runOperand(command, plan!, options, new DecodedBudget()), { code: "EAGAIN" });
  assert.deepEqual(await memory.readFile("/input"), bytes("replacement"));
  assert.deepEqual(gunzipSync(await memory.readFile("/input.gz")), Buffer.from("original"));
});

test("compression rejects hardlinked source and destination without publication", async () => {
  const memory = new MemoryFileSystem();
  await memory.writeFile("/input", bytes("original"));
  await memory.link!("/input", "/input.gz");
  const command = context(memory.fuse!);
  await assert.rejects(planOperands(command, parseOptions("gzip", ["-fk", "/input"])), { code: "EINVAL" });
  assert.deepEqual(await memory.readFile("/input"), bytes("original"));
});

test("compression releases retained planning entries and never destroys the borrowed core", async () => {
  const memory = new MemoryFileSystem();
  await memory.writeFile("/input", bytes("original"));
  const raw = memory.fuse!;
  let lookups = 0, forgets = 0, opens = 0, releases = 0;
  const command = context({ ...raw,
    async lookup(...args) { const entry = await raw.lookup(...args); lookups++; return entry; },
    async publish(...args) { const entry = await raw.publish!(...args); lookups++; return entry; },
    async forget(ino, count) { forgets += count; return raw.forget(ino, count); },
    async open(...args) { const fh = await raw.open(...args); opens++; return fh; },
    async release(...args) { releases++; return raw.release(...args); },
    async destroy() { assert.fail("borrowed core was destroyed"); },
  });
  const options = parseOptions("gzip", ["-k", "/input"]);
  const [plan] = await planOperands(command, options);
  await runOperand(command, plan!, options, new DecodedBudget());
  assert.equal(lookups, forgets);
  assert.equal(opens, releases);
  assert.deepEqual(await memory.readFile("/input"), bytes("original"));
});
