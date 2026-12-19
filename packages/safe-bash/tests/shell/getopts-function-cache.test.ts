import { setup } from "./helpers.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { StateMonitor, stateMonitor } from "../../src/shell/arrays/state.js";
import type { GetoptsInput } from "../../src/shell/getopts.js";
import { ValueScope } from "../../src/shell/value-state.js";

for (const bounded of [false, true]) {
  for (const handler of [":", "handle"] as const) {
    test(`getopts snapshots caller arguments once with ${handler} (${bounded ? "bounded" : "unlimited"})`, async t => {
      const freeze = Object.freeze;
      let snapshots = 0;
      t.mock.method(Object, "freeze", (value: unknown) => {
        if (Array.isArray(value) && value.length === 100 && value[0] === "-a") snapshots++;
        return freeze(value);
      });
      const { shell } = setup(bounded ? { limits: { maxExpansionBytes: 16384 } } : {});
      t.after(() => shell.dispose());
      const result = await shell.exec(`handle(){ :; }; set -- ${"-a ".repeat(100)}; for idx in {1..40}; do getopts a flag || break; ${handler}; done; say "$# $OPTIND"`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "100 41\n");
      assert.equal(snapshots, 1);
    });
  }
}

test("nested function caches stay isolated and caller argument changes invalidate its restored cache", async t => {
  const retained: { input: GetoptsInput; scope: ValueScope; closed: boolean }[] = [];
  const retain = StateMonitor.prototype.retainGetoptsInput;
  const close = ValueScope.prototype.close;
  let monitor: StateMonitor | undefined;
  t.mock.method(StateMonitor.prototype, "retainGetoptsInput", function (this: StateMonitor, ...args: Parameters<StateMonitor["retainGetoptsInput"]>) {
    const result = retain.apply(this, args);
    assert.equal(result, true);
    monitor = stateMonitor(this.raw);
    retained.push({ input: args[1], scope: args[2], closed: false });
    if (args[1].args[0] === "-z") {
      assert.equal(retained.length, 3);
      assert.ok(retained.every(entry => !entry.closed), "both caller frames keep their snapshots alive");
    }
    return result;
  });
  t.mock.method(ValueScope.prototype, "close", function (this: ValueScope) {
    close.call(this);
    for (const entry of retained) if (entry.scope === this) entry.closed = true;
  });
  const { shell } = setup({ limits: { maxExpansionBytes: 16384 } });
  t.after(() => shell.dispose());
  const result = await shell.exec(`set -- skip -abc -d; shift
getopts abc flag; say "$flag:$OPTIND"
inner(){ local OPTIND=1; getopts z item; say "$item:$OPTIND"; }
handle(){
  local OPTIND=1
  getopts xy item; say "$item:$OPTIND"
  inner -z
  getopts xy item; say "$item:$OPTIND"
  set -- -q; OPTIND=1; getopts q item; say "$item:$OPTIND"
  return 7
}
handle -xy; say "handler:$?"
getopts abc flag; say "$flag:$OPTIND"
shift; OPTIND=1; getopts d flag; say "$flag:$OPTIND"
set -- -e; OPTIND=1; getopts e flag; say "$flag:$OPTIND"`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "a:1\nx:1\nz:2\ny:2\nq:2\nhandler:7\nb:1\nd:2\ne:2\n");
  assert.deepEqual(retained.map(entry => entry.input.args), [["-abc", "-d"], ["-xy"], ["-z"], ["-q"], ["-d"], ["-e"]]);
  assert.ok(retained.every(entry => entry.closed));
  assert.equal(monitor!.getoptsInput, undefined);
  assert.deepEqual(monitor!.session.values.usage, { bytes: 0, slots: 0 });
});

test("cancellation inside a function releases the suspended caller snapshot", async t => {
  const abort = new AbortController();
  const { shell, commands } = setup({ limits: { maxExpansionBytes: 16384 } });
  t.after(() => shell.dispose());
  let monitor: StateMonitor | undefined;
  const retain = StateMonitor.prototype.retainGetoptsInput;
  t.mock.method(StateMonitor.prototype, "retainGetoptsInput", function (this: StateMonitor, ...args: Parameters<StateMonitor["retainGetoptsInput"]>) {
    monitor = stateMonitor(this.raw);
    return retain.apply(this, args);
  });
  const reason = new Error("cancel inside function");
  commands.register({ name: "cancel", execute() { abort.abort(reason); return { exitCode: 0 }; } });
  await assert.rejects(shell.exec("set -- -ab; getopts ab flag; handle(){ local OPTIND=1; getopts x item; cancel; }; handle -x", { signal: abort.signal }), error => error === reason);
  assert.equal(monitor!.getoptsInput, undefined);
  assert.deepEqual(monitor!.session.values.usage, { bytes: 0, slots: 0 });
});
