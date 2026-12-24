import assert from "node:assert/strict";
import { test } from "node:test";
import { registerInternalYieldCheckpoint, registerYieldCheckpoint } from "../../src/contracts/yield.js";
import { Runtime } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

test("getopts checkpoints on timer-backed hosts", async context => {
  const immediate = globalThis.setImmediate;
  Reflect.set(globalThis, "setImmediate", undefined);
  context.after(() => { Reflect.set(globalThis, "setImmediate", immediate); });
  const { shell } = setup();
  context.after(() => shell.dispose());

  for (const count of [50, 500, 1000]) {
    await context.test(`${count} cached flags amortize timer turns`, async t => {
      const timers = t.mock.method(globalThis, "setTimeout");
      const result = await shell.exec(`set -- ${"-a ".repeat(count)}end; k=0; while getopts a flag; do ((++k)); done; say "$k:$OPTIND:\${OPTARG-unset}"`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `${count}:${count + 1}:unset\n`);
      const turns = timers.mock.calls.filter(call => call.arguments[1] === 0).length;
      t.diagnostic(`${count} flags: ${turns} timer turns`);
      assert.ok(turns > 0 && turns < count / 4, `${turns} timer turns for ${count} flags`);
    });
  }

  await context.test("cached short scans keep yielding within a loop", async t => {
    const { shell: loopShell, commands } = setup();
    t.after(() => loopShell.dispose());
    let armed = false;
    let scans = 0;
    const positions: number[] = [];
    commands.register({ name: "arm", execute() { armed = true; return { exitCode: 0 }; } });
    loopShell.use(async (command, next) => {
      if (armed && command.command === "getopts") scans++;
      return next();
    });
    const timeout = globalThis.setTimeout;
    t.mock.method(globalThis, "setTimeout", (callback: () => void, milliseconds?: number) => {
      if (armed && milliseconds === 0) positions.push(scans);
      return timeout(callback, milliseconds);
    });
    const result = await loopShell.exec(`set -- ${"-a ".repeat(256)}; getopts a flag; arm; while getopts a flag; do :; done`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(scans, 256);
    assert.ok(positions.length > 0);
    let previous = 0;
    for (const position of [...positions, scans]) {
      assert.ok(position - previous <= 64, `no yield between scans ${previous} and ${position}`);
      previous = position;
    }
  });

  await context.test("small scans preserve clustered flags and attached and separate OPTARG", async t => {
    const timers = t.mock.method(globalThis, "setTimeout");
    const result = await shell.exec('set -- -abattached -b separate end; while getopts ab: flag; do say "$flag:$OPTIND:${OPTARG-unset}"; done; say "$flag:$OPTIND:${OPTARG-unset}"');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "a:1:unset\nb:2:attached\nb:4:separate\n?:4:unset\n");
    assert.equal(timers.mock.calls.filter(call => call.arguments[1] === 0).length, 0);
  });

  await context.test("pending steps do not leak between executions or shells", async t => {
    const timers = t.mock.method(globalThis, "setTimeout");
    const other = setup().shell;
    t.after(() => other.dispose());
    const session = shell.createSession();
    for (let index = 0; index < 24; index++) {
      const results = await Promise.all([session.exec('OPTIND=1; getopts a flag -a'), other.exec('getopts a flag -a')]);
      for (const result of results) {
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
      }
    }
    assert.equal(timers.mock.calls.filter(call => call.arguments[1] === 0).length, 0);
  });

  await context.test("large scans yield to timer cancellation", async t => {
    const controller = new AbortController();
    const reason = new Error("cancel long getopts scan");
    const { shell: longScanShell } = setup();
    t.after(() => longScanShell.dispose());
    longScanShell.use(async (command, next) => {
      if (command.command === "getopts") Object.defineProperty(command, "args", { value: ["a".repeat(4096), "flag", "-a"] });
      return next();
    });
    const timeout = globalThis.setTimeout;
    let turns = 0;
    t.mock.method(globalThis, "setTimeout", (callback: () => void, milliseconds?: number) => timeout(() => {
      if (milliseconds === 0 && ++turns === 2) controller.abort(reason);
      callback();
    }, milliseconds));
    await assert.rejects(longScanShell.exec('getopts a flag -a', { signal: controller.signal }), error => error === reason);
    assert.equal(turns, 2);
  });

  for (const [kind, register] of [["host", registerYieldCheckpoint], ["budget", registerInternalYieldCheckpoint]] as const) {
    await context.test(`small scans retain ${kind} checkpoints and their cancellation reason`, async t => {
      const controller = new AbortController();
      const reason = new Error(`${kind} checkpoint cancellation`);
      let checkpoints = 0;
      const builtin = Runtime.prototype.builtin;
      t.mock.method(Runtime.prototype, "builtin", function (this: Runtime, ...args: Parameters<Runtime["builtin"]>) {
        if (args[0].command === "getopts") register(this.signal, () => {
          checkpoints++;
          controller.abort(reason);
        });
        return builtin.apply(this, args);
      });
      await assert.rejects(shell.exec('getopts a flag -a', { signal: controller.signal }), error => error === reason);
      assert.equal(checkpoints, 1);
    });
  }
});
