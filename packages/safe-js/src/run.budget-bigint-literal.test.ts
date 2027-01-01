import {expect,it,vi} from "vitest";
import {Budget,dump,restore,run,type RunSnapshot} from "./index.js";

it.each([
  {source: "mark();return 1n", expected: 1n},
  {source: "let count=0;function f(){count++;mark();return 12345678901234567890n}return [f(),count]", expected: [12345678901234567890n, 1]},
  {source: "async function f(){mark();return 0xffn}return await f()", expected: 255n},
  {source: "function* f(){mark();yield 0b101n}return f().next().value", expected: 5n}
])("retains BigInt preparation across memory failure: $source", async ({source, expected}) => {
  let budget = new Budget({dataSize: 1000000}), limit = 0;
  const mark = vi.fn(() => {limit = budget.peakDataSize;});
  expect(await run(source, {budget, bindings: {mark}})).toMatchObject({ok: true, returnValue: expected});
  budget = new Budget({dataSize: limit});
  mark.mockClear();
  const task = run(source, {budget, bindings: {mark}});
  await expect(task).rejects.toMatchObject({budget: "dataSize"});
  expect(mark).toHaveBeenCalledOnce();
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  const states = Object.values(snapshot.heap as Record<string, any>)
    .flatMap(node => Object.values(node.expressionStates ?? {}) as Array<{kind: string; index: number}>);
  expect(states.some(state => state.kind === "bigint-literal" && state.index > 0)).toBe(true);
  mark.mockImplementation(() => {throw new Error("Repeated completed prefix");});
  for (let fork = 0; fork < 2; fork++)
    expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {mark}}))
      .toMatchObject({ok: true, returnValue: expected});
  expect(mark).toHaveBeenCalledOnce();
});

it.each([
  {source:'let calls=0;async function f(){calls++;return 123n}return [await f(),calls]',expected:[123n,1]},
  {source:'function* f(){yield 1234n}const it=f();return [it.next().value,it.next().done]',expected:[1234n,true]},
  {source:'return 1n',expected:1n},
  {source:'let calls=0;function f(){calls++;return 12345678901234567890n}return [f(),calls]',expected:[12345678901234567890n,1]},
  {source:'return [0xffn,0b101n,0o77n,1_000n]',expected:[255n,5n,63n,1000n]},
])('retains BigInt literal preparation across one-step slices: $source',async({source,expected})=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue:expected});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error,String(error)).toMatchObject({code:'budgetExceeded',budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});

it("validates BigInt literal progress against its source and supports repeated restore",async()=>{
  const source='return 12345n';
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<10;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({code:'budgetExceeded',budget:'steps'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    const heap=snapshot!.heap as Record<string,any>;
    const generator=Object.values(heap).find(node=>Object.values(node.expressionStates??{}).some((state:any)=>state.kind==='bigint-literal'));
    if(generator===undefined)continue;
    const key=Object.keys(generator.expressionStates).find(key=>generator.expressionStates[key].kind==='bigint-literal')!;
    expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:12345n});
    expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:12345n});
    for(const index of [-1,0.5,6,999]){
      const changed=structuredClone(snapshot!);
      const changedGenerator=Object.values(changed.heap!).find((node:any)=>node.expressionStates?.[key]?.kind==='bigint-literal') as any;
      changedGenerator.expressionStates[key].index=index;
      expect(()=>restore(changed,{source})).toThrow();
    }
    return;
  }
  throw new Error('No BigInt literal checkpoint');
});
