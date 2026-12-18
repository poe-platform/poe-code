import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Runtime, shellBuiltinNames, type State } from "../../src/shell/runtime.js";

function fixture(t: TestContext, unique = 0, overlap = false, extensions = true) {
  const names = new Map<string, unknown>();
  for (let i = 0; i < unique; i++) names.set(`audit${i}`, {});
  if (overlap) for (const name of shellBuiltinNames) names.set(name, {});
  const disabled = new Set<string>();
  let leafPreparations = 0;
  const state = {
    ...(extensions ? { extensions: { builtins: names } } : {}),
    get disabledBuiltins() { leafPreparations++; return disabled; },
  } as unknown as State;
  let consumed = 0;
  let copied = 0;
  let checkpoints = 0;
  let reserved = 0;
  let released = 0;
  let output = "";
  const keys = names.keys.bind(names);
  t.mock.method(names, "keys", function* () {
    for (const name of keys()) { consumed++; yield name; }
  });
  const add = Set.prototype.add;
  t.mock.method(Set.prototype, "add", function (this: Set<string>, name: string) {
    if (this !== disabled && (shellBuiltinNames.has(name) || names.has(name))) copied++;
    return add.call(this, name);
  });
  const context = {
    command: "enable", args: ["-n", ":"], signal: new AbortController().signal,
    checkBudget() { checkpoints++; },
    memoryBudget: { reserve(bytes: number) {
      if (reserved === 0) assert.equal(copied, 0, "inventory must be reserved before copying names");
      reserved += bytes;
      return () => { released += bytes; };
    } },
    stdout: { write(bytes: Uint8Array) { output += new TextDecoder().decode(bytes); } },
    stderr: { write() { assert.fail("unexpected diagnostic"); } },
  } as unknown as Parameters<Runtime["builtin"]>[0];
  const runtime = { budget: { limits: { maxExpansionBytes: Infinity, maxOutputBytes: Infinity } } } as Runtime;
  return {
    context, state, disabled, names,
    run: (args: readonly string[] = context.args) => Runtime.prototype.builtin.call(runtime, { ...context, args }, state, new Map()),
    stats: () => ({ consumed, copied, checkpoints, reserved, released, output, leafPreparations }),
  };
}

for (const overlap of [false, true]) {
  for (const excess of [1, 4096]) {
    test(`enable rejects inventory before copying or leaf entry: overlap=${overlap}, excess=${excess}`, async t => {
      const f = fixture(t, 4096 - shellBuiltinNames.size + excess, overlap);
      await assert.rejects(f.run(), { message: "enable builtin limit exceeded" });
      const stats = f.stats();
      assert.equal(stats.consumed, 0);
      assert.equal(stats.copied, 0);
      assert.equal(stats.leafPreparations, 0);
      assert.equal(stats.reserved, 0);
      assert.equal(stats.output, "");
      assert.equal(f.disabled.size, 0);
    });
  }
  test(`enable accepts the exact union cap with overlap=${overlap}`, async t => {
    const f = fixture(t, 4096 - shellBuiltinNames.size, overlap);
    assert.equal(await f.run(), 0);
    assert.deepEqual([...f.disabled], [":"]);
    const stats = f.stats();
    assert.equal(stats.consumed, f.names.size);
    assert.ok(stats.checkpoints >= stats.consumed / 128);
    assert.ok(stats.reserved > 0);
    assert.equal(stats.released, stats.reserved);
    assert.equal(stats.output, "");
  });
}

for (const extensions of [false, true]) {
  test(`enable borrows shell names with no extension names: extensions=${extensions}`, async t => {
    const f = fixture(t, 0, false, extensions);
    assert.equal(await f.run(), 0);
    assert.equal(await f.run([":"]), 0);
    assert.equal(f.disabled.size, 0);
    assert.equal(f.stats().copied, 0);
    assert.equal(f.stats().reserved, 0);
  });
}

test("enable stops inventory traversal on budget failure and releases scratch", async t => {
  const f = fixture(t, 1000);
  const reason = new Error("stop inventory");
  Object.assign(f.context, { checkBudget() { if (f.stats().consumed >= 128) throw reason; } });
  await assert.rejects(f.run(), error => error === reason);
  const stats = f.stats();
  assert.ok(stats.consumed <= 256);
  assert.equal(stats.leafPreparations, 0);
  assert.equal(stats.released, stats.reserved);
  assert.equal(f.disabled.size, 0);
});

test("enable keeps inventory reserved until listing settles and deduplicates overlaps", async t => {
  const f = fixture(t, 1, true);
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  let started!: () => void;
  const writing = new Promise<void>(resolve => { started = resolve; });
  const write = f.context.stdout.write;
  f.context.stdout.write = async bytes => {
    write(bytes);
    started();
    await pending;
  };
  const execution = f.run(["-a"]);
  await writing;
  assert.ok(f.stats().reserved > f.stats().released);
  finish();
  assert.equal(await execution, 0);
  assert.equal(f.stats().reserved, f.stats().released);
  const expected = [...shellBuiltinNames, "audit0"].sort().map(name => `enable ${name}\n`).join("");
  assert.equal(f.stats().output, expected);
});

test("enable releases inventory on leaf output failure", async t => {
  const f = fixture(t, 1);
  const reason = new Error("sink failed");
  f.context.stdout.write = () => { throw reason; };
  await assert.rejects(f.run(["-a"]), error => error === reason);
  assert.ok(f.stats().reserved > 0);
  assert.equal(f.stats().reserved, f.stats().released);
});

test("enable cancellation stops copying and releases inventory", async t => {
  const f = fixture(t, 1000);
  const controller = new AbortController();
  const reason = new Error("cancel inventory");
  Object.assign(f.context, { signal: controller.signal });
  Object.assign(f.context, { checkBudget() { if (f.stats().consumed === 128) controller.abort(reason); } });
  await assert.rejects(f.run(), error => error === reason);
  assert.ok(f.stats().consumed <= 256);
  assert.equal(f.stats().leafPreparations, 0);
  assert.equal(f.stats().reserved, f.stats().released);
  assert.equal(f.disabled.size, 0);
});

test("enable memory rejection precedes inventory allocation", async t => {
  const f = fixture(t, 1);
  const reason = new Error("memory limit");
  f.context.memoryBudget!.reserve = () => { throw reason; };
  await assert.rejects(f.run(), error => error === reason);
  assert.equal(f.stats().copied, 0);
  assert.equal(f.stats().consumed, 0);
  assert.equal(f.stats().leafPreparations, 0);
  assert.equal(f.disabled.size, 0);
});
