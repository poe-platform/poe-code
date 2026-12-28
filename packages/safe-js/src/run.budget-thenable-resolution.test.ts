import {expect, it} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

const cases = [
  {
    name: "synchronous getter ordering",
    source: `let log="";const inner={get then(){log+="get,";return resolve=>{log+="inner,";resolve(7);}}};
      const value=await Promise.resolve({then(resolve){log+="outer,";resolve(inner);log+="after,";}});
      return [value,log];`,
    expected: [7, "outer,get,after,inner,"]
  },
  {
    name: "throwing getter and first settlement",
    source: `let log="";const inner={get then(){log+="get,";throw 7;}};
      try{await Promise.resolve({then(resolve,reject){resolve(inner);log+="after,";reject(8);throw 9;}});}
      catch(error){return [error,log];}`,
    expected: [7, "get,after,"]
  },
  {
    name: "late nested resolver",
    source: `let finish,calls=0;const promise=Promise.resolve({then(resolve){calls++;finish=resolve;}});
      await 0;finish({get then(){calls++;return resolve=>{calls++;resolve(7);};}});finish(99);
      return [await promise,calls];`,
    expected: [7, 3]
  },
  {
    name: "self resolution",
    source: `let calls=0;const promise=Promise.resolve({then(resolve){calls++;resolve(promise);}});
      try{await promise;}catch(error){return [error instanceof TypeError,calls];}`,
    expected: [true, 1]
  }
];

it.each(cases)("preserves $name within the thenable resolving call", async ({source, expected}) => {
  expect(await run(source)).toMatchObject({ok: true, returnValue: expected});
  let snapshot: RunSnapshot | undefined;
  let result;
  for (let slice = 0; slice < 65; slice++) {
    const execution = run(source, {snapshot, budget: new Budget({maxSteps: 2})});
    try { result = await execution; break; }
    catch (error) { expect(error).toMatchObject({code: "budgetExceeded", budget: "steps"}); }
    snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok: true, returnValue: expected});
});
