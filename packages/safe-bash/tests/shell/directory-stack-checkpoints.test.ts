import assert from "node:assert/strict";
import { test } from "node:test";
import { registerInternalYieldCheckpoint, registerYieldCheckpoint } from "../../src/contracts/yield.js";
import { Runtime } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

test("directory stack checkpoints on timer-backed hosts", async context => {
  const immediate = globalThis.setImmediate;
  Reflect.set(globalThis, "setImmediate", undefined);
  context.after(() => { Reflect.set(globalThis, "setImmediate", immediate); });
  const { shell } = setup({ env: { HOME: "/work" } });
  context.after(() => shell.dispose());

  for (const pairs of [20, 200, 400]) {
    await context.test(`${pairs} short push/pop pairs amortize timer turns`, async t => {
      let operations = 0;
      const positions: number[] = [];
      const builtin = Runtime.prototype.builtin;
      t.mock.method(Runtime.prototype, "builtin", function (this: Runtime, ...args: Parameters<Runtime["builtin"]>) {
        if (args[0].command === "pushd" || args[0].command === "popd") operations++;
        return builtin.apply(this, args);
      });
      const timeout = globalThis.setTimeout;
      t.mock.method(globalThis, "setTimeout", (callback: () => void, milliseconds?: number) => {
        if (milliseconds === 0) positions.push(operations);
        return timeout(callback, milliseconds);
      });
      const result = await shell.exec(`for i in {1..${pairs}}; do pushd -n /archive; popd -n; done; dirs -p`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "/ /archive\n/\n".repeat(pairs) + "/\n");
      t.diagnostic(`${pairs} pairs: ${positions.length} timer turns`);
      assert.ok(positions.length > 0 && positions.length < pairs, `${positions.length} timer turns for ${pairs} pairs`);
      let previous = 0;
      for (const position of [...positions, operations]) {
        assert.ok(position - previous <= 16, `no yield between operations ${previous} and ${position}`);
        previous = position;
      }
    });
  }

  await context.test("partial work stays within its execution", async t => {
    const timers = t.mock.method(globalThis, "setTimeout");
    const session = shell.createSession();
    for (let index = 0; index < 12; index++) {
      const result = await session.exec("pushd -n /archive; popd -n; dirs -p");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "/ /archive\n/\n/\n");
      assert.equal(result.stderr, "");
    }
    assert.equal(timers.mock.calls.filter(call => call.arguments[1] === 0).length, 0);
  });

  await context.test("long scans still yield to timer cancellation before publishing", async t => {
    const controller = new AbortController();
    const reason = Object.freeze({ cancelled: "long directory stack scan" });
    const timeout = globalThis.setTimeout;
    let turns = 0;
    t.mock.method(globalThis, "setTimeout", (callback: () => void, milliseconds?: number) => timeout(() => {
      if (milliseconds === 0 && ++turns === 2) controller.abort(reason);
      callback();
    }, milliseconds));
    let writes = 0;
    await assert.rejects(shell.exec(`pushd -n /${"a".repeat(4096)}`, {
      signal: controller.signal,
      stdout: { async write() { writes++; } },
    }), error => error === reason);
    assert.equal(turns, 2);
    assert.equal(writes, 0);
  });

  await context.test("host checkpoints retain every partial phase", async t => {
    let checkpoints = 0;
    let inBuiltin = false;
    const builtin = Runtime.prototype.builtin;
    t.mock.method(Runtime.prototype, "builtin", async function (this: Runtime, ...args: Parameters<Runtime["builtin"]>) {
      registerYieldCheckpoint(this.signal, () => { if (inBuiltin) checkpoints++; });
      inBuiltin = true;
      try { return await builtin.apply(this, args); }
      finally { inBuiltin = false; }
    });
    const result = await shell.exec("pushd -n /archive; popd -n; dirs -p");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "/ /archive\n/\n/\n");
    assert.equal(checkpoints, 5);
  });

  for (const [kind, register] of [["host", registerYieldCheckpoint], ["budget", registerInternalYieldCheckpoint]] as const) {
    await context.test(`short operations retain ${kind} cancellation before publication`, async t => {
      const controller = new AbortController();
      const reason = Object.freeze({ cancelled: kind });
      let checkpoints = 0;
      const builtin = Runtime.prototype.builtin;
      t.mock.method(Runtime.prototype, "builtin", async function (this: Runtime, ...args: Parameters<Runtime["builtin"]>) {
        if (args[0].command !== "pushd") return builtin.apply(this, args);
        const previous = args[1].directoryStack;
        register(this.signal, () => { checkpoints++; controller.abort(reason); });
        try { return await builtin.apply(this, args); }
        finally { assert.equal(args[1].directoryStack, previous); }
      });
      await assert.rejects(shell.exec("pushd -n /archive", { signal: controller.signal }), error => error === reason);
      assert.equal(checkpoints, 1);
    });
  }
});
