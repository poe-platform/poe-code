import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../../../src/shell/shell.js";

function setup(context: TestContext) {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs });
  context.after(() => shell.dispose());
  return { fs, shell };
}

for (const count of [1, 10, 50]) test(`trap -p writes ${count} snapshots once each`, async context => {
  const { fs, shell } = setup(context);
  const writes = context.mock.fn(fs.write!);
  fs.write = writes;
  const result = await shell.exec(`trap ':' {1..31}; trap -p; for ((i=0;i<${count};i++)); do trap -p; done >out`);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdoutBytes.length, 615);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), result.stdout.repeat(count));
  assert.equal(writes.mock.callCount(), count);
});

test("trap listing bounds writes while preserving quotes and raw action bytes", async context => {
  const { fs, shell } = setup(context);
  const source = `trap $'é😀\\xff\\xfe\\'${"x".repeat(17000)}' USR1; trap`;
  const expected = await shell.exec(source);
  assert.equal(expected.exitCode, 0);
  assert.ok(expected.stdoutBytes.includes(255));
  assert.ok(expected.stdoutBytes.includes(254));
  assert.ok(expected.stdout.includes("'\\''"));
  const writes = context.mock.fn(fs.write!);
  fs.write = writes;
  const result = await shell.exec(`${source} >out`);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/out"), expected.stdoutBytes);
  assert.deepEqual(writes.mock.calls.map(call => call.arguments[3].length), [16384, expected.stdoutBytes.length - 16384]);
});

for (const redirect of [">out", ">>out", "3>out 1>&3", "1<>out"]) test(`trap -p preserves target order and flushes per invocation through ${redirect}`, async context => {
  const { fs, shell } = setup(context);
  const result = await shell.exec(`trap ':' INT TERM; { trap -p TERM INT TERM; trap -p INT; } ${redirect}`);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "trap -- ':' SIGTERM\ntrap -- ':' SIGINT\ntrap -- ':' SIGTERM\ntrap -- ':' SIGINT\n");
});

test("trap -p flushes rows before invalid-target diagnostics", async context => {
  const { fs, shell } = setup(context);
  const chunks: Uint8Array[] = [];
  const sink = { write: async (bytes: Uint8Array) => { chunks.push(bytes.slice()); } };
  const source = "trap ':' INT TERM; trap -p TERM missing INT invalid TERM";
  const expected = await shell.exec(source, { stdout: sink, stderr: sink });
  const result = await shell.exec(`${source} >out 2>&1`);
  assert.equal(expected.exitCode, 1);
  assert.equal(result.exitCode, 1);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.concat(chunks));
});

for (const maximum of [7, 8, 10, 11, 18, 19, 26]) test(`trap -p retains the same admitted fragments at a ${maximum}-byte output limit`, async context => {
  const { fs, shell } = setup(context);
  const chunks: Uint8Array[] = [];
  const source = "trap ':' INT TERM; trap -p";
  const limits = { maxOutputBytes: maximum };
  await assert.rejects(shell.exec(source, { limits, stdout: { write: async bytes => { chunks.push(bytes.slice()); } } }),
    { name: "ShellLimitError", limit: "maxOutputBytes" });
  await assert.rejects(shell.exec(`${source} >out`, { limits }),
    { name: "ShellLimitError", limit: "maxOutputBytes" });
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.concat(chunks));
});

test("trap -p drains short writes without charging output twice", async context => {
  const { fs, shell } = setup(context);
  const write = fs.write!;
  fs.write = (ino, fh, offset, bytes, options) => write(ino, fh, offset, bytes.subarray(0, 3), options);
  const result = await shell.exec("trap ':' INT; trap -p >out", { limits: { maxOutputBytes: 19 } });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "trap -- ':' SIGINT\n");
});

for (const count of [2, 1000]) test(`trap -p stops after a partial write failure for ${count} rows`, async context => {
  const { fs, shell } = setup(context);
  const write = fs.write!;
  let calls = 0;
  fs.write = (ino, fh, offset, bytes, options) => {
    if (++calls > 1) throw false;
    return write(ino, fh, offset, bytes.subarray(0, 7), options);
  };
  const result = await shell.exec(`trap ':' INT; trap -p ${"INT ".repeat(count)} >out`);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "shell: line 1: internal error\n");
  assert.equal(calls, 2);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "trap --");
});

test("trap -p stops flushing after cancellation", async context => {
  const { fs, shell } = setup(context);
  const controller = new AbortController();
  const reason = new Error("cancel trap listing");
  const write = fs.write!;
  let calls = 0;
  fs.write = async (...args) => {
    calls++;
    const count = await write(...args);
    controller.abort(reason);
    return count;
  };
  await assert.rejects(shell.exec(`trap ':' INT; trap -p ${"INT ".repeat(1000)} >out`, { signal: controller.signal }), error => error === reason);
  assert.equal(calls, 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "trap -- ':' SIGINT\n".repeat(1000).slice(0, 16384));
});

for (const redirect of ["", "| pass", ">out"]) test(`trap -p leaves live sinks unbuffered through ${redirect || "direct stdout"}`, async context => {
  const { fs, shell } = setup(context);
  const chunks: Uint8Array[] = [];
  const sink = { write: async (bytes: Uint8Array) => { chunks.push(bytes.slice()); } };
  shell.register({ name: "pass", async execute(invocation) {
    for await (const bytes of invocation.stdin) await invocation.stdout.write(bytes);
    return { exitCode: 0 };
  } });
  if (redirect === ">out") shell.use((invocation, next) => { Object.assign(invocation, { stdout: sink }); return next(); });
  const result = await shell.exec(`trap ':' INT; trap -p ${redirect}`, { stdout: sink });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(chunks.map(bytes => new TextDecoder().decode(bytes)), ["trap -- ", "':'", " SIGINT\n"]);
  if (redirect === ">out") assert.equal((await readFuseFile(fs, "/out")).length, 0);
});
