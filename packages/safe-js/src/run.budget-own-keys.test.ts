import {expect, it} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  ["Reflect.ownKeys", 'Reflect.ownKeys(proxy)', [["x"], "k"]],
  ["Object.getOwnPropertyNames", 'Object.getOwnPropertyNames(proxy)', [["x"], "k"]],
  ["Object.getOwnPropertySymbols", 'Object.getOwnPropertySymbols(proxy)', [[], "k"]],
  ["Object.getOwnPropertyDescriptors", 'Object.getOwnPropertyDescriptors(proxy).x.value', [7, "kd"]]
] as const)("retains %s reflection across one-step budgets", async (_label, expression, expected) => {
  const source = `let log="";const proxy=new Proxy({x:7},{ownKeys(){log+="k";return ["x"]},getOwnPropertyDescriptor(){log+="d";return {value:7,enumerable:true,configurable:true}}});const value=${expression};return [value,log];`;
  let snapshot: RunSnapshot | undefined, result;
  for (let slice = 0; slice < 150; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: 1})});
    try { result = await task; break; } catch (error) { expect(error, String(error)).toMatchObject({budget: "steps"}); }
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok: true, returnValue: expected});
});

it.each([
  ["symbol identity and proxy ordering", `
    let calls=0; const s=Symbol("s");
    const p=new Proxy({}, {ownKeys(){calls++;return ["z",s,"2","a"]}});
    const keys=Reflect.ownKeys(p);
    const names=Object.getOwnPropertyNames(p);
    const symbols=Object.getOwnPropertySymbols(p);
    return [keys[0],keys[1]===s,keys[2],keys[3],names.join(","),symbols[0]===s,calls];
  `, ["z",true,"2","a","z,2,a",true,3]],
  ["non-enumerable and symbol descriptors", `
    let log="";const s=Symbol("s"); const target={a:1,[s]:2};
    Object.defineProperty(target,"hidden",{value:3});
    const p=new Proxy(target,{
      ownKeys(t){log+="k";return Reflect.ownKeys(t)},
      getOwnPropertyDescriptor(t,k){log+="d";return Reflect.getOwnPropertyDescriptor(t,k)}
    });
    const d=Object.getOwnPropertyDescriptors(p);
    return [d.a.value,d[s].value,d.hidden.value,d.hidden.enumerable,d.hidden.configurable,log];
  `, [1,2,3,false,false,"kddd"]],
  ["descriptor deletion and added key", `
    let log="";const target={a:1,b:2};
    const p=new Proxy(target,{
      ownKeys(){log+="k";return ["a","b"]},
      getOwnPropertyDescriptor(t,k){log+=k;delete t.b;t.c=3;return Reflect.getOwnPropertyDescriptor(t,k)}
    });
    const d=Object.getOwnPropertyDescriptors(p);
    return [d.a.value,d.b,d.c,log];
  `, [1,undefined,undefined,"kab"]],
  ["descriptor getters and accessor identity", `
    let log="";function get(){log+="unexpected";return 7}
    const p=new Proxy({}, {
      ownKeys(){log+="k";return ["x"]},
      getOwnPropertyDescriptor(){log+="d";return {
        get enumerable(){log+="e";return true},
        get configurable(){log+="c";return true},
        get get(){log+="g";return get}
      }}
    });
    const d=Object.getOwnPropertyDescriptors(p);
    return [d.x.get===get,d.x.enumerable,d.x.configurable,log];
  `, [true,true,true,"kdecg"]],
  ["throwing ownKeys", `
    let log="";const error={reason:7};
    const p=new Proxy({}, {get ownKeys(){log+="g";return function(){log+="k";throw error}}});
    try {Object.getOwnPropertyNames(p)} catch(e){return [e===error,log]}
  `, [true,"gk"]],
  ["throwing later descriptor", `
    let log="";const error={reason:7};
    const p=new Proxy({}, {
      ownKeys(){log+="k";return ["a","b"]},
      getOwnPropertyDescriptor(t,k){log+=k;if(k==="b")throw error;return {value:1,configurable:true}}
    });
    try {Object.getOwnPropertyDescriptors(p)} catch(e){return [e===error,log]}
  `, [true,"kab"]]
] as const)("preserves %s across one-step checkpoints", async (_label, source, expected) => {
  expect(await run(source)).toMatchObject({ok: true, returnValue: expected});
  let snapshot: RunSnapshot | undefined, result;
  for (let slice = 0; slice < 350; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: 1})});
    try { result = await task; break; } catch (error) { expect(error, String(error)).toMatchObject({budget: "steps"}); }
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok: true, returnValue: expected});
});
