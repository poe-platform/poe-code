import { expect, it } from "vitest";
import { run } from "../run.js";
import { Budget, SandboxError } from "./budget.js";

it("throws failed Await promise resolution into the function before suspending", async () => {
  expect(await run(`const events=[];const p=Promise.resolve(1);Object.defineProperty(p,'constructor',{get(){throw 'failure'}});
    async function f(){try{await p}catch(e){events.push(e)}}const pending=f();events.push('caller');await pending;return events;`))
    .toMatchObject({ok:true,returnValue:['failure','caller']});
});

it("starts a nested async function after its caller resumes", async () => {
  expect(await run("async function child(){await 0;return 42} async function parent(){await 0;return await child()} return await parent()"))
    .toMatchObject({ok:true,returnValue:42});
});

it.each([
  "async function f(){await wait()} return await f()",
  "async function* g(){await wait();yield 1} return await g().next()"
])("unwinds a fatal awaited rejection before releasing frames: %s", async source => {
  const budget = new Budget();
  const reason = new SandboxError({budget: "steps", current: 2, limit: 1});
  await expect(run(source, {budget, bindings: {wait: () => Promise.reject(reason)}})).rejects.toBe(reason);
  expect(budget.currentCallDepth).toBe(0);
});
