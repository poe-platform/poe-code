import { setup } from "./helpers.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Admission, ArrayFailure, ArrayOwner, type Charge } from "../../src/shell/arrays/ledger.js";
import { StateMonitor } from "../../src/shell/arrays/state.js";

for (const body of ["seen=$#", "seen=$#; return 7"]) {
  test(`completed function frames release metadata: ${body}`, async context => {
    const { shell } = setup({ limits: { maxExpansionFields: 160, maxExpansionBytes: 65536 } });
    context.after(() => shell.dispose());
    const result = await shell.exec(`a=(ok); f(){ ${body}; }; for i in {1..20}; do f {1..24}; done; say "$i $seen \${a[0]}"`);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "20 24 ok\n");
  });
}

test("nested function frames retain metadata until return without refunding cumulative charges", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const frames = new Set<Admission>();
  let released = 0;
  const reserve = ArrayOwner.prototype.reserve;
  context.mock.method(ArrayOwner.prototype, "reserve", function (this: ArrayOwner, charge: Charge) {
    const admission = reserve.call(this, charge);
    if (charge.metadata === 256 + 24 * 32 && charge.allocatedSlots === 25) frames.add(admission);
    return admission;
  });
  const release = Admission.prototype.release;
  context.mock.method(Admission.prototype, "release", function (this: Admission) {
    const frame = frames.delete(this);
    const before = frame ? this.ledger.snapshot().used : undefined;
    release.call(this);
    if (before) {
      const after = this.ledger.snapshot().used;
      assert.equal(after[3], before[3]! - this.metadata);
      assert.deepEqual(after.slice(4), before.slice(4));
      released++;
    }
  });
  const active: number[] = [];
  shell.register({ name: "sample", execute() {
    active.push(frames.size);
    return { exitCode: 0 };
  } });
  const result = await shell.exec('a=(caller); set -- caller; inner(){ local a=(inner); sample; return 7; }; outer(){ local a=(outer); sample; inner {1..24}; sample; say "$# ${a[0]}"; }; outer {1..24}; sample; say "$1 ${a[0]}"');
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "24 outer\ncaller caller\n");
  assert.deepEqual(active, [1, 2, 1, 0]);
  assert.equal(released, 2);
});

for (const failure of ["restoration", "positional"] as const) {
  test(`failed function ${failure} setup releases frame metadata`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    let frame: Admission | undefined;
    let released = false;
    const reserve = ArrayOwner.prototype.reserve;
    context.mock.method(ArrayOwner.prototype, "reserve", function (this: ArrayOwner, charge: Charge) {
      const admission = reserve.call(this, charge);
      if (charge.metadata === 256 + 24 * 32 && charge.allocatedSlots === 25) frame = admission;
      return admission;
    });
    const release = Admission.prototype.release;
    context.mock.method(Admission.prototype, "release", function (this: Admission) {
      if (this === frame) released = true;
      release.call(this);
    });
    if (failure === "restoration") {
      const restoration = StateMonitor.prototype.restoration;
      context.mock.method(StateMonitor.prototype, "restoration", function (this: StateMonitor, ...args: Parameters<typeof restoration>) {
        if (frame && !released) throw new ArrayFailure("function setup failed");
        return restoration.apply(this, args);
      });
    } else {
      const prepareCollection = StateMonitor.prototype.prepareCollection;
      context.mock.method(StateMonitor.prototype, "prepareCollection", function <Value extends object>(this: StateMonitor, value: Value, field: string): Value {
        if (field === "positional" && Array.isArray(value) && value.length === 24) throw new ArrayFailure("function setup failed");
        return prepareCollection.call(this, value, field) as Value;
      });
    }
    let releasedBeforeNextCommand = false;
    shell.register({ name: "check", execute() {
      releasedBeforeNextCommand = released;
      return { exitCode: 0 };
    } });
    const result = await shell.exec('a=(caller); set -- caller; f(){ seen=unexpected; }; f {1..24}; check; say "$1 ${a[0]} ${seen-unset}"');
    assert.ok(frame, "function frame was admitted");
    assert.ok(releasedBeforeNextCommand, "frame must be released before the next command");
    assert.match(result.stderr, /function setup failed/u);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "caller caller unset\n");
  });
}
