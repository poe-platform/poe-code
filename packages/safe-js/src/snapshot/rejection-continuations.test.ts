import {expect,it,vi} from "vitest";
import {run} from "../run.js";
import {createRealm} from "../realm.js";
import {dump} from "../dump.js";
import {Budget} from "../interp/budget.js";
import {declareHostOperation} from "../interp/host-bridge.js";

it.each(["run","realm"].flatMap(api=>[false,true].map(handled=>({api,handled}))))(
  "preserves unobserved rejection state before a checkpoint ($api, handled=$handled)", async ({api,handled})=>{
    let entered!:()=>void;
    const ready=new Promise<void>(resolve=>{entered=resolve});
    const log=vi.fn(entered);
    const source=`${handled?'const promise=':''}Promise.reject(new Error("saved rejection"));
      console.log("checkpoint"); ${handled?'promise.catch(()=>{});':''}return 7;`;
    const realm=api==="realm"?createRealm({sink:{log,error:vi.fn()}}):undefined;
    const execution=realm?.evaluate(source)??run(source,{sink:{log,error:vi.fn()}});
    const completed=execution.catch(error=>error);
    const control=realm??execution as ReturnType<typeof run>;
    let snapshot;
    try {await ready;await control.pause();snapshot=JSON.parse(await dump(control));}
    finally {control.resume();await completed;await realm?.close();}
    const restored=api==="realm"?createRealm({snapshot,sink:{log,error:vi.fn()}}):undefined;
    try {
      const result=restored?.evaluate("return 99")??run(source,{snapshot,sink:{log,error:vi.fn()}});
      if(handled) expect(await result).toMatchObject({ok:true,returnValue:api==="realm"?99:7});
      else await expect(result).rejects.toMatchObject({name:"UnhandledRejectionError"});
      expect(log).toHaveBeenCalledExactlyOnceWith("checkpoint");
    } finally {await restored?.close();}
  }
);

it.each(["run", "realm"].flatMap(api => [
  {kind: "pending", setup: 'let reject; const promise=new Promise((_,fail)=>{reject=fail})', settle: 'reject(new Error("saved rejection"))'},
  {kind: "reaction", setup: 'let resolve; const source=new Promise(done=>{resolve=done}); const promise=source.then(()=>{throw new Error("saved rejection")})', settle: 'resolve()'},
  {kind: "settled", setup: 'const promise=Promise.reject(new Error("saved rejection"))', settle: ''}
].flatMap(state => ["none", "before", "after"].map(handler => ({api, ...state, handler})))))(
  "retains $kind rejection ownership through repeated checkpoints ($api, handler=$handler)",
  async ({api, setup, settle, handler}) => {
    const source=`${setup}; ${handler === "before" ? 'promise.catch(()=>{})' : ''};
      console.log("first"); console.log("second"); ${settle};
      ${handler === "after" ? 'promise.catch(()=>{})' : ''}; return 7;`;
    let snapshot: ReturnType<typeof JSON.parse> | undefined;
    for (let cycle=0; cycle<3; cycle++) {
      let entered!:()=>void;
      const ready=new Promise<void>(resolve=>{entered=resolve});
      const log=vi.fn(entered);
      const realm=api === "realm" ? createRealm({snapshot,sink:{log,error:vi.fn()}}) : undefined;
      const execution=realm?.evaluate(cycle === 0 ? source : "return 99") ?? run(source,{snapshot,sink:{log,error:vi.fn()}});
      const completed=execution.then(result=>({result}),error=>({error}));
      const control=realm ?? execution as ReturnType<typeof run>;
      let paused=false;
      try {
        if(cycle<2) {
          await ready;
          await control.pause();
          paused=true;
          snapshot=JSON.parse(await dump(control));
          control.resume();
          paused=false;
        }
        const outcome=await completed;
        if(handler === "none") expect(outcome).toMatchObject({error:{name:"UnhandledRejectionError"}});
        else expect(outcome).toMatchObject({result:{ok:true,returnValue:api === "realm" && cycle>0 ? 99 : 7}});
        expect(log.mock.calls).toEqual(["first","second"].slice(cycle).map(value=>[value]));
      } finally {if(paused) control.resume(); await completed; await realm?.close();}
    }
  }
);

