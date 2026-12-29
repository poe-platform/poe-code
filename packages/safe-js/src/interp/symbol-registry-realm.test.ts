import { assert, expect, it } from "vitest";
import { Budget } from "./budget.js";
import { createBuiltinBindings } from "./globals.js";
import { invokeBuiltinClosure } from "./builtin-call.js";
import { isSandboxClosure } from "./values.js";
import { canHoldWeakTarget } from "./weak-reference.js";
import { releaseObjectPrototype } from "./object-model.js";

it.each([false, true])("shares registered symbols across related realms (child first: %s)", async childFirst => {
  const root = new Budget(), child = root.forkRealm(), nested = child.forkRealm();
  const budgets = childFirst ? [nested, child, root] : [root, child, nested];
  try {
    const constructors = budgets.map(budget => createBuiltinBindings({ budget }).Symbol);
    let registered: unknown;
    for (const [index, constructor] of constructors.entries()) {
      const make = constructor.properties?.for;
      assert(isSandboxClosure(make));
      const symbol = await invokeBuiltinClosure(make, ["shared"], budgets[index], undefined, undefined);
      registered ??= symbol;
      expect(symbol).toBe(registered);
      expect(canHoldWeakTarget(symbol, root)).toBe(false);
    }
    expect(new Set(constructors).size).toBe(3);
    for (const [index, constructor] of constructors.entries()) {
      const keyFor = constructor.properties?.keyFor;
      assert(isSandboxClosure(keyFor) && typeof registered === "symbol");
      expect(await invokeBuiltinClosure(keyFor, [registered], budgets[index], undefined, undefined)).toBe("shared");
    }
  } finally { for (const budget of budgets) releaseObjectPrototype(budget); }
});
