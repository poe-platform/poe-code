import { setup } from "./helpers.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { snapshotState, stateMonitor, trackState } from "../../src/shell/arrays/state.js";
import { InvocationScope } from "../../src/shell/cleanup.js";
import { RootShellState, type State } from "../../src/shell/runtime.js";

test("completed subshells release wrapper reservations within a small field budget", async context => {
  const { shell } = setup({ limits: { maxExpansionFields: 256, maxExpansionBytes: 1048576 } });
  context.after(() => shell.dispose());
  const result = await shell.exec('a=(ok); for i in {1..40}; do ( : ) || break; done; say "$i ${a[0]}"');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "40 ok\n");
});

function clone(state: State): State {
  const raw = stateMonitor(state)!.raw;
  return Object.assign(new RootShellState("/", {}, new Set(), undefined), raw, {
    variables: { ...raw.variables },
    exported: new Set(raw.exported),
    readonlyVariables: new Set(raw.readonlyVariables),
    variableAttributes: new Map(raw.variableAttributes),
    _functions: new Map(raw.functions),
  });
}

for (const mode of ["guest", "internal", "promoted"] as const) {
  test(`child wrappers stay charged until their own monitor closes: ${mode}`, async context => {
    const scope = new InvocationScope();
    context.after(() => scope.close());
    const parent = trackState(new RootShellState("/", { value: "parent" }, new Set(), undefined), {
      limits: { maxExpansionFields: 256, maxExpansionBytes: 1048576 },
    }, scope);
    const monitor = stateMonitor(parent)!;
    monitor.activate(mode !== "guest");
    const signal = new AbortController().signal;
    // Warm the parent's lazy wrappers before measuring child lifetimes.
    const warm = await snapshotState(parent, () => clone(parent), signal);
    if (mode === "promoted") stateMonitor(warm)!.activate();
    stateMonitor(warm)!.closeValues();
    assert.equal(parent.variables.value, "parent");
    const ledgers = [monitor.session.internal, monitor.session.ledger];
    const baseline = ledgers.map(ledger => ledger.snapshot().used);
    for (let iteration = 0; iteration < 3; iteration++) {
      const first = await snapshotState(parent, () => clone(parent), signal);
      const firstMonitor = stateMonitor(first)!;
      if (mode === "promoted") firstMonitor.activate();
      first.variables.value = "child";
      void first.locals;
      void first.variableAttributes;
      void first.readonlyVariables;
      const live = ledgers.map(ledger => ledger.snapshot().used);
      const second = await snapshotState(parent, () => clone(parent), signal);
      const secondMonitor = stateMonitor(second)!;
      if (mode === "promoted") secondMonitor.activate();
      second.variables.value = "sibling";
      void second.locals;
      void second.variableAttributes;
      void second.readonlyVariables;
      assert.ok(ledgers.some((ledger, index) => ledger.snapshot().used[1]! > live[index]![1]!));
      secondMonitor.closeValues();
      for (const [index, ledger] of ledgers.entries()) {
        assert.deepEqual(ledger.snapshot().used.slice(0, 4), live[index]!.slice(0, 4), "closing a sibling preserves live child charges");
      }
      assert.equal(first.variables.value, "child");
      assert.equal(parent.variables.value, "parent");
      firstMonitor.closeValues();
      firstMonitor.closeValues();
      for (const [index, ledger] of ledgers.entries()) {
        assert.deepEqual(ledger.snapshot().used.slice(0, 4), baseline[index]!.slice(0, 4), "each child returns live usage to the parent baseline");
      }
    }
    assert.ok(ledgers.some((ledger, index) => ledger.snapshot().used[4]! > baseline[index]![4]!), "allocated bytes remain cumulative");
    assert.ok(ledgers.some((ledger, index) => ledger.snapshot().used[5]! > baseline[index]![5]!), "allocated slots remain cumulative");
    assert.ok(ledgers.some((ledger, index) => ledger.snapshot().used[6]! > baseline[index]![6]!), "work remains cumulative");
  });
}

test("snapshot preparation errors release child wrappers before the parent closes", async context => {
  const scope = new InvocationScope();
  context.after(() => scope.close());
  const parent = trackState(new RootShellState("/", { value: "parent" }, new Set(), undefined), {
    limits: { maxExpansionFields: 256, maxExpansionBytes: 1048576 },
  }, scope);
  const monitor = stateMonitor(parent)!;
  const ledger = monitor.activate().owner.ledger;
  const signal = new AbortController().signal;
  const warm = await snapshotState(parent, () => clone(parent), signal);
  stateMonitor(warm)!.closeValues();
  const baseline = ledger.snapshot().used.slice(0, 4);
  const failure = new Error("child preparation failed");
  for (let iteration = 0; iteration < 3; iteration++) {
    await assert.rejects(snapshotState(parent, () => clone(parent), signal, async child => {
      child.variables.value = "child";
      void child.locals;
      void child.variableAttributes;
      void child.readonlyVariables;
      throw failure;
    }), error => error === failure);
    assert.deepEqual(ledger.snapshot().used.slice(0, 4), baseline);
    assert.equal(parent.variables.value, "parent");
  }
});