it.each([false,true])("reissues a pending host call once per restore (reject=%s)", async reject => {
  const source='try{return await wait()}catch(error){return error.message}';
  let snapshot: ReturnType<typeof JSON.parse> | undefined;
  for(let cycle=0;cycle<3;cycle++) {
    let settle!:()=>void;
    const pending=new Promise<string>((resolve,fail)=>{settle=()=>reject ? fail(new Error("settled")) : resolve("settled")});
    const wait=vi.fn(()=>pending);
    const execution=run(source,{snapshot,bindings:{wait:declareHostOperation(wait,"re-issue")}});
    try {snapshot=JSON.parse(await dump(execution));}
    finally {settle();}
    expect(await execution).toMatchObject({ok:true,returnValue:"settled"});
    expect(wait).toHaveBeenCalledTimes(1);
  }
});

it.each(["run","realm"])("preserves the first discarded rejection when later promises are in scope (%s)", async api => {
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve});
  const source='Promise.reject("first"); const later=Promise.reject("second"); console.log("checkpoint"); return 7;';
  const original=api === "realm" ? createRealm({sink:{log:entered,error:vi.fn()}}) : undefined;
  const execution=original?.evaluate(source) ?? run(source,{sink:{log:entered,error:vi.fn()}});
  const completed=execution.catch(error=>error);
  const control=original ?? execution as ReturnType<typeof run>;
  let snapshot;
  try {await ready;await control.pause();snapshot=JSON.parse(await dump(control));}
  finally {control.resume();}
  const first=await completed;
  await original?.close();
  const restored=api === "realm" ? createRealm({snapshot}) : undefined;
  try {
    const second=await (restored?.evaluate("return 99") ?? run(source,{snapshot})).catch(error=>error);
    expect(second).toMatchObject({name:first.name,message:first.message});
    expect(first.message).toContain('first');
  } finally {await restored?.close();}
});

it.each(["run","realm"])("accounts for discarded rejection values before and after restore (%s)", async api => {
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve});
  const source='Promise.reject("x".repeat(30000));console.log("checkpoint");return 7;';
  const budget=new Budget({dataSize:100000});
  const realm=api === "realm" ? createRealm({budget,sink:{log:entered,error:vi.fn()}}) : undefined;
  const execution=realm?.evaluate(source) ?? run(source,{budget,sink:{log:entered,error:vi.fn()}});
  const completed=execution.catch(error=>error);
  const control=realm ?? execution as ReturnType<typeof run>;
  let snapshot;
  try {
    await ready;await control.pause();snapshot=JSON.parse(await dump(control));
    expect(budget.currentDataSize).toBeGreaterThanOrEqual(30000);
  } finally {control.resume();await completed;await realm?.close();}
  if(realm) expect(budget.currentDataSize).toBe(0);
  expect([...budget.retainedValues()]).toEqual([]);
  const restoredBudget=new Budget({dataSize:100000});
  const restored=api === "realm" ? createRealm({snapshot,budget:restoredBudget}) : undefined;
  const resumed=restored === undefined ? run(source,{snapshot,budget:restoredBudget}) : undefined;
  const settled=resumed?.catch(error=>error);
  const restoredControl=restored ?? resumed!;
  try {
    await restoredControl.pause();await dump(restoredControl);
    expect(restoredBudget.currentDataSize).toBeGreaterThanOrEqual(30000);
  } finally {
    restoredControl.resume();await settled;await restored?.close();
  }
  if(restored) expect(restoredBudget.currentDataSize).toBe(0);
  expect([...restoredBudget.retainedValues()]).toEqual([]);
});

it.each(["run","realm"].flatMap(api=>["all","allSettled","race","any"].map(method=>({api,method}))))(
  "keeps discarded subclass $method aggregates checkpointable ($api)", async ({api,method})=>{
    const source=`class Sub extends Promise {then(a,b){return super.then(a,b)}}
      Sub.${method}([new Promise(()=>{})]);return 1;`;
    let snapshot:ReturnType<typeof JSON.parse>|undefined;
    for(let cycle=0;cycle<3;cycle++) {
      const realm=api === "realm" ? createRealm({snapshot}) : undefined;
      const execution=realm?.evaluate(cycle === 0 ? source : "return 1") ?? run(source,{snapshot});
      try {
        expect(await execution).toMatchObject({ok:true,returnValue:1});
        snapshot=JSON.parse(await dump(realm ?? execution as ReturnType<typeof run>));
      } finally {await realm?.close();}
    }
  }
);
