import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../../../src/commands/basic.js";
import { Shell } from "../../../../src/shell/shell.js";

function setup(context: TestContext) {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, backgroundJobs: true });
  for (const command of basicCommands()) shell.register(command);
  context.after(() => shell.dispose());
  return { fs, shell };
}

for (const count of [100, 1000]) test(`jobs -p batches ${count} PIDs in listing order`, async context => {
  const { fs, shell } = setup(context);
  const writes = context.mock.fn(fs.write!);
  fs.write = writes;
  const result = await shell.exec(`for i in {1..${count}}; do : & done; jobs -p; jobs -p >out; wait`);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout.split("\n").length - 1, count);
  assert.deepEqual(await readFuseFile(fs, "/out"), result.stdoutBytes);
  assert.equal(writes.mock.callCount(), 1);
});

test("jobs -p bounds chunks and flushes before following output", async context => {
  const { fs, shell } = setup(context);
  const selection = "%1 ".repeat(4000);
  const writes = context.mock.fn(fs.write!);
  fs.write = writes;
  const result = await shell.exec(`: & { jobs -p ${selection}; printf after; } >out; wait`);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "1001\n".repeat(4000) + "after");
  assert.deepEqual(writes.mock.calls.map(call => call.arguments[3].length), [16384, 3616, 5]);
});

for (const redirect of [">out", ">>out", "3>out 1>&3", "1<>out"]) test(`jobs -p preserves selected order through ${redirect}`, async context => {
  const { fs, shell } = setup(context);
  const result = await shell.exec(`: & : & { jobs -lp %2 %1 %2; printf after; } ${redirect}; wait`);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "1002\n1001\n1002\nafter");
});

test("jobs -p flushes before missing and ambiguous job diagnostics", async context => {
  const { fs, shell } = setup(context);
  const chunks: Uint8Array[] = [];
  const sink = { write: async (bytes: Uint8Array) => { chunks.push(bytes.slice()); } };
  const session = shell.createSession();
  await session.exec(": first & : second &");
  const listing = "jobs -p %2 %missing %1 %: %2";
  const expected = await session.exec(listing, { stdout: sink, stderr: sink });
  const result = await session.exec(`${listing} >out 2>&1`);
  assert.equal(expected.exitCode, 1);
  assert.equal(result.exitCode, 1);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.concat(chunks));
});

test("jobs PID filters and final format precedence survive redirection", async context => {
  const { fs, shell } = setup(context);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  shell.register({ name: "hold", async execute() { await gate; return { exitCode: 0 }; } });
  const session = shell.createSession();
  try {
    await session.exec(": & hold &");
    await new Promise<void>(resolve => setImmediate(resolve));
    const listing = "jobs -pr; jobs -ps; jobs -srp; jobs -rsp; jobs -lp";
    const expected = await session.exec(listing);
    const result = await session.exec(`{ ${listing}; } >out`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(expected.stdout, "1002\n1002\n1001\n1002\n");
    assert.deepEqual(await readFuseFile(fs, "/out"), expected.stdoutBytes);
  } finally { release(); await session.exec("wait"); }
});

test("jobs -p preserves the admitted PID prefix at the output limit", async context => {
  const { fs, shell } = setup(context);
  await assert.rejects(shell.exec(": & jobs -p %1 %1 %1 >out", { limits: { maxOutputBytes: 12 } }),
    { name: "ShellLimitError", limit: "maxOutputBytes" });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "1001\n1001\n");
});

test("jobs -p drains short file writes without double charging output", async context => {
  const { fs, shell } = setup(context);
  const write = fs.write!;
  fs.write = (ino, fh, offset, bytes, options) => write(ino, fh, offset, bytes.subarray(0, 3), options);
  const result = await shell.exec(": & jobs -p %1 %1 %1 >out; wait", { limits: { maxOutputBytes: 15 } });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "1001\n".repeat(3));
});

for (const count of [2, 4000]) test(`jobs -p propagates write failure without retry for ${count} PIDs`, async context => {
  const { fs, shell } = setup(context);
  const write = fs.write!;
  let calls = 0;
  fs.write = (ino, fh, offset, bytes, options) => {
    if (++calls > 1) throw false;
    return write(ino, fh, offset, bytes.subarray(0, 7), options);
  };
  const result = await shell.exec(`: & jobs -p ${"%1 ".repeat(count)} >out`);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "shell: line 1: internal error\n");
  assert.equal(calls, 2);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "1001\n10");
});

test("jobs -p stops writing after cancellation", async context => {
  const { fs, shell } = setup(context);
  const controller = new AbortController();
  const reason = new Error("cancel PID listing");
  const write = fs.write!;
  let calls = 0;
  fs.write = async (...args) => {
    calls++;
    const count = await write(...args);
    controller.abort(reason);
    return count;
  };
  await assert.rejects(shell.exec(`: & jobs -p ${"%1 ".repeat(4000)} >out`, { signal: controller.signal }), error => error === reason);
  assert.equal(calls, 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "1001\n".repeat(4000).slice(0, 16384));
});

for (const redirect of ["", "| pass", ">out"]) test(`jobs -p keeps live sinks unbuffered with ${redirect || "direct stdout"}`, async context => {
  const { fs, shell } = setup(context);
  const chunks: Uint8Array[] = [];
  const sink = { write: async (bytes: Uint8Array) => { chunks.push(bytes.slice()); } };
  shell.register({ name: "pass", async execute(invocation) {
    for await (const bytes of invocation.stdin) await invocation.stdout.write(bytes);
    return { exitCode: 0 };
  } });
  if (redirect === ">out") shell.use((invocation, next) => { Object.assign(invocation, { stdout: sink }); return next(); });
  const result = await shell.exec(`: & jobs -p %1 %1 %1 ${redirect}; wait`, { stdout: sink });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(chunks.map(bytes => new TextDecoder().decode(bytes)), ["1001\n", "1001\n", "1001\n"]);
  if (redirect === ">out") assert.equal((await readFuseFile(fs, "/out")).length, 0);
});
