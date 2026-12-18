import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { createOutputOperation, toByteSource, type CommandContext } from "safe-bash-contracts";
import { Budget, settings, type ConversionOptions } from "./internal.js";
import { Lifecycle } from "./io.js";
import { Files, Stage } from "./stage.js";

const options: ConversionOptions = {
  keepBom: false, addBom: false, keepUtf16: false, assume: "bytes", force: false,
  quiet: true, newline: false, sevenBit: false, mac: false, keepDate: false,
  newFile: true, addEol: false, verbose: false, allowChown: false,
};

async function setup(t: TestContext, maxWork: number, bytes = Uint8Array.of(65, 66, 67, 68), existing = false) {
  const fs = createMemoryFuseFileSystem();
  const caller = new AbortController();
  await mkdirFusePath(fs, "/target");
  if (existing) await writeFuseFile(fs, "/target/output", Uint8Array.of(88));
  const context: CommandContext = {
    command: "dos2unix", args: [], fs, cwd: "/", env: {}, signal: caller.signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
  };
  const output = createOutputOperation(context, context.stdout);
  const admission = { closed: false };
  const budget = new Budget(context, settings({ limits: { maxWork, maxOutputBytes: bytes.length } }), output.signal, caller.signal, admission);
  const life = new Lifecycle(budget, output, context.stdout, caller.signal, admission);
  t.after(async () => { await output.close(); await fs.destroy(); });
  const files = new Files(life);
  const expected = existing ? await files.stat("/target/output") : undefined;
  assert.ok(fs.createAnonymous);
  const create = fs.createAnonymous = t.mock.fn(fs.createAnonymous);
  const lookup = t.mock.method(fs, "lookup");
  const release = t.mock.method(fs, "release");
  const forget = t.mock.method(fs, "forget");
  const stage = new Stage(files, "/target/output", expected);
  await stage.open(false);
  budget.emitted(bytes.length);
  await stage.append(bytes);
  const staging = await create.mock.calls[0]!.result;
  assert.ok(staging);
  const originalRead = fs.read.bind(fs);
  const read = t.mock.method(fs, "read");
  return { fs, caller, budget, life, stage, staging, read, release, forget, lookup, bytes, originalRead };
}

for (const maxWork of [3, 7]) {
  test(`publication rejects unbudgeted reads and copies: maxWork=${maxWork}`, async t => {
    const { fs, stage, read } = await setup(t, maxWork);
    await assert.rejects(stage.publish({ type: "file", mode: 0o600, size: 4n }, options), /work limit exceeded/);
    assert.equal(read.mock.callCount(), maxWork === 3 ? 0 : 1);
    await assert.rejects(statFusePath(fs, "/target/output"), { code: "ENOENT" });
  });
}

test("exact publication work budget preserves owned bytes without charging output twice", async t => {
  const { fs, stage, read, bytes, budget } = await setup(t, 9);
  await stage.publish({ type: "file", mode: 0o600, size: 4n }, options);
  assert.equal(read.mock.callCount(), 2);
  const returned = await read.mock.calls[0]!.result;
  assert.ok(returned);
  returned.fill(0);
  assert.deepEqual(await readFuseFile(fs, "/target/output"), bytes);
  assert.throws(() => budget.step(), /work limit exceeded/);
});

for (const existing of [false, true]) {
  test(`tiny publication reads yield and cancellation cleans staging and target: existing=${existing}`, async t => {
    const { fs, caller, life, stage, staging, read, release, forget, lookup, originalRead } = await setup(t, Infinity, new Uint8Array(8192).fill(65), existing);
    let reads = 0;
    let cancel: ReturnType<typeof setImmediate> | undefined;
    const reason = new Error("cancel publication");
    read.mock.mockImplementation(async (ino, fh, position, _size, readOptions) => {
      reads++;
      if (reads === 1) cancel = setImmediate(() => caller.abort(reason));
      return originalRead(ino, fh, position, 1, readOptions);
    });
    try {
      await assert.rejects(stage.publish({ type: "file", mode: 0o600, size: 4n }, options), error => error === reason);
      assert.ok(reads > 1 && reads <= 1024, `publication read ${reads} chunks before yielding`);
    } finally {
      if (cancel) clearImmediate(cancel);
      await life.close();
    }
    assert.equal(release.mock.calls.filter(call => call.arguments[0] === staging.ino && call.arguments[1] === staging.fh).length, 1);
    assert.equal(forget.mock.calls.filter(call => call.arguments[0] === staging.ino).length, 1);
    const parent = await lookup.mock.calls[0]!.result;
    assert.ok(parent);
    assert.ok(forget.mock.calls.some(call => call.arguments[0] === parent.ino), "publication target parent is forgotten");
    if (existing) assert.deepEqual(await readFuseFile(fs, "/target/output"), Uint8Array.of(88));
    else await assert.rejects(statFusePath(fs, "/target/output"), { code: "ENOENT" });
  });
}
