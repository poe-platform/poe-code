import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import "../../src/shell/sync-extra-evaluators.js";
import { tryFastExpandBraceRange } from "../../src/shell/brace-expansion.js";
import type { Word } from "../../src/shell/parser.js";
import { Budget, resolveLimits } from "../../src/shell/runtime.js";

for (const frozen of [false, true]) test(`materialized brace ranges belong to one execution, frozen=${frozen}`, context => {
  const word: Word = { offset: 0, parts: [{ kind: "text", value: "field{1..3}", quoted: false }] };
  if (frozen) Object.freeze(word);
  const first = new Budget(resolveLimits());
  const second = new Budget(resolveLimits());
  context.after(() => { first.close(); second.close(); });
  const values = tryFastExpandBraceRange(word, first);
  assert.deepEqual(values, ["field1", "field2", "field3"]);
  assert.equal(tryFastExpandBraceRange(word, first), values, "repeated iteration reuses materialized fields");
  const other = tryFastExpandBraceRange(word, second);
  assert.deepEqual(other, values);
  assert.notEqual(other, values, "shared syntax must not share materialized fields across executions");
  first.resetCountersForWarmReuse();
  const warmed = tryFastExpandBraceRange(word, first);
  assert.deepEqual(warmed, values);
  assert.notEqual(warmed, values, "a reused budget must release its previous execution's fields");
  assert.equal(tryFastExpandBraceRange(word, first), warmed);
});

test("eval syntax cache does not retain materialized brace ranges after execution", () => {
  execFileSync(process.execPath, ["--expose-gc", "--import", "tsx", "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { setup } from ${JSON.stringify(new URL("./helpers.ts", import.meta.url).href)};
    import { tryFastExpandBraceRange } from ${JSON.stringify(new URL("../../src/shell/brace-expansion.ts", import.meta.url).href)};
    import { Budget, resolveLimits } from ${JSON.stringify(new URL("../../src/shell/runtime.ts", import.meta.url).href)};
    const retired = [false, true].map(reuse => {
      const budget = new Budget(resolveLimits());
      const word = { offset: 0, parts: [{ kind: "text", value: "field{1..3}", quoted: false }] };
      const reference = new WeakRef(tryFastExpandBraceRange(word, budget));
      if (reuse) budget.resetCountersForWarmReuse();
      else budget.close();
      return { budget, word, reference };
    });
    await new Promise(resolve => setImmediate(resolve));
    global.gc();
    global.gc();
    for (const { budget, word, reference } of retired) {
      assert.equal(reference.deref(), undefined, "retired budgets must release expanded fields even while syntax stays live");
      assert.equal(word.parts[0].value, "field{1..3}");
      budget.close();
    }
    let id = 0;
    async function batch(count) {
      for (let index = 0; index < 32; index++) {
        const { shell } = setup();
        try {
          const code = "for x in field{1.." + count + "}; do break; done # " + id++;
          const result = await shell.exec("eval '" + code + "'; say \\"$x\\"");
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, "field1\\n");
        } finally { await shell.dispose(); }
      }
      await new Promise(resolve => setImmediate(resolve));
      global.gc();
      global.gc();
      return process.memoryUsage().heapUsed;
    }
    await batch(2);
    const control = await batch(2);
    const expanded = await batch(16000);
    const plateau = await batch(2);
    assert.ok(expanded - control < 3 * 1024 * 1024, "expanded ranges retained " + (expanded - control) + " bytes");
    assert.ok(plateau - control < 3 * 1024 * 1024, "small-script plateau retained " + (plateau - control) + " bytes");
  `], { stdio: "pipe" });
});
