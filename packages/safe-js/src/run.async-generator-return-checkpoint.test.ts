import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";
import {restore} from "./restore.js";
import {SnapshotValidationError} from "./snapshot/validation.js";

it("keeps the original return promise while a failed constructor drains a reentrant request",async()=>{
  const source=`const failure={};let queued;async function* g(){}const it=g();
    const value=Object.defineProperty(Promise.resolve(1),"constructor",{get(){
      queued=it.return({get then(){mark();return resolve=>resolve(99)}});throw failure;
    }});
    const first=it.return(value);const outcomes=await Promise.allSettled([first,queued]);
    return [outcomes[0].reason===failure,outcomes[1].value];`;
  const expected={ok:true,returnValue:[true,{value:99,done:true}]};
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
    throw new Error("Repeated reentrant request getter");
  },"re-issue")}})).toMatchObject(expected);
});

it.each(["start", "completed", "queued"])("settles only the %s return when its restored constructor getter throws",async state=>{
  const source=`const failure={};async function* g(){return 1;}const it=g();
    ${state === "completed" ? 'await it.next();' : state === "queued" ? 'const first=it.next();' : ''}
    const value=Object.defineProperty(Promise.resolve(1),"constructor",{get(){mark();throw failure}});
    let returned=false;try{const second=it.return(value);returned=true;const third=it.return(99);
      const outcomes=await Promise.allSettled([second,third]);return [returned,outcomes[0].reason===failure,outcomes[1].status,outcomes[1].value];
    }catch(error){return [returned,"sync",error===failure]}`;
  const expected={ok:true,returnValue:[true,true,"fulfilled",{value:99,done:true}]};
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
    throw new Error("Repeated throwing constructor getter");
  },"re-issue")}})).toMatchObject(expected);
});

it("releases failed return preparation before the next async generator request", async()=>{
  const source=`async function* g(){}const it=g(),failure={};const value=Object.defineProperty(Promise.resolve(1),"constructor",{get(){throw failure}});
    let caught=false;try{await it.return(value)}catch(error){caught=error===failure;}
    return [caught,await it.return(42),await it.next()];`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:[true,{value:42,done:true},{value:undefined,done:true}]});
});

it.each(["start", "completed", "queued"])("advances %s async generator returns through one-step slices", async state=>{
  const source=`let log=[];async function* g(){return 1;}const it=g();await 0;
    ${state === "completed" ? 'await it.next();' : state === "queued" ? 'const first=it.next();' : ''}
    const result=it.return({get then(){log.push("get");return resolve=>{log.push("resolve");resolve(42)}}});
    ${state === "queued" ? 'await first;' : ''}return [await result,log];`;
  const expected={ok:true,returnValue:[{value:42,done:true},["get","resolve"]]};
  const initial=run(source);
  let snapshot=JSON.parse(await dump(initial)), result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<80;slice++) {
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try {result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  }
  expect(result).toMatchObject(expected);
});

it("resumes async generator return assimilation after exhausting a step slice",async()=>{
  const source=`let log=[];async function* g(){yield 1;}const it=g();const result=await it.return({
    get then(){log.push("then");for(let i=0;i<10;i++){}return resolve=>resolve(42);}});return [result,log];`;
  const expected={ok:true,returnValue:[{value:42,done:true},["then"]]};
  expect(await run(source)).toMatchObject(expected);
  const task=run(source,{budget:new Budget({maxSteps:17})});
  await expect(task).rejects.toMatchObject({budget:"steps"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,budget:new Budget({maxSteps:10000})})).toMatchObject(expected);
});

it.each(["start","completed","queued"].flatMap(state=>["then","constructor"].map(hook=>({state,hook}))))(
  "resumes $state generator return during its $hook getter",async({state,hook})=>{
    const value=hook === "then" ? `{get then(){log.push("get");mark();return resolve=>resolve(42)}}`
      : `Object.defineProperty(Promise.resolve(42),"constructor",{get(){log.push("get");mark();return Promise}})`;
    const source=`const log=[];async function* g(){return 1;}const it=g();
      ${state === "completed" ? 'await it.next();' : state === "queued" ? 'const first=it.next();' : ''}
      const result=it.return(${value});${state === "queued" ? 'await first;' : ''}return [await result,log];`;
    const expected={ok:true,returnValue:[{value:42,done:true},["get"]]};
    const entered=Promise.withResolvers<void>();
    const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
    await Promise.race([entered.promise,original.then(()=>{throw new Error("Getter was not reached");})]);
    let snapshot;
    try{await original.pause();snapshot=JSON.parse(await dump(original));}
    finally{original.resume();expect(await original).toMatchObject(expected);}
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
      throw new Error("Repeated completed getter");
    },"re-issue")}})).toMatchObject(expected);
    if(state === "start" && hook === "then") {
      for(const change of ["resolver", "value", "method", "argument", "return promise"]) {
      const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
      const driver=Object.values(heap).find(node=>node.kind === "async-generator-driver");
      const preparation=heap[driver.preparation.id].entries;
      const capability=heap[preparation.state.id].entries;
      const frame=heap[driver.frame.id];
      if(change === "resolver") capability.resolve=capability.reject;
      if(change === "value") preparation.value={kind:"undefined"};
      if(change === "method") driver.requests[0].method="next";
      if(change === "argument") heap[frame.call.args.id].items[0]={kind:"undefined"};
      if(change === "return promise") frame.returnValue=capability.promise;
      expect(()=>restore(invalid,{source,bindings:{mark:()=>{}}}),change).toThrow(SnapshotValidationError);
      }
    }
  }
);
