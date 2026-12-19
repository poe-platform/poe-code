import assert from "node:assert/strict";
import { test } from "node:test";
import { ArrayLedger } from "../../src/shell/arrays/ledger.js";
import { ShellLimitError } from "../../src/shell/index.js";
import { setup } from "./helpers.js";

for (const operand of ["offset", "length"]) {
  for (const terms of [200, 800]) {
    test(`array substring ${operand} charges only new arithmetic fragments: ${terms} terms`, async context => {
      const { shell } = setup({ limits: { maxExpansionBytes: 32768, maxExpansionFields: 10000 } });
      context.after(() => shell.dispose());
      const expression = Array(terms).fill("$z").join("+");
      const slice = operand === "offset" ? `${expression}:1` : `0:1+${expression}`;
      const result = await shell.exec(`a=(abc); z=0; args "\${a[0]:${slice}}"`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, '["a"]');
    });
  }

  for (const fragment of ["0+".repeat(600), "n[é🙂]+".repeat(120)]) {
    test(`array substring ${operand} bounds assembled UTF-8 bytes: ${fragment.length} code units`, async context => {
      const { shell } = setup({ env: { fragment }, limits: { maxExpansionBytes: 2048 } });
      context.after(() => shell.dispose());
      const expression = "$fragment${fragment}0";
      const slice = operand === "offset" ? `${expression}:1` : `0:${expression}`;
      await assert.rejects(
        shell.exec(`a=(abc); args "\${a[0]:${slice}}"`),
        error => error instanceof ShellLimitError && error.limit === "maxExpansionBytes",
      );
    });
  }
}

test("array substring dynamic arithmetic preserves evaluation order", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec('a=(abcdef); i=0; args "${a[0]:$((i++))+$((i++)):$((i++))+$((i++))}" "$i"');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, '["bcdef","4"]');
});

test("array substring skips dynamic length outside the value", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec('a=(abc); i=0; args "${a[0]:4:$((i++))+$((i++))}" "$i"');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, '["","0"]');
});

for (const operand of ["offset", "length"]) {
  test(`array substring ${operand} payload grows linearly with UTF-8 fragments`, async context => {
    let payload = 0;
    const reserve = ArrayLedger.prototype.reserve;
    context.mock.method(ArrayLedger.prototype, "reserve", function(this: ArrayLedger, ...args: Parameters<typeof reserve>) {
      payload += args[0]?.payload ?? 0;
      return reserve.apply(this, args);
    });
    const totals: number[] = [];
    for (const terms of [100, 200, 400]) {
      const { shell } = setup({ limits: { maxExpansionBytes: 32768, maxExpansionFields: 10000 } });
      context.after(() => shell.dispose());
      const expression = Array(terms).fill("$term").join("+");
      const slice = operand === "offset" ? `${expression}:1` : `0:1+${expression}`;
      payload = 0;
      const result = await shell.exec(`a=(abc); declare -A n=([é🙂]=0); term='n[é🙂]'; args "\${a[0]:${slice}}"`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, '["a"]');
      totals.push(payload);
    }
    assert.ok(totals[1]! > totals[0]!);
    assert.equal(totals[2]! - totals[1]!, 2 * (totals[1]! - totals[0]!));
  });
}
