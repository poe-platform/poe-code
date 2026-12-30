import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
  {member:"return(){closed++;return {}}",expected:["TypeError",1]},
  {member:"get return(){closed++;return ()=>({})}",expected:["TypeError",1]},
  {member:"get return(){closed++;throw 9}",expected:[9,1]}
])("retains missing delegated throw cleanup with $member",async({member,expected})=>{
  const source=`let closed=0;const it={[Symbol.iterator](){return this},next(){return {value:1}},${member}};
    async function* f(){yield* it}const g=f();await g.next();try{await g.throw(7)}catch(e){return [e.name??e,closed]}`;
  const initial=run(source);
  let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject({ok:true,returnValue:expected});
  for(let slice=0;slice<140;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}
    catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});

it.each([
  {member: 'get throw(){log.push("throw");return undefined},get return(){log.push("return");return ()=>{log.push("close");return {}}}', expected: ["TypeError", ["throw", "return", "close"]]},
  {member: 'throw(value){log.push(value);return {done:true,value:8}}', expected: [8, [7]]},
  {member: 'get throw(){log.push("throw");throw 9}', expected: [9, ["throw"]]},
  {member: 'get throw(){log.push("throw");return 42}', expected: ["TypeError", ["throw"]]},
  {member: 'return(){log.push("close");return 42}', expected: ["TypeError", ["close"]]},
  {member: 'return(){log.push("close");throw 9}', expected: [9, ["close"]]},
  {member: '', expected: ["TypeError", []]}
])("preserves delegated operation effects and errors: $member", async ({member, expected}) => {
  const source = `const log=[];const it={[Symbol.iterator](){return this},next(){return {value:1}},${member}};
    async function* f(){return yield* it}const g=f();await g.next();
    try{return [(await g.throw(7)).value,log]}catch(e){return [e.name??e,log]}`;
  const initial = run(source);
  let snapshot: RunSnapshot = JSON.parse(await dump(initial));
  expect(await initial).toMatchObject({ok:true,returnValue:expected});
  let result, forked = false;
  for (let slice = 0; slice < 140; slice++) {
    const task = run(source, {snapshot, budget:new Budget({maxSteps:member === "" ? 1 : 3})});
    try {result = await task; break;}
    catch (error) {expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot = JSON.parse(await dump(task, {onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    const operations = Object.values(snapshot.heap ?? {}).filter(value => {
      const generator = value as {kind: string; expressionStates?: Record<string, {kind: string; iterator?: {operation?: {method: string}}}>};
      return generator.kind === "guest-generator" && Object.values(generator.expressionStates ?? {}).some(state =>
        state.kind === "yield-delegate" && state.iterator?.operation?.method === "throw");
    });
    if (!forked && operations.length > 0) {
      expect(await run(source, {snapshot})).toMatchObject({ok:true,returnValue:expected});
      expect(await run(source, {snapshot})).toMatchObject({ok:true,returnValue:expected});
      forked = true;
    }
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
  expect(forked).toBe(true);
});

it("resumes delegated Proxy method reads without repeating traps", async () => {
  const source = `const log=[];const target={[Symbol.iterator](){return this},next(){return {value:1}},return(){log.push("close");return {}}};
    const it=new Proxy(target,{get(t,k,r){if(k==="throw"||k==="return")log.push(k);return Reflect.get(t,k,r)}});
    async function* f(){yield* it}const g=f();await g.next();try{await g.throw(7)}catch(e){return [e.name,log]}`;
  const expected = {ok:true,returnValue:["TypeError",["throw","return","close"]]};
  const initial = run(source);
  let snapshot: RunSnapshot = JSON.parse(await dump(initial)), result;
  expect(await initial).toMatchObject(expected);
  for (let slice = 0; slice < 180; slice++) {
    const task = run(source, {snapshot, budget:new Budget({maxSteps:3})});
    try {result = await task; break;}
    catch (error) {expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot = JSON.parse(await dump(task, {onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it("resumes a legacy delegated getter after it deletes its method property", async () => {
  const source='let gets=0;const it={[Symbol.iterator](){return this},next(){return {value:1}},get throw(){gets++;delete this.throw;let n=0;for(let i=0;i<3;i++)n++;return v=>({done:true,value:v})}};async function* f(){return yield* it}const g=f();await g.next();return [(await g.throw(7)).value,gets]';
  const original=run(source);
  let snapshot:RunSnapshot=JSON.parse(await dump(original));
  expect(await original).toMatchObject({ok:true,returnValue:[7,1]});
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try {await task;break;}
    catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    const legacy=structuredClone(snapshot);
    for(const entry of Object.values(legacy.heap??{})){
      const generator=entry as {expressionStates?:Record<string,{
        kind:string;call?:{getter?:true;property?:unknown};
        iterator:{kind:string;inner:{value:{id:number}};operation?:unknown}
      }>};
      for(const state of Object.values(generator.expressionStates??{})){
        if(state.kind!=="yield-delegate" || !state.call?.getter || state.iterator.kind!=="async-from-sync" || !state.iterator.operation)continue;
        const target=legacy.heap![String(state.iterator.inner.value.id)] as {state:{properties:{properties:[string,unknown][]}}};
        if(target.state.properties.properties.some(([key])=>key==="throw"))continue;
        delete state.iterator.operation;
        delete state.call.property;
        for(let fork=0;fork<2;fork++)expect(await run(source,{snapshot:legacy})).toMatchObject({ok:true,returnValue:[7,1]});
        return;
      }
    }
  }
  throw new Error("No suspended getter after method deletion was captured.");
});
