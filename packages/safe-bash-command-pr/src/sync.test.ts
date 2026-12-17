import assert from "node:assert/strict";
import test from "node:test";
import { syncCommandEvaluators } from "safe-bash-contracts/runtime-control";
import { evalSyncPr } from "./index.js";
import { nativeCases } from "./fixtures.js";

for (const name of ["merge-repeated-stdin", "sequential-repeated-stdin"]) {
  test(`pr synchronous evaluator matches recorded ${name}`, () => {
    const fixture = nativeCases.find(fixture => fixture.name === name)!;
    const input = Buffer.from(fixture.inputHex!, "hex");
    const original = Uint8Array.from(input);
    assert.equal(syncCommandEvaluators.evalSyncPr, evalSyncPr);
    const output = syncCommandEvaluators.evalSyncPr(input, fixture.args, () => {
      assert.fail("stdin operands must not read files");
    });
    assert.notEqual(output, undefined);
    assert.equal(Buffer.from(output!).toString("hex"), fixture.stdoutHex);
    assert.deepEqual(Uint8Array.from(input), original);
  });
}
