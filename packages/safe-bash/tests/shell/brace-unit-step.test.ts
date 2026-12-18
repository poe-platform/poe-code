import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { test } from "node:test";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

for (const [start, end] of [[1, 256], [256, 1]]) {
  test(`explicit unit brace steps batch expansions from ${start} to ${end}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const counts: number[] = [];
    for (const step of ["", "..1", "..-1", "..+1"]) {
      let promises = 0;
      const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
      try {
        hook.enable();
        const result = await shell.exec(`for j in {1..3}; do set -- {${start}..${end}${step}}; done; say "$# $1 \${!#}"`);
        hook.disable();
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, `256 ${start} ${end}\n`);
        counts.push(promises);
      } finally { hook.disable(); }
    }
    context.diagnostic(`implicit, positive, negative and signed unit-step promises: ${counts.join(", ")}`);
    for (const count of counts.slice(1)) assert.ok(count < counts[0]! + 256, `per-field promises: ${counts.join(", ")}`);
  });
}

for (const [range, expected] of [
  ["pre{-1..1..1}post", ["pre-1post", "pre0post", "pre1post"]],
  ["{1..-1..-1}", ["1", "0", "-1"]],
  ["{2..2..1}", ["2"]],
  ["{01..03..1}", ["01", "02", "03"]],
  ["{03..01..-1}", ["03", "02", "01"]],
  ["{1..5..2}", ["1", "3", "5"]],
  ["{5..1..-2}", ["5", "3", "1"]],
  ["{1..3..0}", ["1", "2", "3"]],
  ["{1..3..01}", ["1", "2", "3"]],
  ["{1..3..1..1}", ["{1..3..1..1}"]],
  ["'{1..3..1}'", ["{1..3..1}"]],
] as const) test(`explicit brace steps preserve ${range}`, async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`args ${range}`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), expected);
});

for (const [limit, maximum, range] of [
  ["maxExpansionFields", 3, "{1..4..1}"],
  ["maxExpansionBytes", 1024, `${"é".repeat(128)}{1..8..1}`],
] as const) test(`explicit unit brace steps respect ${limit} before command effects`, async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  let calls = 0;
  shell.register({ name: "observe", execute() { calls++; return { exitCode: 0 }; } });
  await assert.rejects(shell.exec(`observe ${range}`, { limits: { [limit]: maximum } }),
    error => error instanceof ShellLimitError && error.limit === limit);
  assert.equal(calls, 0);
});
