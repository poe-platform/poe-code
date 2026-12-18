import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

for (const [expression, expected] of [
  ["1 || TAIL", "1"],
  ["0 && TAIL", "0"],
  ["1 ? 7 : TAIL", "7"],
  ["0 ? TAIL : 7", "7"],
] as const) test(`unreachable operand checks stay constant: ${expression}`, async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const counts: number[] = [];
  for (const terms of [1, 16, 80]) {
    const source = expression.replace("TAIL", Array(terms).fill("unused").join("+"));
    const has = Set.prototype.has;
    let checks = 0;
    Set.prototype.has = function (value) {
      if (value === "unused") checks++;
      return has.call(this, value);
    };
    try {
      const result = await shell.exec(`unused=1; for i in {1..3}; do ((result=${source})); done; say "$result"`);
      assert.equal(result.stdout, `${expected}\n`);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
    } finally { Set.prototype.has = has; }
    counts.push(checks);
  }
  assert.deepEqual(counts, Array(counts.length).fill(counts[0]));
});

for (const [expression, expected] of [
  ["1 || x++", "1:0"],
  ["0 && x++", "0:0"],
  ["0 || ++x", "1:1"],
  ["1 && ++x", "1:1"],
  ["1 ? ++x : (x=9)", "1:1"],
  ["0 ? (x=9) : ++x", "1:1"],
  ["0 || formula", "1:1"],
  ["1 && formula", "1:1"],
  ["1 ? formula : (x=9)", "1:1"],
  ["0 ? (x=9) : formula", "1:1"],
  ["x++ || ++x", "1:2"],
  ["++x && ++x", "1:2"],
  ["x++ ? (x=9) : ++x", "2:2"],
  ["++x ? ++x : (x=9)", "2:2"],
  ["1 || (0 && formula)", "1:0"],
] as const) test(`reachable arithmetic preserves effects: ${expression}`, async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`x=0; formula='++x'; ((result=${expression})); say "$result:$x"`);
  assert.equal(result.stdout, `${expected}\n`);
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

for (const expression of ["1 || (1+)", "0 && 09", "1 ? 7 : (1+)", "0 ? 09 : 7"]) {
  test(`unreachable arithmetic still validates syntax: ${expression}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`(( ${expression} ))`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(expression.includes("09") ? "value too great for base" : "operand expected"), result.stderr);
  });
}
