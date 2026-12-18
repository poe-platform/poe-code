import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

test("arithmetic attribute scans do not grow with the operand tree", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const entries = Map.prototype.entries;
  let scans = 0;
  Map.prototype.entries = function(this: Map<unknown, unknown>) {
    if (this.get("unrelated0") === "i" && this.has("unrelated63")) scans++;
    return entries.call(this);
  };
  const declarations = Array.from({ length: 64 }, (_, index) => `unrelated${index}`).join(" ");
  const counts: number[] = [];
  try {
    for (const terms of [1, 8, 32]) {
      scans = 0;
      const expression = Array(terms).fill("y").join("+");
      const result = await shell.exec(`declare -i ${declarations}; y=1; for i in {1..8}; do ((x=${expression})); done; say "$x"`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `${terms}\n`);
      counts.push(scans);
    }
  } finally { Map.prototype.entries = entries; }
  assert.ok(counts[0]! > 0);
  assert.deepEqual(counts, [counts[0], counts[0], counts[0]]);
});

for (const [name, source, stdout] of [
  ["attributes added and removed", 'x=1; f() { ((x+=1)); say "$x"; }; f; declare -iu x; f; declare +u x; f', "2\n3\n4\n"],
  ["nameref target gains attributes", 'x=1; declare -n ref=x; f() { ((ref+=1)); say "$x"; }; f; declare -iu x; f; declare +u x; f', "2\n3\n4\n"],
  ["nameref retargets", 'x=1; y=10; declare -n ref=x; f() { ((ref+=1)); say "$x:$y"; }; f; declare -n ref=y; f', "2:10\n2:11\n"],
  ["indirect operand changes", 'x=1; y=2; f() { ((result=x+1)); say "$result"; }; f; x="y+=1"; f; say "$y"', "2\n4\n3\n"],
] as const) {
  test(`arithmetic eligibility rechecks ${name}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
  });
}
