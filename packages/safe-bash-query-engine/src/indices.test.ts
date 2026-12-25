import assert from "node:assert/strict";
import { test } from "node:test";
import { indices } from "./indices.js";
import { Budget, resolveJqLimits } from "./limits.js";
import { createYqQuerySession } from "./query-core.js";

// Recorded jq 1.8.2 expectations; no native reference process runs in tests.
for (const [filter, expected] of [
  ['"🇬🇧oo" | [index("o"), rindex("o"), indices("o")]', '[2,3,[2,3]]'],
  ['"正xyz" | .[:rindex("x")]', '"正"'],
  ['"ƒoo" | indices("o")', '[1,2]'],
  ['"α🌍α" | indices("α")', '[0,2]'],
  ['"😀😀😀" | [index("😀😀"), rindex("😀😀"), indices("😀😀")]', '[0,1,[0,1]]'],
  ['"éééé" | indices("é")', '[0,3]'],
  ['"正ababa" | indices("aba")', '[1,3]'],
  ['"正" | [index("x"), rindex("x"), indices("x"), indices(""), indices("正正")]', '[null,null,[],[],[]]'],
  ['["🇬🇧", "o", "o", "o"] | [index(["o","o"]), rindex(["o","o"]), indices(["o","o"])]', '[1,2,[1,2]]'],
] as const) {
  test(`character indices (jq 1.8.2): ${filter}`, async () => {
    const session = createYqQuerySession({ signal: new AbortController().signal });
    try {
      session.compileOnce(filter);
      const results = [];
      for await (const value of session.run(null)) {
        results.push(await session.ownedWork.stringifyJson(value, { pretty: false, maxBytes: 1000, limitName: "maxValueBytes" }));
      }
      assert.deepEqual(results, [expected]);
    } finally { await session.close(); }
  });
}

test("Unicode search keeps overlapping work linear", async () => {
  const budget = new Budget(resolveJqLimits({ maxSteps: 100000 }), new AbortController().signal);
  const found = await indices("😀".repeat(2000), "😀".repeat(1000), budget);
  assert.deepEqual(found, Array.from({ length: 1001 }, (_, index) => index));
});

for (const limits of [{ maxSteps: 10 }, { maxCollectionSize: 1 }, { maxValueBytes: 4 }]) {
  test(`Unicode indices enforces ${Object.keys(limits)[0]}`, async () => {
    const budget = new Budget(resolveJqLimits(limits), new AbortController().signal);
    await assert.rejects(indices("😀😀😀", "😀", budget), { message: `${Object.keys(limits)[0]} limit exceeded` });
  });
}

test("Unicode indices observes cancellation", async () => {
  const controller = new AbortController();
  const budget = new Budget(resolveJqLimits(), controller.signal);
  const reason = new Error("cancel search");
  controller.abort(reason);
  await assert.rejects(indices("😀😀😀", "😀", budget), reason);
});
