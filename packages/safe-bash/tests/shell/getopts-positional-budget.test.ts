import assert from "node:assert/strict";
import { test } from "node:test";
import { StateMonitor, stateMonitor } from "../../src/shell/arrays/state.js";
import { Runtime } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

for (const extra of [4, 2]) {
  test(`positional getopts validation stays linear with ${extra} spare fields`, async t => {
    const count = 64;
    let admissions = 0;
    let characterChecks = 0;
    const includes = String.prototype.includes;
    const charCodeAt = String.prototype.charCodeAt;
    t.mock.method(String.prototype, "includes", function (this: string, ...args: Parameters<typeof includes>) {
      if (this === "-a" && args[0] === "\0") admissions++;
      return includes.apply(this, args);
    });
    t.mock.method(String.prototype, "charCodeAt", function (this: string, index: number) {
      if (this === "-a") characterChecks++;
      return charCodeAt.call(this, index);
    });
    const { shell } = setup({ limits: { maxExpansionFields: count + extra } });
    t.after(() => shell.dispose());
    const result = await shell.exec(`set -- ${"-a ".repeat(count)}; while getopts a opt; do :; done; say "$OPTIND"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${count + 1}\n`);
    assert.equal(admissions, count);
    assert.ok(characterChecks <= 16 * count, `${characterChecks} character checks for ${count} flags`);
  });
}

test("compact positional validation survives resets and invalidates on shift and replacement", async t => {
  const { shell } = setup({ limits: { maxExpansionFields: 66, maxExpansionBytes: 512 } });
  t.after(() => shell.dispose());
  const result = await shell.exec(`set -- skip -ab -c ${"-a ".repeat(61)}
shift
getopts abc opt; say "$opt:$OPTIND"
getopts abc opt; say "$opt:$OPTIND"
OPTIND=1; getopts abc opt; say "$opt:$OPTIND"
shift; OPTIND=1; getopts abc opt; say "$opt:$OPTIND"
set -- -d ${"-a ".repeat(63)}
OPTIND=1; getopts ad opt; say "$opt:$OPTIND"`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "a:1\nb:2\na:1\nc:2\nd:2\n");
});

for (const cancel of [false, true]) {
  test(`compact positional cache releases accounting on ${cancel ? "cancellation" : "completion"}`, async t => {
    const { shell, commands } = setup({ limits: { maxExpansionFields: 66 } });
    t.after(() => shell.dispose());
    const controller = new AbortController();
    const reason = new Error("cancel compact positional scan");
    let monitor: StateMonitor | undefined;
    const retain = StateMonitor.prototype.retainGetoptsInput;
    t.mock.method(StateMonitor.prototype, "retainGetoptsInput", function (this: StateMonitor, ...args: Parameters<StateMonitor["retainGetoptsInput"]>) {
      monitor = stateMonitor(this.raw);
      assert.equal(args[1].args, this.proxy.positional);
      const retained = retain.apply(this, args);
      assert.equal(retained, true);
      assert.deepEqual(this.session.values.usage, { bytes: 256, slots: 2 });
      return retained;
    });
    commands.register({ name: "stop", execute() { if (cancel) controller.abort(reason); return { exitCode: 0 }; } });
    const execution = shell.exec(`set -- ${"-a ".repeat(64)}; getopts a opt; stop`, { signal: controller.signal });
    if (cancel) await assert.rejects(execution, error => error === reason);
    else assert.equal((await execution).exitCode, 0);
    assert.ok(monitor);
    assert.equal(monitor.getoptsInput, undefined);
    assert.deepEqual(monitor.session.values.usage, { bytes: 0, slots: 0 });
  });
}

test("compact positional validation rejects changed trailing NUL before advancing", async t => {
  const { shell } = setup({ limits: { maxExpansionFields: 66 } });
  t.after(() => shell.dispose());
  const builtin = Runtime.prototype.builtin;
  let calls = 0;
  t.mock.method(Runtime.prototype, "builtin", async function (this: Runtime, ...args: Parameters<Runtime["builtin"]>) {
    if (args[0].command === "getopts" && ++calls === 2) {
      const monitor = stateMonitor(args[1])!;
      assert.ok(monitor.getoptsInput);
      args[1].positional[63] = "late\0bad";
      assert.equal(monitor.getoptsInput, undefined);
    }
    return builtin.apply(this, args);
  });
  const result = await shell.exec(`set -- -ab ${"-a ".repeat(63)}; getopts ab opt; getopts ab opt; say "$?:$opt:$OPTIND"`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "2:a:1\n");
  assert.ok(result.stderr.includes("arguments must be strings without NUL"));
});
