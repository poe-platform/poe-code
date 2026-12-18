import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { parseFilterExpression, parseFilterExpressionSteps } from "./filter-expression.js";

for (const expression of ["taylor(taylor(val(0),0),0)", "root(taylor(val(0),0)+1,1)"]) {
  it(`admits nested coefficient work against the caller CPU budget: ${expression}`, (t) => {
    let now = 0;
    t.mock.method(Date, "now", () => now);
    const budget = new MediaBudgetTracker({ maxCpuMs: 2 });
    const registers = new Float64Array(10).fill(7);
    let reads = 0;
    let previousReads = 0;
    let checkpoints = 0;
    const work = parseFilterExpressionSteps(expression, "aeval", {}, () => {
      assert.ok(++reads <= 4096, "coefficient work must reach admission");
      return 0;
    }, registers);
    assert.throws(() => {
      try {
        let step = work.next();
        while (!step.done) {
          assert.ok(reads - previousReads <= 1024);
          previousReads = reads;
          now = ++checkpoints;
          budget.checkCpu();
          step = work.next();
        }
      } finally { work.return(0); }
    }, { name: "MediaLimitExceededError" });
    assert.equal(checkpoints, 3);
    assert.ok(reads > 0 && reads < 4096);
    assert.deepEqual(registers, new Float64Array(10).fill(7));
  });
}

it("keeps synchronous zero-coefficient Taylor evaluation and register restoration", () => {
  const registers = new Float64Array(10).fill(7);
  let reads = 0;
  assert.equal(parseFilterExpression("taylor(val(0),0)", "aeval", {}, () => { reads++; return 0; }, registers), 0);
  assert.equal(reads, 1000);
  assert.deepEqual(registers, new Float64Array(10).fill(7));
});
