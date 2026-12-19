import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { parseArithmetic, prepareArithmetic } from "../../src/shell/arithmetic.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { ShellLimitError } from "../../src/shell/types.js";

test("arithmetic scratch tokens release sources after success and failure", () => {
  execFileSync(process.execPath, ["--expose-gc", "--import", "tsx", "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { parseArithmetic } from ${JSON.stringify(new URL("../../src/shell/arithmetic.ts", import.meta.url).href)};
    import { ParseBudget } from ${JSON.stringify(new URL("../../src/shell/parse-budget.ts", import.meta.url).href)};
    for (const mode of ["success", "tokenization", "syntax", "budget"]) {
      const run = (count, length) => {
        const tail = mode === "tokenization" ? "@" : mode === "success" ? "" : "+";
        const source = ("1||" + "0+".repeat(count) + "a[measurement_total]" + tail).padEnd(length);
        const budget = new ParseBudget(mode === "budget" ? 2 * count + 22 : Infinity);
        if (mode === "success") parseArithmetic(source, 0, budget);
        else assert.throws(() => parseArithmetic(source, 0, budget), {
          name: mode === "budget" ? "ShellLimitError" : "ShellSyntaxError",
        });
      };
      run(32, 512);
      global.gc();
      const before = process.memoryUsage().heapUsed;
      for (let count = 16; count >= 1; count--) run(count, 512 * 1024);
      global.gc();
      const retained = process.memoryUsage().heapUsed - before;
      assert.ok(retained < 2 * 1024 * 1024, mode + " retained " + retained + " bytes");
    }
  `], { stdio: "pipe" });
});

test("arithmetic trees and diagnostics survive reuse of scratch tokens", () => {
  const tree = parseArithmetic("items[indices[offset[0]]] + 7", 11);
  const completed = prepareArithmetic("items[measurement_total]++, 09");
  parseArithmetic("0");
  assert.deepEqual(tree, {
    kind: "binary", operator: "+", start: 11,
    left: { kind: "name", name: "items", subscript: "indices[offset[0]]", start: 11 },
    right: { kind: "literal", value: 7n, start: 39 },
  });
  assert.deepEqual(completed.completed, {
    kind: "unary", operator: "++", postfix: true, start: 0,
    operand: { kind: "name", name: "items", subscript: "measurement_total", start: 0 },
  });
  assert.equal(completed.error?.reason, "value too great for base");
  assert.equal(completed.error?.offset, 28);
});

test("nested parsing during a budget failure preserves the nested tree", () => {
  let nested;
  const budget = new ParseBudget(21, undefined, () => {
    nested = parseArithmetic("nested[inner[0]] + 3");
  });
  assert.throws(() => parseArithmetic("a[measurement_total] + 1", 0, budget), ShellLimitError);
  parseArithmetic("0");
  assert.deepEqual(nested, {
    kind: "binary", operator: "+", start: 0,
    left: { kind: "name", name: "nested", subscript: "inner[0]", start: 0 },
    right: { kind: "literal", value: 3n, start: 19 },
  });
});
