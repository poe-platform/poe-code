import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

test("positional slices yield by copied elements on timer-only hosts", async context => {
  const immediate = globalThis.setImmediate;
  Reflect.set(globalThis, "setImmediate", undefined);
  context.after(() => { Reflect.set(globalThis, "setImmediate", immediate); });
  const { shell } = setup();
  context.after(() => shell.dispose());
  const session = shell.createSession();
  const initialized = await session.exec("set -- arg{1..12288}");
  assert.equal(initialized.exitCode, 0, initialized.stderr);

  for (const offset of [0, 1, 4096]) {
    await context.test(`repeated single-entry slices at offset ${offset} need no timers`, async t => {
      const timers = t.mock.method(globalThis, "setTimeout");
      const result = await session.exec(`for i in {1..8}; do x="\${@:${offset}:1}"; done; say "$x"`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, offset === 0 ? "virtual-bash\n" : `arg${offset}\n`);
      assert.equal(timers.mock.calls.filter(call => call.arguments[1] === 0).length, 0);
    });
  }

  for (const offset of [0, 1, 4096]) {
    await context.test(`large slices at offset ${offset} yield periodically`, async t => {
      const timers = t.mock.method(globalThis, "setTimeout");
      const result = await session.exec(`x="\${@:${offset}:8192}"; say "$x"`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, Array.from({ length: 8192 }, (_, index) => offset + index === 0 ? "virtual-bash" : `arg${offset + index}`).join(" ") + "\n");
      assert.equal(timers.mock.calls.filter(call => call.arguments[1] === 0).length, 2);
    });
  }

  await context.test("large slices preserve cancellation after an earlier yield", async t => {
    const controller = new AbortController();
    const reason = new Error("stop copying positional arguments");
    const timeout = globalThis.setTimeout;
    let turns = 0;
    t.mock.method(globalThis, "setTimeout", (callback: () => void, milliseconds?: number) => timeout(() => {
      if (milliseconds === 0 && ++turns === 2) controller.abort(reason);
      callback();
    }, milliseconds));
    await assert.rejects(session.exec('x="${@:0:12288}"; say unreachable', { signal: controller.signal }), error => error === reason);
    assert.equal(turns, 2);
  });
});
