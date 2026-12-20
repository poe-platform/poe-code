import assert from "node:assert/strict";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";
import { stateMonitor } from "../../src/shell/arrays/state.js";
import { Runtime } from "../../src/shell/runtime.js";

for (const calls of [2, 20]) {
  test(`scalar shadowing scans each outer payload once across ${calls} calls`, async context => {
    const values = ["a".repeat(1024), "é🙂".repeat(2048)];
    const scans = new Map(values.map(value => [value, 0]));
    const codePointAt = String.prototype.codePointAt;
    context.mock.method(String.prototype, "codePointAt", function (this: string, position: number) {
      if (scans.has(this)) scans.set(this, scans.get(this)! + 1);
      return codePointAt.call(this, position);
    });
    const { shell } = setup({ limits: { maxExpansionBytes: 65536, maxExpansionFields: 4096 } });
    context.after(() => shell.dispose());
    const result = await shell.exec(`
      a=(unrelated)
      f() { local v=x; }
      v='${values[0]}'; for ((i=0; i<${calls}; i++)); do f; done; say "$v"
      v='${values[1]}'; for ((i=0; i<${calls}; i++)); do f; done; say "$v"
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, values.join("\n") + "\n");
    for (const value of values) assert.ok(scans.get(value)! <= value.length, `rescanned ${value.length}-unit payload: ${scans.get(value)} code points`);
  });
}

test("nested scalar shadows restore changed raw bytes and release their ownership", async context => {
  const { shell } = setup({ limits: { maxExpansionBytes: 16384, maxExpansionFields: 256 } });
  for (const command of basicCommands()) shell.commands.register(command);
  context.after(() => shell.dispose());
  const prepare = Runtime.prototype.prepareVariable;
  let monitor: ReturnType<typeof stateMonitor>;
  context.mock.method(Runtime.prototype, "prepareVariable", async function (this: Runtime, ...args: Parameters<Runtime["prepareVariable"]>) {
    monitor = stateMonitor(args[0]);
    return prepare.apply(this, args);
  });
  const result = await shell.exec(String.raw`
    a=(unrelated)
    inner() { local v=$'\xfd'; return 7; }
    outer() { local v=$'\xfe'; inner; printf '%s' "$v"; }
    v=$'\xff'; outer; printf '%s' "$v"
    v=$'\xfc'; outer; printf '%s' "$v"
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(result.stdoutBytes, Uint8Array.of(254, 255, 254, 252));
  assert.deepEqual(monitor!.session.values.usage, { bytes: 0, slots: 0 });
  assert.deepEqual(monitor!.session.ledger.snapshot().used.slice(0, 4), [0, 0, 0, 0]);
});

for (const cancelled of [false, true]) test(`a failing function restores its caller scalar before execution cleanup (cancelled: ${cancelled})`, async context => {
  const { shell, commands } = setup({ limits: { maxExpansionBytes: 16384, maxExpansionFields: 256 } });
  context.after(() => shell.dispose());
  const reason = new Error("function failed");
  const controller = new AbortController();
  commands.register({ name: "fail", execute() {
    if (cancelled) controller.abort(reason);
    throw reason;
  } });
  const observed: string[] = [];
  let monitor: ReturnType<typeof stateMonitor>;
  const simple = Runtime.prototype.simple;
  context.mock.method(Runtime.prototype, "simple", async function (this: Runtime, ...args: Parameters<Runtime["simple"]>) {
    try { return await simple.apply(this, args); }
    finally {
      if (args[0].words.some(word => word.plain === "f")) {
        observed.push(args[1].variables.v!);
        monitor = stateMonitor(args[1]);
      }
    }
  });
  const execution = shell.exec('a=(unrelated); v=outer; f() { local v=inner; fail; }; f', { signal: controller.signal });
  if (cancelled) await assert.rejects(execution, error => error === reason);
  else {
    const result = await execution;
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("internal error"), result.stderr);
  }
  assert.deepEqual(observed, ["outer"]);
  assert.deepEqual(monitor!.session.values.usage, { bytes: 0, slots: 0 });
  assert.deepEqual(monitor!.session.ledger.snapshot().used.slice(0, 4), [0, 0, 0, 0]);
});
