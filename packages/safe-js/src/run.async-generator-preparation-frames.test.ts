import {expect,it} from "vitest";
import {declareHostOperation,dump,run} from "./index.js";

it.each([
  {name:"yield then getter",source:"async function* f(){yield {get then(){mark();return r=>r(7);}};}return (await f().next()).value;"},
  {name:"return then getter",source:"async function* f(){return {get then(){mark();return r=>r(7);}};}return (await f().next()).value;"},
  {name:"yield constructor getter",source:"async function* f(){const p=Promise.resolve(7);Object.defineProperty(p,'constructor',{get(){mark();return Promise;}});yield p;}return (await f().next()).value;"},
  {name:"return constructor getter",source:"async function* f(){const p=Promise.resolve(7);Object.defineProperty(p,'constructor',{get(){mark();return Promise;}});return p;}return (await f().next()).value;"},
  {name:"injected return then getter",source:"async function* f(){yield 1;}const g=f();await g.next();return (await g.return({get then(){mark();return r=>r(7);}})).value;"},
  {name:"injected return constructor getter",source:"async function* f(){yield 1;}const g=f();await g.next();const p=Promise.resolve(7);Object.defineProperty(p,'constructor',{get(){mark();return Promise;}});return (await g.return(p)).value;"},
  {name:"self-deleting then getter",source:"async function* f(){yield {get then(){delete this.then;mark();return r=>r(7);}};}return (await f().next()).value;"},
  {name:"bound constructor getter",source:"async function* f(){const p=Promise.resolve(7);function ctor(){mark();return Promise;}Object.defineProperty(p,'constructor',{get:ctor.bind(null)});return p;}return (await f().next()).value;"},
  {name:"Proxy then lookup",source:"async function* f(){yield new Proxy({},{get(t,k){if(k==='then'){mark();return r=>r(7);}}});}return (await f().next()).value;"}
])("retains async generator $name across checkpoints",async({source})=>{
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing generator preparation checkpoint");})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:7});}
  for(let cycle=0;cycle<2;cycle++)
    expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated generator preparation");}}}))
      .toMatchObject({ok:true,returnValue:7});
});


it.each(["yield", "return"])("retains a rejected %s preparation and its finally block", async operation => {
  const source=`const reason={};let n=0;async function* f(){try{${operation} {get then(){n++;mark();throw reason;}};}finally{n++;}}try{await f().next();}catch(e){return [e===reason,n];}`;
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[true,2]});}
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated preparation");}}}))
    .toMatchObject({ok:true,returnValue:[true,2]});
});

it("retains successive yield and return preparation checkpoints", async () => {
  const source="let n=0;async function* f(){yield {get then(){n++;mark(1);n++;mark(2);return r=>r(7);}};return {get then(){n++;mark(3);return r=>r(8);}};}const g=f();const first=await g.next();const last=await g.next();return [first.value,last.value,last.done,n];";
  let snapshot;
  for(const point of [1,2,3]) {
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<point)throw new Error("Repeated preparation effect");
      if(n===point)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing preparation checkpoint");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[7,8,true,3]});}
  }
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated preparation effect");}}}))
    .toMatchObject({ok:true,returnValue:[7,8,true,3]});
});

it.each(["missing", "wrong", "unknown"])("rejects an inconsistent async return preparation phase: %s", async change => {
  const source="async function* f(){return {get then(){mark();return r=>r(7);}};}return (await f().next()).value;";
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:7});}
  const generator=Object.values(snapshot.heap).find((v:any)=>v.kind==="guest-generator" &&
    Object.values(v.expressionStates??{}).some((s:any)=>s.kind==="await"&&s.phase==="return")) as any;
  const state=Object.values(generator.expressionStates).find((s:any)=>s.kind==="await") as any;
  if(change==="missing")delete state.phase;
  else state.phase=change==="wrong"?"yield":"invalid";
  const {restore}=await import("./restore.js");
  expect(()=>restore(snapshot,{source})).toThrow();
});

it.each(["999", "({get then(){mark(2);return r=>r(999);}})"])("uses the injected return value after restored yield preparation: %s",async value=>{
  const source=`let n=0;async function* f(){try{yield {get then(){n++;mark(1);return r=>r(7);}};}finally{n++;}}const g=f();const first=await g.next();const last=await g.return(${value});return [first.value,last.value,last.done,n];`;
  let snapshot;
  for(const point of value==="999"?[1]:[1,2]) {
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<point)throw new Error("Repeated preparation");
      if(n===point)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing preparation checkpoint");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[7,999,true,2]});}
  }
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated preparation");}}}))
    .toMatchObject({ok:true,returnValue:[7,999,true,2]});
});

it.each(["bare return", "async function"])("rejects preparation at a non-awaiting %s boundary",async kind=>{
  const {validateGuestFunctionAst}=await import("./snapshot/guest-ast-validation.js");
  const origin={type:"FunctionDeclaration",async:true,generator:true,params:[],body:{type:"BlockStatement",nodeId:1,body:[{type:"ReturnStatement",nodeId:2,argument:{type:"NumericLiteral",value:7}}]}};
  const record={kind:"guest-generator",async:true,driver:{id:3},checkpoint:true,state:"suspended",yieldNodeId:2,blockScopes:{1:{id:4}},expressionStates:{2:{kind:"await",phase:"return",value:7,frame:{id:5}}}};
  const heap={5:{kind:"reflection-frame",operation:"Promise.resolve"}};
  expect(()=>validateGuestFunctionAst(record,origin,heap,()=>undefined)).not.toThrow();
  if(kind==="bare return") Reflect.deleteProperty(origin.body.body[0],"argument");
  else {origin.generator=false;Object.assign(record,{async:false,asyncFunction:true});Reflect.deleteProperty(record,"driver");}
  expect(()=>validateGuestFunctionAst(record,origin,heap,()=>undefined)).toThrow();
});
