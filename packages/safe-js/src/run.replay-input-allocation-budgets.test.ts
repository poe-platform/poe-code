import { expect, it } from "vitest";
import { run, dump, restore } from "./index.js";
import { Budget } from "./interp/budget.js";

it.each([
  { data: "x".repeat(128), limits: { stringLength: 128 }, accepted: true, fresh: true },
  { data: "x".repeat(129), limits: { stringLength: 128 }, accepted: true, fresh: false },
  { data: Array.from({ length: 64 }, () => 1), limits: { arrayLength: 64 }, accepted: true, fresh: true },
  { data: Array.from({ length: 65 }, () => 1), limits: { arrayLength: 64 }, accepted: false, fresh: false }
])("checks new inputs and preserves admitted strings on restore %j", async ({ data, limits, accepted, fresh }) => {
  const source = "return input.data.length";
  const admission = run(source, {bindings: {input: {data}}, budget: new Budget(limits)});
  if (fresh) await expect(admission).resolves.toMatchObject({ok: true, returnValue: data.length});
  else await expect(admission).rejects.toMatchObject({code: "budgetExceeded", budget: Object.keys(limits)[0]});
  const original = await run(source, { bindings: { input: { data } } });
  const snapshot = restore(JSON.parse(await dump(original)), { source });
  const outcome = await run(source, { snapshot, budget: new Budget(limits) }).then(
    result => result.ok ? { ok: true, value: result.returnValue } : { ok: false, error: result.error },
    error => ({ ok: false, error })
  );
  if (accepted) expect(outcome).toEqual({ ok: true, value: data.length });
  else expect(outcome).toMatchObject({ ok: false, error: { code: "budgetExceeded", budget: Object.keys(limits)[0] } });
});
