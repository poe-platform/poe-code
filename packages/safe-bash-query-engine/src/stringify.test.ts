import assert from "node:assert/strict";
import { test } from "node:test";
import { stringify } from "./input.js";
import { Budget, resolveJqLimits } from "./limits.js";

for (const size of [0, 1, 511, 512, 513, 1024]) {
  for (const pretty of [false, true]) {
    test(`stringify preserves fragments and trailing remainder: size=${size}, pretty=${pretty}`, async () => {
      const value = Array.from({ length: size }, (_, id) => ({ id, text: 'é😀"\\\n' }));
      const expected = JSON.stringify(value, null, pretty ? 2 : undefined);
      const bytes = Buffer.byteLength(expected);
      for (const limitName of ["maxValueBytes", "maxOutputBytes"] as const) {
        const budget = new Budget(resolveJqLimits(), new AbortController().signal);
        assert.equal(await stringify(value, budget, pretty, bytes, limitName), expected);
        await assert.rejects(stringify(value, budget, pretty, bytes - 1, limitName), {
          message: `${limitName} limit exceeded`,
        });
      }
    });
  }
}

test("stringify retains encoded string value limits across fragment batches", async () => {
  const value = Array.from({ length: 600 }, () => 'é😀"\\\n');
  const expected = JSON.stringify(value);
  const bytes = Buffer.byteLength(JSON.stringify(expected));
  for (const maxValueBytes of [bytes - 1, bytes]) {
    const budget = new Budget(resolveJqLimits({ maxValueBytes }), new AbortController().signal);
    const result = stringify(value, budget, false, Infinity, "maxOutputBytes", true);
    if (maxValueBytes === bytes) assert.equal(await result, expected);
    else await assert.rejects(result, { message: "maxValueBytes limit exceeded" });
  }
});

test("stringify observes cancellation while rendering fragments", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel stringify");
  const value = Array.from({ length: 600 }, () => "value");
  Object.defineProperty(value, 550, { get() { controller.abort(reason); return "cancelled"; } });
  const budget = new Budget(resolveJqLimits(), controller.signal);
  await assert.rejects(stringify(value, budget), error => error === reason);
});
