import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { fields } from "./display.js";
import { ColumnBudget } from "./internal.js";
import { settings } from "./options.js";

for (const first of ["a", "ä"]) {
  for (const separator of [new Set([":"]), undefined]) {
    const sep = separator ? ":" : " ";
    test(`column limit stops work at the remainder: ${first} ${sep}`, async () => {
      const budget = new ColumnBudget({ signal: new AbortController().signal, args: [] } as unknown as CommandContext, settings({ limits: { maxSteps: 3 } }));
      assert.deepEqual(await fields(`${first}${sep}b${sep}${"c".repeat(100)}`, separator, budget, 10, 2), [first, `b${sep}${"c".repeat(100)}`]);
    });
    for (const label of ["fields per row", "cells"]) {
      test(`${label} wins over work on long remainder: ${first} ${sep}`, async () => {
        const budget = new ColumnBudget({ signal: new AbortController().signal, args: [] } as unknown as CommandContext, settings({ limits: { maxSteps: 10, maxFields: label === "cells" ? 10 : 2 } }));
        await assert.rejects(async () => fields(`${first}${sep}b${sep}c${sep}${"d".repeat(100)}`, separator, budget, label === "cells" ? 2 : 10), { message: `EFBIG: column ${label} limit exceeded` });
      });
    }
  }
}

test("empty separators scan once and retain one field", async () => {
  const text = "a b:".repeat(1024);
  const context = { signal: new AbortController().signal, args: [] } as unknown as CommandContext;
  const budget = new ColumnBudget(context, settings({ limits: { maxSteps: text.length, maxFields: 1, maxCells: 1 } }));
  assert.deepEqual(await fields(text, new Set(), budget, 1), [text]);
  const bounded = new ColumnBudget(context, settings({ limits: { maxSteps: text.length - 1 } }));
  await assert.rejects(fields(text, new Set(), bounded, 1), { message: "EFBIG: column work limit exceeded" });
});

test("empty-separator scans yield to host cancellation", async () => {
  const controller = new AbortController();
  const reason = new Error("stop empty-separator scan");
  const budget = new ColumnBudget({ signal: controller.signal, args: [] } as unknown as CommandContext, settings({}));
  const abort = setImmediate(() => controller.abort(reason));
  try {
    await assert.rejects(fields("a".repeat(8192), new Set(), budget, 1), error => error === reason);
  } finally { clearImmediate(abort); }
});

test("long Unicode fields amortize budget checks without undercharging scalars", async () => {
  let checks = 0;
  const context = {
    signal: new AbortController().signal, args: [], checkBudget() { checks++; },
  } as unknown as CommandContext;
  const text = "a😀é".repeat(200);
  const budget = new ColumnBudget(context, settings({ limits: { maxSteps: 800 } }));
  assert.deepEqual(await fields(text, undefined, budget, 1), [text]);
  assert.ok(checks <= 8, `expected bounded scan checks, received ${checks}`);
  assert.throws(() => budget.step(), { message: "EFBIG: column work limit exceeded" });
});
