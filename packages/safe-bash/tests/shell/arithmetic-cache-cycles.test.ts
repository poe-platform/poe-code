import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareArithmetic } from "../../src/shell/arithmetic.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { ShellSyntaxError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

for (const count of [64, 65, 66, 129]) {
  test(`prepared arithmetic retains reuse through ${count}-formula cycles`, async context => {
    const formulas = Array.from({ length: count }, (_, index) => `x=i+(1||${"y+".repeat(100)}v${count}_${index})`);
    const sources = new Set(formulas);
    const includes = String.prototype.includes;
    let parses = 0;
    context.mock.method(String.prototype, "includes", function (this: string, search: string, position?: number) {
      if (search === "\\\n" && sources.has(this)) parses++;
      return includes.call(this, search, position);
    });
    const { shell } = setup();
    context.after(() => shell.dispose());
    const passes = 20;
    const result = await shell.exec(`for i in {1..${passes}}; do let ${formulas.map(source => `'${source}'`).join(" ")}; done; say "$x $i"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${passes + 1} ${passes}\n`);
    assert.ok(parses >= count, `instrumented ${parses} parses`);
    if (count <= 66) assert.ok(parses <= count * passes / 4, `${parses} parses lost most cache hits`);
    assert.ok(parses <= count * passes - 16 * (passes - 1), `${parses} parses lost cyclic reuse`);
  });
}

test("cyclic cached failures preserve diagnostics and parse accounting", context => {
  const sources = Array.from({ length: 65 }, (_, index) => `invalid_cycle_${index}+`);
  const includes = String.prototype.includes;
  let parses = 0;
  context.mock.method(String.prototype, "includes", function (this: string, search: string, position?: number) {
    if (search === "\\\n" && sources.includes(this)) parses++;
    return includes.call(this, search, position);
  });
  const expected = sources.map(source => {
    const budget = new ParseBudget();
    const program = prepareArithmetic(source, budget);
    assert.ok(program.error instanceof ShellSyntaxError);
    return { error: program.error, units: budget.admittedUnits };
  });
  for (let pass = 0; pass < 20; pass++) {
    for (const [index, source] of sources.entries()) {
      const budget = new ParseBudget(expected[index]!.units);
      assert.deepEqual(prepareArithmetic(source, budget).error, expected[index]!.error);
      assert.equal(budget.admittedUnits, expected[index]!.units);
    }
  }
  assert.ok(parses >= sources.length);
  assert.ok(parses <= sources.length * 21 - 16 * 20, `${parses} parses lost cyclic failure reuse`);
});
