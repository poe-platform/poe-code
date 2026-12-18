import assert from "node:assert/strict";
import { test } from "node:test";
import { ArrayOwner } from "../../src/shell/arrays/ledger.js";
import { Runtime } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

for (const keys of [false, true]) {
  test(`repeated quoted array ${keys ? "keys" : "values"} reuse stored byte lengths`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const value = "é💡".repeat(1024);
    const payloads: number[] = [];
    let expanding = false;
    let work = 0;
    const members = Runtime.prototype.arrayMembers;
    context.mock.method(Runtime.prototype, "arrayMembers", async function(this: Runtime, ...args: Parameters<typeof members>) {
      expanding = true;
      try { return await members.apply(this, args); }
      finally { expanding = false; }
    });
    const charge = ArrayOwner.prototype.chargeWork;
    context.mock.method(ArrayOwner.prototype, "chargeWork", function(this: ArrayOwner, units: number) {
      if (expanding) work += units;
      return charge.call(this, units);
    });
    const reserve = ArrayOwner.prototype.reserve;
    context.mock.method(ArrayOwner.prototype, "reserve", function(this: ArrayOwner, ...args: Parameters<typeof reserve>) {
      if (expanding && args[0]?.payload) payloads.push(args[0].payload);
      return reserve.apply(this, args);
    });
    const assignment = keys ? `declare -A a=([${value}]=value)` : `a=(${value})`;
    const mutation = keys ? `unset 'a[${value}]'; a[💡]=new` : "a[0]=💡";
    const result = await shell.exec(`${assignment}; for i in {1..3}; do : "\${${keys ? "!" : ""}a[@]}"; done; ${mutation}; : "\${${keys ? "!" : ""}a[@]}"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    assert.deepEqual(payloads, [6144, 6144, 6144, 4], "each expansion accounts for its current UTF-8 payload");
    assert.ok(work < 100, `expansion rescanned stored text: ${work} work units`);
  });
}

test("member expansion observes replacement, append, deletion, and sparse ordering", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec('a=([8]=last [2]=é [4]=middle); args "${a[@]}"; a[2]+=💡; a[8]=new; unset "a[4]"; args "${a[@]}"; args "${a[@]:3}" "${!a[@]}"');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, '["é","middle","last"]["é💡","new"]["new","2","8"]');
});

test("reused array cells still enforce the expansion payload limit", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  let assigned = false;
  shell.register({ name: "ready", execute() { assigned = true; return { exitCode: 0 }; } });
  for (const maxExpansionBytes of [16, 24]) {
    assigned = false;
    const result = await shell.exec('a=(é💡); ready; : "${a[@]}"', { limits: { maxExpansionBytes, maxExpansionFields: 100 } });
    assert.equal(assigned, true, "the stored array fits before expansion");
    assert.equal(result.stdout, "");
    assert.equal(result.exitCode, maxExpansionBytes === 16 ? 1 : 0);
    assert.equal(result.stderr, maxExpansionBytes === 16 ? "shell: line 1: indexed array: private payload limit exceeded\n" : "");
  }
});
