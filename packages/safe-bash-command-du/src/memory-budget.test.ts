import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { linkFusePath, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts";
import { run, seed, trace, wrapped } from "./test-helpers.js";

function ledger(denied = Infinity) {
  let live = 0, peak = 0, calls = 0, releases = 0;
  const reason = { memory: "denied" };
  const memoryBudget = { reserve(bytes: number) {
    assert.ok(Number.isSafeInteger(bytes) && bytes > 0);
    if (calls++ === denied) throw reason;
    live += bytes; peak = Math.max(peak, live);
    let released = false;
    return () => { assert.equal(released, false); released = true; live -= bytes; releases++; };
  } };
  return { memoryBudget, reason, get live() { return live; }, get peak() { return peak; }, get calls() { return calls; },
    assertReleased() { assert.equal(live, 0); assert.equal(releases, Math.min(calls, denied)); } };
}

test("du rejects memory admission before traversal or output", async () => {
  const fs = createMemoryFuseFileSystem(); await seed(fs);
  const checked = trace(fs), memory = ledger(0);
  let writes = 0;
  try {
    await assert.rejects(run(["-bac", "tree"], {}, { fs: checked.fs, memoryBudget: memory.memoryBudget,
      stdout: { async write() { writes++; } }, stderr: { async write() { writes++; } } }), error => error === memory.reason);
    assert.equal(checked.calls.length, 0); assert.equal(writes, 0); memory.assertReleased();
  } finally { await fs.destroy(); }
});

test("du releases every admitted allocation after success and each admission failure", async () => {
  const fs = createMemoryFuseFileSystem(); await seed(fs);
  await linkFusePath(fs, "/tree/a", "/tree/alias");
  await writeFuseFile(fs, "/patterns", new TextEncoder().encode("no-match\n*skip*\n"));
  await writeFuseFile(fs, "/operands", new TextEncoder().encode("tree\0tree/a\0"));
  const args = ["-bacXpatterns", "--files0-from=operands"];
  const memory = ledger();
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await run(args, {}, { fs, memoryBudget: memory.memoryBudget, registerCleanup: fn => { cleanups.push(fn); } });
    assert.equal(result.exitCode, 0); assert.ok(!result.stdout.includes("alias")); assert.match(result.stdout, /8\ttotal\n$/u);
    assert.ok(memory.calls > 0); memory.assertReleased();
    for (const cleanup of cleanups) { await cleanup(); await cleanup(); } memory.assertReleased();
    for (let denied = 0; denied < memory.calls; denied++) {
      const failure = ledger(denied);
      await assert.rejects(run(args, {}, { fs, memoryBudget: failure.memoryBudget }), error => error === failure.reason);
      failure.assertReleased();
    }
  } finally { await fs.destroy(); }
});

for (const outcome of ["success", "failure", "abort", "cleanup"] as const) {
  test(`du keeps output admitted while the sink is blocked: ${outcome}`, async () => {
    const fs = createMemoryFuseFileSystem(); await seed(fs);
    const memory = ledger(), controller = new AbortController(), reason = new Error(outcome);
    const cleanups: (() => void | Promise<void>)[] = [];
    let entered!: () => void, finish!: () => void;
    const writing = new Promise<void>(resolve => { entered = resolve; });
    const blocked = new Promise<void>(resolve => { finish = resolve; });
    const task = run(["-bs", "tree"], {}, { fs, memoryBudget: memory.memoryBudget, signal: controller.signal,
      registerCleanup: fn => { cleanups.push(fn); }, stdout: { async write(bytes) {
        assert.ok(memory.live >= bytes.length); entered(); await blocked;
        if (outcome === "failure") throw reason;
      } } });
    try {
      await Promise.race([writing, task]); assert.ok(memory.live > 0);
      const observed = task.catch(error => error);
      let closing: Promise<unknown> | undefined;
      if (outcome === "abort") controller.abort(reason);
      if (outcome === "cleanup") closing = Promise.all(cleanups.map(fn => fn()));
      finish();
      if (outcome === "abort") assert.equal(await observed, reason);
      else if (outcome === "cleanup") await observed;
      else assert.equal((await task).exitCode, outcome === "success" ? 0 : 1);
      await closing;
      for (const cleanup of cleanups) { await cleanup(); await cleanup(); }
      memory.assertReleased();
    } finally { finish(); await fs.destroy(); }
  });
}

test("du retires directory scratch between siblings and grows with live width", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const peaks: number[] = [];
    for (const width of [8, 32]) {
      await mkdirFusePath(fs, `/w${width}`);
      for (let index = 0; index < width; index++) await writeFuseFile(fs, `/w${width}/f${index}`, new Uint8Array(1));
      const memory = ledger();
      const result = await run(["-bls", `/w${width}`, `/w${width}`], {}, { fs, memoryBudget: memory.memoryBudget });
      assert.equal(result.exitCode, 0); memory.assertReleased(); peaks.push(memory.peak);
      const once = ledger();
      await run(["-bls", `/w${width}`], {}, { fs, memoryBudget: once.memoryBudget }); once.assertReleased();
      assert.ok(memory.peak < once.peak + 1024, "a retired directory must not remain charged");
    }
    assert.ok(peaks[1]! > peaks[0]!); assert.ok(peaks[1]! < peaks[0]! * 4);
  } finally { await fs.destroy(); }
});

test("du avoids retaining a full provider scan when shared memory is bounded", async () => {
  const base = createMemoryFuseFileSystem(); await seed(base);
  const memory = ledger();
  const fs = wrapped(base, { async scanTree() { assert.fail("unadmitted tree snapshot"); } });
  try {
    assert.equal((await run(["-bac", "tree"], {}, { fs, memoryBudget: memory.memoryBudget })).exitCode, 0);
    memory.assertReleased();
  } finally { await base.destroy(); }
});

test("du stops before encoding when admission itself cancels the invocation", async t => {
  const fs = createMemoryFuseFileSystem(); await seed(fs);
  const memory = ledger(), controller = new AbortController(), reason = new Error("cancel during admission");
  const encode = t.mock.method(TextEncoder.prototype, "encode", () => { assert.fail("encoding after cancellation"); });
  const memoryBudget: NonNullable<CommandContext["memoryBudget"]> = { reserve(bytes) {
    const release = memory.memoryBudget.reserve(bytes); controller.abort(reason); return release;
  } };
  try {
    await assert.rejects(run(["-bac", "tree"], {}, { fs, memoryBudget, signal: controller.signal }), error => error === reason);
    assert.equal(encode.mock.callCount(), 0); memory.assertReleased();
  } finally { await fs.destroy(); }
});


test("du admits padded timestamps and releases formatting scratch", async () => {
  const fs = createMemoryFuseFileSystem(); await seed(fs);
  const args = ["-bs", "--time", "--time-style=+%256Y", "tree"];
  const memory = ledger();
  try {
    const result = await run(args, {}, { fs, memoryBudget: memory.memoryBudget });
    assert.equal(result.exitCode, 0); assert.ok(result.stdout.length > 256); memory.assertReleased();
    for (let denied = 0; denied < memory.calls; denied++) {
      const failure = ledger(denied);
      await assert.rejects(run(args, {}, { fs, memoryBudget: failure.memoryBudget }), error => error === failure.reason);
      failure.assertReleased();
    }
  } finally { await fs.destroy(); }
});
