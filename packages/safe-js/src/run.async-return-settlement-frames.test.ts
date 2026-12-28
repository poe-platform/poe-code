import {expect,it} from "vitest";
import {declareHostOperation,dump,run} from "./index.js";

it.each(["getter","proxy"].flatMap(kind=>[false,true].map(afterAwait=>({kind,afterAwait}))))("retains async return resolution inside a $kind (after await=$afterAwait)",async({kind,afterAwait})=>{
  const source=`let reads=0;async function f(){${afterAwait?"await Promise.resolve();":""}return ${kind==="getter"?`{get then(){reads++;delete this.then;mark();return resolve=>resolve(7);}}`
    :`new Proxy({then:resolve=>resolve(7)},{get(t,k,r){if(k==='then'){reads++;delete this.get;mark();}return Reflect.get(t,k,r);}})`};}
    return [await f(),reads];`;
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing return-resolution checkpoint");})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[7,1]});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated return resolution");}}}))
    .toMatchObject({ok:true,returnValue:[7,1]});
});

it.each([false,true])("resolves the return after finally and outside the body's catch (throws=%s)",async throwing=>{
  const source=`const events=[];async function f(){try{return {get then(){events.push('get');mark();
    ${throwing?"throw new TypeError('bad');":"return resolve=>{events.push('call');resolve(7);};"}
  }};}catch(e){events.push('inner');}finally{events.push('finally');}}
  try{events.push(await f());}catch(e){events.push(e.name);}return events;`;
  const expected=throwing?["finally","get","TypeError"]:["finally","get","call",7];
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing return-resolution checkpoint");})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated return getter");}}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it("resumes successive checkpoints in one return getter",async()=>{
  const source="let n=0;async function f(){await Promise.resolve();return {get then(){n++;mark(1);n++;mark(2);return resolve=>resolve(n);}};}return await f();";
  let snapshot;
  for(const point of [1,2]){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{if(n===point)entered.resolve();},"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing successive return checkpoint");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:2});}
  }
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated return work");}}}))
    .toMatchObject({ok:true,returnValue:2});
});

it.each(["boundary","resolver","scope"])("rejects an inconsistent async return %s",async kind=>{
  const source="async function f(){return {get then(){mark();return resolve=>resolve(7);}};}return await f();";
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing return checkpoint");})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:7});}
  const frame=Object.values(snapshot.heap).find((node:any)=>node.kind==="guest-generator"&&node.returnResolution!==undefined) as any;
  if(kind==="boundary")frame.yieldNodeId++;
  else if(kind==="resolver")snapshot.heap[frame.returnResolution.resolve.id].action="rejected";
  else frame.suspendedScope=frame.closureScope;
  await expect(run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated getter");}}}))
    .rejects.toMatchObject({name:"SnapshotValidationError"});
});

it.each(['finally-prefix','finally-awaited','finally-escaped','eval-inside','eval-escaped'])(
  'isolates return preparation from outer completion state (%s)',async kind=>{
    const inner=`async () => {${kind==='finally-awaited'?'await Promise.resolve();':''}return {get then(){delete this.then;mark();return resolve=>resolve(42);}};}`;
    const source=kind==='finally-escaped'?`let fn;async function outer(){try{return 1;}finally{fn=${inner};}}await outer();return await fn();`
      :kind.startsWith('finally')?`async function outer(){try{return 42;}finally{const inner=${inner};if(await inner()!==42)throw 'wrong';}}return await outer();`
      :kind==='eval-inside'?`return await eval(${JSON.stringify('('+inner+')()')});`
      :`const inner=eval(${JSON.stringify('('+inner+')')});return await inner();`;
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing nested return checkpoint');})]);
    let snapshot;
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:42});}
    expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated nested getter');}}}))
      .toMatchObject({ok:true,returnValue:42});
});
