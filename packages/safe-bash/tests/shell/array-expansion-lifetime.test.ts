import assert from "node:assert/strict";
import { test } from "node:test";
import { getCommandArguments } from "../../src/contracts/index.js";
import { shellValueBytes } from "../../src/contracts/value.js";
import { ArrayLedger } from "../../src/shell/arrays/ledger.js";
import { setup } from "./helpers.js";

for (const expression of ['"${a[@]}"', '"${!a[@]}"', '"${a[@]:1:2}"']) {
  test(`array expansion releases temporary reservations after commands: ${expression}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const ledgers = new Set<ArrayLedger>();
    const reserve = ArrayLedger.prototype.reserve;
    context.mock.method(ArrayLedger.prototype, "reserve", function(this: ArrayLedger, ...args: Parameters<typeof reserve>) {
      ledgers.add(this);
      return reserve.apply(this, args);
    });
    const snapshots: number[][] = [];
    shell.register({ name: "sample", execute() {
      const used = [0, 0, 0, 0, 0, 0, 0];
      for (const ledger of ledgers) ledger.snapshot().used.forEach((value, index) => { used[index]! += value; });
      snapshots.push(used);
      return { exitCode: 0 };
    } });
    const result = await shell.exec(`a=([2]=first [4]=é [8]=last); for i in {1..5}; do : ${expression}; sample; done; args "\${a[@]}"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '["first","é","last"]');
    assert.equal(snapshots.length, 5);
    for (const snapshot of snapshots.slice(1)) {
      assert.deepEqual(snapshot.slice(0, 4), snapshots[0]!.slice(0, 4), "completed commands retain only array storage");
      assert.ok(snapshot[4]! > snapshots[0]![4]!, "allocated bytes remain cumulative");
      assert.ok(snapshot[5]! > snapshots[0]![5]!, "allocated slots remain cumulative");
      assert.ok(snapshot[6]! > snapshots[0]![6]!, "work remains cumulative");
    }
  });
}

for (const failure of [false, true]) {
  test(`array arguments retain reservations and raw bytes through invocation, failure=${failure}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const ledgers = new Set<ArrayLedger>();
    const reserve = ArrayLedger.prototype.reserve;
    context.mock.method(ArrayLedger.prototype, "reserve", function(this: ArrayLedger, ...args: Parameters<typeof reserve>) {
      ledgers.add(this);
      return reserve.apply(this, args);
    });
    const payloads: number[] = [];
    let received = 0;
    shell.register({ name: "consume", async execute(command) {
      const payload = () => [...ledgers].reduce((sum, ledger) => sum + ledger.snapshot().used[2]!, 0);
      const before = payload();
      await Promise.resolve();
      assert.equal(payload(), before, "the command still owns its argument reservations");
      const values = getCommandArguments(command).values;
      assert.deepEqual(values.map(value => Buffer.from(shellValueBytes(value)).toString("hex")), ["ff", "c3a9", "fe"]);
      received++;
      payloads.push(before);
      if (failure) throw new Error("consumer failed");
      return { exitCode: 0 };
    } });
    shell.register({ name: "sample", execute() {
      payloads.push([...ledgers].reduce((sum, ledger) => sum + ledger.snapshot().used[2]!, 0));
      return { exitCode: 0 };
    } });
    const result = await shell.exec(`a=([8]=$'\\xfe' [2]=$'\\xff' [4]=é); for i in {1..3}; do consume "\${a[@]}"; sample; done`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(received, 3, result.stderr);
    assert.equal(result.stderr === "", !failure, result.stderr);
    assert.equal(payloads.length, 6);
    assert.ok(payloads[0]! > payloads[1]!, "reservations remain live until the consumer finishes");
    assert.deepEqual(payloads.slice(2), [...payloads.slice(0, 2), ...payloads.slice(0, 2)], "success and failure both release temporary payloads");
    for (const ledger of ledgers) assert.deepEqual(ledger.snapshot().used.slice(0, 4), [0, 0, 0, 0], "execution teardown releases retained arrays too");
  });
}
