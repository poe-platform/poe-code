import assert from "node:assert/strict";
import { test } from "node:test";
import { ArrayLedger, ArrayOwner, type Charge } from "../../src/shell/arrays/ledger.js";
import { requireArrays, snapshotState, stateMonitor, trackState } from "../../src/shell/arrays/state.js";
import { InvocationScope } from "../../src/shell/cleanup.js";
import { RootShellState, type State } from "../../src/shell/runtime.js";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

test("pipeline snapshots admit unchanged positional arguments in batches", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const reserve = ArrayOwner.prototype.reserve;
  let argumentReservations = 0;
  context.mock.method(ArrayOwner.prototype, "reserve", function (this: ArrayOwner, charge: Charge) {
    if (charge.payload === 35 && charge.metadata === 32) argumentReservations++;
    return reserve.call(this, charge);
  });
  const codePointAt = String.prototype.codePointAt;
  let scanned = 0;
  context.mock.method(String.prototype, "codePointAt", function (this: string, offset: number) {
    if (this.length === 35 && this.startsWith("argarg")) scanned++;
    return codePointAt.call(this, offset);
  });
  const prefix = "arg".repeat(10);
  const result = await shell.exec(`set -- ${prefix}{10000..10255}; a=(item); for i in {1..4}; do : | :; done; say "$? $#"`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "0 256\n");
  assert.ok(scanned <= 2 * 256 * 35, `rescanned ${scanned} positional characters`);
  assert.ok(argumentReservations <= 256, `created ${argumentReservations} individual argument reservations`);
});

function trackedPositionals(positional: string[], bytes = 10000) {
  const scope = new InvocationScope();
  const raw = new RootShellState("/", Object.create(null) as Record<string, string>, new Set(), undefined);
  raw.positional = positional;
  const state = trackState(raw, { limits: { maxExpansionBytes: bytes, maxExpansionFields: 1000 } }, scope);
  requireArrays(state);
  return { state, scope };
}

function snapshot(state: State, signal = new AbortController().signal) {
  const raw = stateMonitor(state)!.raw;
  return snapshotState(state, () => Object.assign(
    new RootShellState("/", {}, new Set(), undefined), raw,
    { variables: { ...raw.variables }, positional: [...raw.positional], exported: new Set(raw.exported),
      readonlyVariables: new Set(raw.readonlyVariables), _functions: new Map(raw.functions) },
  ), signal);
}

test("positional snapshot costs follow mutations and stay owned by each child", async context => {
  const { state, scope } = trackedPositionals(["é", "💡", ""]);
  context.after(() => scope.close());
  const first = await snapshot(state);
  const ledger = stateMonitor(first)!.snapshotOwner!.ledger;
  const before = ledger.snapshot().used[2]!;
  const second = await snapshot(first);
  const secondPayload = ledger.snapshot().used[2]! - before;
  assert.ok(secondPayload >= 6);
  stateMonitor(second)!.closeValues();
  assert.equal(ledger.snapshot().used[2], before);
  first.positional[0] = "changed";
  const third = await snapshot(first);
  assert.deepEqual(third.positional, ["changed", "💡", ""]);
  assert.equal(ledger.snapshot().used[2]! - before, secondPayload + 5);
  assert.deepEqual(state.positional, ["é", "💡", ""]);
});

test("cached positional snapshots still enforce payload and work limits", async context => {
  const { state, scope } = trackedPositionals(["x".repeat(800)], 1024);
  context.after(() => scope.close());
  const first = await snapshot(state);
  await assert.rejects(snapshot(state), /payload limit exceeded/u);
  stateMonitor(first)!.closeValues();
  const next = await snapshot(state);
  stateMonitor(next)!.closeValues();

  const ledger = new ArrayLedger(1024, 1000);
  const owner = ArrayOwner.create(ledger);
  context.after(() => owner.close());
  const usage = ledger.snapshot();
  owner.chargeWork(usage.caps![6]! - usage.used[6]! - 16);
  await assert.rejects(stateMonitor(state)!.reservePositionalSnapshot(owner, new AbortController().signal), /work limit exceeded/u);
});

test("positional admission rejects cancellation and concurrent argument changes", async context => {
  const { state, scope } = trackedPositionals(["x".repeat(512)]);
  context.after(() => scope.close());
  const monitor = stateMonitor(state)!;
  const owner = requireArrays(state).owner;
  const pending = monitor.reservePositionalSnapshot(owner, new AbortController().signal);
  state.positional[0] = "replacement";
  await assert.rejects(pending, /stale state snapshot/u);
  const first = await snapshot(state);
  assert.deepEqual(first.positional, ["replacement"]);
  const controller = new AbortController();
  const reason = new Error("stop positional snapshot");
  controller.abort(reason);
  await assert.rejects(snapshot(state, controller.signal), error => error === reason);
  state.positional = ["x".repeat(512)];
  const during = new AbortController();
  const cancelled = monitor.reservePositionalSnapshot(owner, during.signal);
  during.abort(reason);
  await assert.rejects(cancelled, error => error === reason);
});

test("pipeline child shift and set preserve parent arguments and raw bytes", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.register(command);
  const result = await shell.exec(String.raw`
    set -- discard $'\xff' 'é' ''
    a=(item)
    : | :
    { shift; : | :; printf '<%s>' "$@"; set -- $'\xfe'; : | :; printf '<%s>' "$@"; } | pass
    printf '<%s>' "$@"
    shift
    : | :
    printf '<%s>' "$@"
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(result.stdoutBytes).toString("hex"),
    "3cff3e3cc3a93e3c3e3cfe3e" + "3c646973636172643e3cff3e3cc3a93e3c3e" + "3cff3e3cc3a93e3c3e");
});
