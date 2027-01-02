import {expect, it, vi} from "vitest";
import type {RunSnapshot} from "./index.js";
import * as initialRuntime from "./index.js";

it("preserves interrupted job order when a checkpoint enters a fresh runtime", async () => {
  const source = `for(let i=0;i<4;i++)await 0;
    let log="";const inner={get then(){log+="get,";return resolve=>{log+="inner,";resolve(7);}}};
    const value=await Promise.resolve({then(resolve){log+="outer,";resolve(inner);log+="after,";}});
    return [value,log];`;
  let runtime = initialRuntime;
  let snapshot: RunSnapshot | undefined, result;
  let replaced = false;
  for (let slice = 0; slice < 75; slice++) {
    const execution = runtime.run(source, {snapshot, budget: new runtime.Budget({maxSteps: 2})});
    try { result = await execution; break; }
    catch (error) { expect(error).toMatchObject({code: "budgetExceeded", budget: "steps"}); }
    snapshot = JSON.parse(await runtime.dump(execution, {onFailure: "checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
    if (!replaced && Object.values(snapshot!.heap ?? {}).some(node =>
      node.kind === "thenable-state" && node.call !== undefined && node.settlement === undefined)) {
      vi.resetModules();
      runtime = await import("./index.js");
      replaced = true;
    }
  }
  expect(replaced).toBe(true);
  expect(result).toMatchObject({ok: true, returnValue: [7, "outer,get,after,inner,"]});
});
