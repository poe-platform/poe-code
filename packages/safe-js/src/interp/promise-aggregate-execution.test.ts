import {assert, expect, it} from "vitest";
import {run} from "../run.js";
import {Budget} from "./budget.js";
import {invokeBuiltinClosure} from "./builtin-call.js";
import {awaitSandboxValue} from "./cancel.js";
import {isSandboxClosure} from "./values.js";

it.each(["all", "allSettled", "any"] as const)("uses the caller's execution for escaped Promise.%s handlers", async method => {
  for (const entry of ["handler", "()=>{handler(7)}", "async()=>{handler(7)}"]) {
    const source = `
      let handler, value;
      function complete(result) { for (let i=0;i<100;i++) {} value=result; }
      function C(executor) { executor(complete,complete); }
      C.resolve=()=>({then(ok,fail){handler=${method === "any" ? "fail" : "ok"};}});
      Promise.${method}.call(C,[1]);
      return [${entry},()=>value];
    `;
    for (const limited of [false, true]) {
      const result = await run(source);
      assert(result.ok && Array.isArray(result.returnValue));
      const [call, read] = result.returnValue;
      assert(isSandboxClosure(call) && isSandboxClosure(read));
      const budget = new Budget(limited ? {maxSteps: 40} : {});
      const invocation = invokeBuiltinClosure(call, [7], budget, undefined, undefined)
        .then(value => awaitSandboxValue(value, undefined, budget));
      if (limited) await expect(invocation).rejects.toMatchObject({code: "budgetExceeded"});
      else {
        await invocation;
        const value = await invokeBuiltinClosure(read, [], new Budget(), undefined, undefined);
        if (method === "any") expect(value).toMatchObject({errors: [7]});
        else expect(value).toEqual(method === "all" ? [7] : [{status: "fulfilled", value: 7}]);
        expect(budget.stepsUsed).toBeGreaterThan(100);
      }
    }
  }
});
