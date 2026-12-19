import { setup } from "./helpers.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Admission, ArrayFailure, ArrayOwner, type Charge } from "../../src/shell/arrays/ledger.js";

for (const [body, expected] of [
  ["seen=$#", "15 48 caller"],
  ["seen=$#; return 7", "15 48 caller"],
  ["seen=$#; set -- retained", "15 48 retained"],
]) {
  test(`completed source frames release argument metadata: ${body}`, async context => {
    const { shell, fs } = setup({ limits: { maxExpansionFields: 128, maxExpansionBytes: 65536 } });
    context.after(() => shell.dispose());
    await writeFuseFile(fs, "/step", new TextEncoder().encode(body));
    const result = await shell.exec('a=(ok); set -- caller; for i in {1..15}; do source /step {1..48}; done; say "$i $seen $1"');
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, `${expected}\n`);
  });
}

test("failed source setup releases metadata without refunding cumulative charges", async context => {
  const { shell, fs } = setup();
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/step", new TextEncoder().encode("seen=unexpected"));
  let reservation: Admission | undefined;
  let released = false;
  const reserve = ArrayOwner.prototype.reserve;
  context.mock.method(ArrayOwner.prototype, "reserve", function (this: ArrayOwner, charge: Charge) {
    if (reservation && !released && charge.epoch === true && charge.work === 8) throw new ArrayFailure("source setup failed");
    const admission = reserve.call(this, charge);
    if (charge.metadata === 64 + 48 * 32 && charge.allocatedSlots === 48) reservation = admission;
    return admission;
  });
  const release = Admission.prototype.release;
  context.mock.method(Admission.prototype, "release", function (this: Admission) {
    const before = this.ledger.snapshot().used;
    release.call(this);
    if (this === reservation && !released) {
      const after = this.ledger.snapshot().used;
      assert.equal(after[3], before[3]! - this.metadata);
      assert.deepEqual(after.slice(4), before.slice(4));
      released = true;
    }
  });
  let releasedBeforeNextCommand = false;
  shell.register({ name: "check", execute() {
    releasedBeforeNextCommand = released;
    return { exitCode: 0 };
  } });
  const result = await shell.exec('a=(ok); set -- caller; source /step {1..48}; check; say "$1 ${seen-unset}"');
  assert.ok(reservation, "source argument reservation was admitted");
  assert.ok(releasedBeforeNextCommand, "reservation must be released before the next command");
  assert.match(result.stderr, /source setup failed/u);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "caller unset\n");
});
