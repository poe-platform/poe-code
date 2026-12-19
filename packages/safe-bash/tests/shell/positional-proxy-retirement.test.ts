import { setup } from "./helpers.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { stateMonitor, trackState } from "../../src/shell/arrays/state.js";
import { InvocationScope } from "../../src/shell/cleanup.js";
import type { State } from "../../src/shell/runtime.js";

for (const count of [20, 200]) {
  test(`replacing and shifting two arguments stays bounded across ${count} iterations`, async t => {
    const { shell } = setup({ limits: { maxExpansionFields: 128, maxExpansionBytes: 65536 } });
    t.after(() => shell.dispose());
    const result = await shell.exec(`a=(ok); for ((i=1;i<=${count};i++)); do set -- a "$i"; shift || break; v=$1; done; say "$v \${a[0]}"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${count} ok\n`);
  });
}

for (const activation of ["before", "after", "internal"] as const) {
  test(`saved positional wrappers remain charged until restoration (${activation} enrollment)`, async t => {
    const scope = new InvocationScope();
    t.after(() => scope.close());
    const state = trackState({ variables: {}, positional: ["caller"], locals: [] } as unknown as State,
      { limits: { maxExpansionFields: 128, maxExpansionBytes: 65536 } }, scope);
    const monitor = stateMonitor(state)!;
    if (activation !== "after") monitor.activate(activation === "internal");
    const caller = state.positional;
    const callerPermit = monitor.restoration(true);
    state.positional = ["outer"];
    const outer = state.positional;
    const outerPermit = monitor.restoration(true);
    state.positional = ["inner"];
    assert.equal(state.positional[0], "inner");
    if (activation === "after") {
      for (let i = 0; i < 200; i++) {
        state.positional = [String(i)];
        assert.equal(state.positional[0], String(i));
      }
    }
    monitor.activate();
    const ledger = monitor.session.ledger;
    const initial = ledger.snapshot().used;
    if (activation === "after") assert.ok(initial[5]! >= 406, "late enrollment charges retired allocations without retaining their live slots");
    for (let i = 0; i < 200; i++) {
      state.positional = [String(i)];
      assert.equal(state.positional[0], String(i));
      assert.equal(ledger.snapshot().used[1], initial[1], "only current and saved lists retain Map slots");
    }
    assert.ok(ledger.snapshot().used[5]! > initial[5]!, "cumulative allocation accounting still grows");
    outerPermit.apply(() => { state.positional = outer; });
    assert.equal(state.positional, outer, "restoration reuses the saved proxy");
    assert.equal(ledger.snapshot().used[1], initial[1]! - 2);
    callerPermit.apply(() => { state.positional = caller; });
    assert.equal(state.positional, caller);
    assert.equal(ledger.snapshot().used[1], initial[1]! - 4);
    monitor.closeValues();
    assert.equal(ledger.snapshot().used[1], 0);
    assert.equal(monitor.session.internal.snapshot().used[1], 0);
  });
}

test("repeated set and shift invalidate getopts while preserving nested caller arguments", async t => {
  const { shell } = setup({ limits: { maxExpansionFields: 128, maxExpansionBytes: 65536 } });
  t.after(() => shell.dispose());
  const result = await shell.exec(`
    a=(ok)
    set -- root ""
    inner() {
      set -- -ab -c
      OPTIND=1; getopts abc flag
      for ((i=0;i<200;i++)); do
        set -- -a -b
        shift
        v=$1
      done
      OPTIND=1; getopts abc flag
      say "$flag:$v:$i"
      set -- -c -a
      OPTIND=1; getopts abc flag; say "$flag"
      shift
      OPTIND=1; getopts abc flag; say "$flag"
      return 7
    }
    outer() {
      shift
      inner -x
      say "$?:$#:$1:$2"
    }
    outer discard outer tail
    say "$#:$1:$2:\${a[0]}"
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "b:-b:200\nc\na\n7:2:outer:tail\n2:root::ok\n");
});
