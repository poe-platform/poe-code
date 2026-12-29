import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name:"break", loop:"for(const v of it)break", expected:["body","get","close"]},
  {name:"return", loop:"function f(){for(const v of it)return 7} f()", expected:["body","get","close"]},
  {name:"throw", loop:"try{for(const v of it)throw 7}catch(e){log.push(e)}", expected:["body","get","close",7]},
  {name:"async break", loop:"for await(const v of it)break", expected:["body","get","close"]}
])("preserves inherited for-of return lookup on $name", async ({loop, expected}) => {
  const source=`const log=[];const it=Object.create({
    [Symbol.iterator](){return this},
    next(){log.push('body');return {value:1}},
    get return(){log.push('get');return ()=>{log.push('close');return {}}}
  });await 0;${loop};return log`;
  const initial=run(source);
  let snapshot: RunSnapshot = JSON.parse(await dump(initial)), result;
  expect(await initial).toMatchObject({ok:true,returnValue:expected});
  for(let slice=0;slice<110;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:3})});
    try{result=await task;break;}
    catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});

it.each(["sync", "async", "from-sync"])("retains %s iterator result reads with one-step slices", async mode => {
  const source=`let n=0;const it={ [Symbol.${mode === "async" ? "asyncIterator" : "iterator"}](){return this},
    next(){return Object.create({done:n++>0,value:1})},
    return(){return Object.create({done:true,value:2})}};
    await 0;for ${mode !== "sync" ? "await" : ""}(const x of it)break;return n`;
  const initial=run(source);
  let snapshot: RunSnapshot = JSON.parse(await dump(initial)), result;
  expect(await initial).toMatchObject({ok:true,returnValue:1});
  for(let slice=0;slice<160;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}
    catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:1});
});

it("independently restores each loop property lookup after completed effects", async () => {
  const source=`const log=[];const it=Object.create({
    [Symbol.iterator](){return this},next(){log.push('next');return Object.create({
      get done(){log.push('done');return false},get value(){log.push('value');return 1}})},
    get return(){log.push('return');return ()=>{log.push('close');return Object.create({done:true})}}
  });await 0;for await(const x of it)break;return log`;
  const expected={ok:true,returnValue:['next','done','value','return','close']};
  const initial=run(source);
  let snapshot: RunSnapshot = JSON.parse(await dump(initial)), result;
  expect(await initial).toMatchObject(expected);
  const restored=new Set<string>();
  for(let slice=0;slice<160;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}
    catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
    const states=Object.values(snapshot!.heap ?? {}).flatMap(entry => Object.values((entry as {expressionStates?: Record<string,unknown>}).expressionStates ?? {}));
    for(const value of states){
      const state=value as {kind:string;phase:string;call?:unknown;closeProperty?:unknown;readProperty?:unknown;iterator?:{read?:{lookup?:unknown;property:string}}};
      if(state.kind !== "for-of-iterator" || state.call !== undefined)continue;
      const property=state.closeProperty !== undefined ? "return" : state.iterator?.read?.lookup !== undefined ? state.iterator.read.property : undefined;
      if(property === undefined || restored.has(property))continue;
      restored.add(property);
      for(let fork=0;fork<2;fork++)expect(await run(source,{snapshot})).toMatchObject(expected);
    }
  }
  expect(result).toMatchObject(expected);
  expect([...restored].sort()).toEqual(['done','return','value']);
});

it("restores a legacy async-from-sync getter and checkpoints its following await", async () => {
  const source=`const it={[Symbol.iterator](){return this},next(){return {done:false,
    get value(){delete this.value;mark();return 7}}}};for await(const x of it)return x`;
  const entered=Promise.withResolvers<void>();
  const mark=declareHostOperation(()=>entered.resolve(),"re-issue");
  const initial=run(source,{bindings:{mark}});
  await entered.promise;
  let snapshot: RunSnapshot;
  try{
    await initial.pause();snapshot=JSON.parse(await dump(initial));
  }finally{initial.resume();expect(await initial).toMatchObject({ok:true,returnValue:7});}
  for(const entry of Object.values(snapshot!.heap ?? {})){
    const states=(entry as {expressionStates?:Record<string,unknown>}).expressionStates;
    for(const value of Object.values(states ?? {})){
      const state=value as {kind:string;call?:{property?:unknown};iterator?:{read?:{lookup?:unknown}}};
      if(state.kind !== "for-of-iterator")continue;
      if(state.call)delete state.call.property;
      if(state.iterator?.read)delete state.iterator.read.lookup;
    }
  }
  const restored=run(source,{snapshot:snapshot!,bindings:{mark:declareHostOperation(()=>{throw new Error("repeated getter")},"re-issue")}});
  const next:RunSnapshot=JSON.parse(await dump(restored));
  expect(await restored).toMatchObject({ok:true,returnValue:7});
  expect(await run(source,{snapshot:next,bindings:{mark}})).toMatchObject({ok:true,returnValue:7});
});

it.each(["done","value"])("retains a throwing adapter %s read through rejection", async property => {
  const source=`let calls=0;const it={[Symbol.iterator](){return this},next(){return {
    get ${property}(){calls++;throw 7}}}};await 0;try{for await(const x of it){}}catch(e){return [e,calls]}`;
  const initial=run(source);
  let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject({ok:true,returnValue:[7,1]});
  for(let slice=0;slice<60;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}
    catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:[7,1]});
});
