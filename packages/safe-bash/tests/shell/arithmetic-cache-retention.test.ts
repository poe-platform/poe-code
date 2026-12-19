import { execFileSync } from "node:child_process";
import test from "node:test";

test("cached arithmetic copies short sources and tokens out of large scripts", () => {
  execFileSync(process.execPath, ["--expose-gc", "--import", "tsx", "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { prepareArithmetic } from ${JSON.stringify(new URL("../../src/shell/arithmetic.ts", import.meta.url).href)};
    import { ParseBudget } from ${JSON.stringify(new URL("../../src/shell/parse-budget.ts", import.meta.url).href)};
    const expressions = [
      id => "1000000000000+" + id,
      id => "measurement_total_" + id + "+1",
      id => "items[measurement_total_" + id + "]",
      id => "items['雪😀\\ud800_" + id + "']",
      id => "measurement_total_" + id + "+",
      id => "items[measurement_total_" + id + "]++, 09",
    ];
    for (const expression of expressions) {
      function batch(first, length) {
        for (let id = first; id < first + 16; id++) {
          const expected = expression(id);
          const script = "y=$((" + expected + ")); # " + "a".repeat(length);
          const source = script.slice(5, 5 + expected.length);
          const cold = new ParseBudget();
          const program = prepareArithmetic(source, cold);
          const warm = new ParseBudget();
          assert.equal(program.source, expected);
          assert.equal(prepareArithmetic(expected, warm), program);
          assert.equal(warm.admittedUnits, cold.admittedUnits);
        }
        global.gc();
        global.gc();
        return process.memoryUsage().heapUsed;
      }
      const control = batch(0, 32);
      const retained = batch(16, 512 * 1024) - control;
      assert.ok(retained < 2 * 1024 * 1024, expression(16) + " retained " + retained + " bytes");
    }
  `], { stdio: "pipe" });
});
