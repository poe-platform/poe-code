import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name:"rejected promise",value:"Promise.reject(7)"},
  {name:"throwing then getter",value:"{get then(){throw 7}}"},
  {name:"throwing Promise constructor getter",value:'Object.defineProperty(Promise.resolve(1),"constructor",{get(){throw 7}})'}
])("retains Proxy iterator cleanup after a $name", async ({name,value}) => {
  const source = `const log=[];
    const target={[Symbol.iterator](){return this},next(){return {value:${value}}},return(){log.push("close");return {}}};
    const it=new Proxy(target,{get(t,k,r){if(k==="return")log.push("get");return Reflect.get(t,k,r)}});
    try{for await(const x of it){}}catch(e){return [e,log]}`;
  const expected = {ok:true,returnValue:[7,["get","close"]]};
  const original = run(source);
  let snapshot: RunSnapshot = JSON.parse(await dump(original)), result;
  expect(await original).toMatchObject(expected);
  for (let slice=0; slice<120; slice++) {
    const task=run(source,{snapshot,budget:new Budget({maxSteps:name === "rejected promise" ? 1 : 2})});
    try {result=await task;break;}
    catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each([
  {name:"self-deleting accessor",member:'get return(){log.push("getter");delete this.return;return ()=>{log.push("close");return {}}}',trap:'return Reflect.get(t,k,r)',log:["get","getter","close"]},
  {name:"throwing trap",member:'return(){log.push("close");return {}}',trap:'if(k==="return")throw 9;return Reflect.get(t,k,r)',log:["get"]},
  {name:"throwing close",member:'return(){log.push("close");throw 9}',trap:'return Reflect.get(t,k,r)',log:["get","close"]},
  {name:"primitive close result",member:'return(){log.push("close");return 42}',trap:'return Reflect.get(t,k,r)',log:["get","close"]},
  {name:"missing return",member:'',trap:'return Reflect.get(t,k,r)',log:["get"]}
])("preserves the original rejection through $name cleanup and independent forks", async ({member,trap,log}) => {
  const source = `const log=[];const target={[Symbol.iterator](){return this},next(){return {value:Promise.reject(7)}},${member}};
    const it=new Proxy(target,{get(t,k,r){if(k==="return")log.push("get");${trap}}});
    try{for await(const x of it){}}catch(e){return [e,log]}`;
  const expected = {ok:true,returnValue:[7,log]};
  const original=run(source);
  let snapshot:RunSnapshot=JSON.parse(await dump(original)),result,forked=false;
  expect(await original).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}
    catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    if(!forked && Object.values(snapshot.heap??{}).some(value=>{
      const reaction=value as {kind:string;iterator?:{lookup?:unknown}};
      return reaction.kind==="promise-reaction" && reaction.iterator?.lookup!==undefined;
    })){
      const before=JSON.stringify(snapshot);
      for(let fork=0;fork<2;fork++)expect(await run(source,{snapshot})).toMatchObject(expected);
      expect(JSON.stringify(snapshot)).toBe(before);
      forked=true;
    }
  }
  expect(result).toMatchObject(expected);
  expect(forked).toBe(true);
});

it("resumes a legacy cleanup getter after it deletes its return property", async () => {
  const source = `const log=[];const it={[Symbol.iterator](){return this},next(){return {value:Promise.reject(7)}},
    get return(){log.push("get");delete this.return;let n=0;for(let i=0;i<3;i++)n++;return ()=>{log.push("close");return {}}}};
    try{for await(const x of it){}}catch(e){return [e,log]}`;
  const expected={ok:true,returnValue:[7,["get","close"]]};
  const original=run(source);
  let snapshot:RunSnapshot=JSON.parse(await dump(original));
  expect(await original).toMatchObject(expected);
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{await task;break;}
    catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    const legacy=structuredClone(snapshot);
    for(const entry of Object.values(legacy.heap??{})){
      const reaction=entry as {kind:string;call?:{getter?:true;property?:unknown};iterator?:{lookup?:unknown;close:{value:{id:number}}}};
      if(reaction.kind!=="promise-reaction"||!reaction.call?.getter||!reaction.iterator?.lookup)continue;
      const target=legacy.heap![String(reaction.iterator.close.value.id)] as {state:{properties:{properties:[string,unknown][]}}};
      if(target.state.properties.properties.some(([key])=>key==="return"))continue;
      delete reaction.iterator.lookup;
      delete reaction.call.property;
      for(let fork=0;fork<2;fork++)expect(await run(source,{snapshot:legacy})).toMatchObject(expected);
      return;
    }
  }
  throw new Error("No suspended cleanup getter after property deletion was captured.");
});

it("checkpoints inherited cleanup lookup before entering a guest call",async()=>{
  const source=`const log=[];let proto={return(){log.push("close");return {}}};
    for(let i=0;i<4;i++)proto=Object.create(proto);
    proto[Symbol.iterator]=function(){return this};proto.next=function(){return {value:wait().then(()=>{throw 7})}};
    try{for await(const x of proto){}}catch(e){return [e,log]}`;
  const entered=Promise.withResolvers<void>(),pending=Promise.withResolvers<void>();
  const original=run(source,{bindings:{wait:declareHostOperation(()=>{entered.resolve();return pending.promise},"re-issue")}});
  await entered.promise;
  let snapshot:RunSnapshot=JSON.parse(await dump(original)),result;
  pending.resolve();
  const expected={ok:true,returnValue:[7,["close"]]};
  expect(await original).toMatchObject(expected);
  for(let slice=0;slice<40;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1}),bindings:{wait:declareHostOperation(()=>Promise.resolve(),"re-issue")}});
    try{result=await task;break;}
    catch(error){expect(error).toMatchObject({code:'budgetExceeded',budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});
