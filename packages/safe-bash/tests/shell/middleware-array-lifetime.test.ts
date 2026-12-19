import assert from "node:assert/strict";
import { test } from "node:test";
import { ArrayLedger } from "../../src/shell/arrays/ledger.js";
import { setup } from "./helpers.js";

test("middleware array overlays release payload between sequential commands", async context => {
  const { shell } = setup({ limits: { maxExpansionBytes: 65536, maxExpansionFields: 10000 } });
  context.after(() => shell.dispose());
  let calls = 0;
  shell.use((command, next) => {
    if (command.command === "let") {
      calls++;
      command.env.labels = "x".repeat(4096);
    }
    return next();
  });
  const result = await shell.exec('labels=(first second); for i in {1..50}; do let i || break; done; say "$i ${labels[0]} ${labels[1]}"');
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal(calls, 50);
  assert.equal(result.stdout, "50 first second\n");
});

for (const failure of [false, true]) {
  test(`middleware array payload stays charged until command cleanup, failure=${failure}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const ledgers = new Set<ArrayLedger>();
    const reserve = ArrayLedger.prototype.reserve;
    context.mock.method(ArrayLedger.prototype, "reserve", function(this: ArrayLedger, ...args: Parameters<typeof reserve>) {
      ledgers.add(this);
      return reserve.apply(this, args);
    });
    const payload = () => [...ledgers].reduce((sum, ledger) => sum + ledger.snapshot().used[2]!, 0);
    const idle: number[] = [];
    const active: number[] = [];
    shell.use((command, next) => {
      if (command.command === "consume") command.env.labels = "é".repeat(2048);
      return next();
    });
    shell.register({ name: "sample", execute() {
      idle.push(payload());
      return { exitCode: 0 };
    } });
    shell.register({ name: "consume", async execute(command) {
      const before = payload();
      assert.equal(command.env.labels, "é".repeat(2048));
      assert.ok(before >= idle.at(-1)! + 4096, "the active overlay retains its UTF-8 payload charge");
      await Promise.resolve();
      assert.equal(payload(), before);
      active.push(before);
      if (failure) throw new Error("consumer failed");
      return { exitCode: 0 };
    } });
    const result = await shell.exec('labels=([2]=first [8]=second); for i in {1..3}; do sample; consume; sample; done; args "${!labels[@]}" "${labels[@]}"');
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr === "", !failure, result.stderr);
    assert.equal(result.stdout, '["2","8","first","second"]');
    assert.equal(active.length, 3);
    assert.ok(active.every(value => value === active[0]), "active payload stays bounded across commands");
    assert.equal(idle.length, 6);
    assert.ok(idle.every(value => value === idle[0]), "cleanup releases each overlay on success and failure");
  });
}

test("failed middleware preparation releases earlier payloads and saved bindings", async context => {
  const { shell } = setup({ limits: { maxExpansionBytes: 65536, maxExpansionFields: 10000 } });
  context.after(() => shell.dispose());
  const ledgers = new Set<ArrayLedger>();
  const reserve = ArrayLedger.prototype.reserve;
  context.mock.method(ArrayLedger.prototype, "reserve", function(this: ArrayLedger, ...args: Parameters<typeof reserve>) {
    ledgers.add(this);
    return reserve.apply(this, args);
  });
  const snapshots: number[][] = [];
  shell.use((command, next) => {
    if (command.command === "consume") {
      command.env.labels = "x".repeat(4096);
      command.env.other = "y".repeat(65536);
    }
    return next();
  });
  shell.register({ name: "consume", execute() { assert.fail("over-budget overlays must not execute"); } });
  shell.register({ name: "sample", execute() {
    const used = [0, 0, 0];
    for (const ledger of ledgers) ledger.snapshot().used.slice(0, 3).forEach((value, index) => { used[index]! += value; });
    snapshots.push(used);
    return { exitCode: 0 };
  } });
  const result = await shell.exec('labels=([2]=first [8]=second); other=(third fourth); for i in {1..3}; do sample; consume; sample; done; args "${!labels[@]}" "${labels[@]}" "${other[@]}"');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, 'shell: line 1: indexed array: private payload limit exceeded\n'.repeat(3));
  assert.equal(result.stdout, '["2","8","first","second","third","fourth"]');
  assert.equal(snapshots.length, 6);
  for (const snapshot of snapshots) assert.equal(snapshot[2], snapshots[0]![2], "partial preparation releases all temporary payload");
  for (const snapshot of snapshots.slice(2)) assert.deepEqual(snapshot, snapshots[1], "repeated failures retain no additional binding slots");
});

test("nested middleware overlays retain outer payload until each array is restored", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const ledgers = new Set<ArrayLedger>();
  const reserve = ArrayLedger.prototype.reserve;
  context.mock.method(ArrayLedger.prototype, "reserve", function(this: ArrayLedger, ...args: Parameters<typeof reserve>) {
    ledgers.add(this);
    return reserve.apply(this, args);
  });
  const payloads: number[] = [];
  const values: string[][] = [];
  shell.use((command, next) => {
    if (command.command === "outer") command.env.labels = "x".repeat(4096);
    if (command.command === "inner") command.env.other = "y".repeat(2048);
    return next();
  });
  shell.register({ name: "sample", execute(command) {
    payloads.push([...ledgers].reduce((sum, ledger) => sum + ledger.snapshot().used[2]!, 0));
    values.push([command.env.labels ?? "", command.env.other ?? ""]);
    return { exitCode: 0 };
  } });
  const result = await shell.exec('labels=([2]=first [8]=second); other=(third fourth); inner() { sample; }; outer() { sample; inner; sample; }; sample; outer; sample; args "${!labels[@]}" "${labels[@]}" "${other[@]}"');
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, '["2","8","first","second","third","fourth"]');
  assert.deepEqual(values, [["", ""], ["x".repeat(4096), ""], ["x".repeat(4096), "y".repeat(2048)], ["x".repeat(4096), ""], ["", ""]]);
  assert.equal(payloads.length, 5);
  assert.ok(payloads[1]! >= payloads[0]! + 4096);
  assert.ok(payloads[2]! >= payloads[1]! + 2048);
  assert.equal(payloads[3], payloads[1], "inner cleanup preserves the outer reservation");
  assert.equal(payloads[4], payloads[0], "outer cleanup releases its reservation");
});
