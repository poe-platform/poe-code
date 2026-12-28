import {expect,it} from "vitest";
import {declareHostOperation,dump,run} from "./index.js";

it.each(["sync", "async", "fallback"].flatMap(hint => ["getter", "proxy"].map(kind => ({hint,kind}))))(
  "resumes $hint disposal method acquisition through a $kind", async ({hint,kind}) => {
    const key=hint === "async" ? "asyncDispose" : "dispose";
    const target=kind === "getter"
      ? `{get [Symbol.${key}](){events.push('get');delete this[Symbol.${key}];mark();return function(){events.push(this===resource?'dispose':'wrong receiver');};}}`
      : `new Proxy({[Symbol.${key}](){events.push(this===resource?'dispose':'wrong receiver');}}, {get(t,k,r){if(k===Symbol.${key}){events.push('get');delete this.get;mark();}return Reflect.get(t,k,r);}})`;
    const source=`const events=[];const resource=${target};{${hint==='sync'?'using':'await using'} r=(events.push('init'),resource);events.push('body');}return events;`;
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing resource checkpoint");})]);
    let snapshot;
    try {await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally {execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:['init','get','body','dispose']});}
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated acquisition");}}}))
      .toMatchObject({ok:true,returnValue:['init','get','body','dispose']});
  });

it.each(['of','classic','multiple','function','async-function','generator','async-generator'])("resumes resource acquisition in a %s declaration",async kind=>{
  const resource="{get [Symbol.dispose](){events.push('get');mark();return ()=>events.push('dispose');}}";
  const statement=kind==='of'?`for(using r of [${resource}]){events.push('body');}`
    :kind==='classic'?`for(using r=${resource};!events.includes('body');){events.push('body');}`
    :kind==='multiple'?`{using a={ [Symbol.dispose](){events.push('dispose-a');}}, r=${resource};events.push('body');}`
    :kind==='async-function'?`async function f(){await Promise.resolve();await using r=${resource};events.push('body');}await f();`
    :kind==='generator'?`function* f(){using r=${resource};events.push('body');}f().next();`
    :kind==='async-generator'?`async function* f(){await using r=${resource};events.push('body');}await f().next();`
    :`function f(){using r=${resource};events.push('body');}f();`;
  const source=`const events=[];${statement}return events;`;
  const expected=['get','body','dispose',...(kind==='multiple'?['dispose-a']:[])];
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing nested acquisition');})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated nested acquisition');}}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it.each([false,true])('preserves successive fallback getters and acquisition errors (throws=%s)',async throwing=>{
  const source=`const events=[];try{{using a={[Symbol.dispose](){events.push('dispose-a');}};
    await using b={get [Symbol.asyncDispose](){events.push('async');mark(1);return null;},
      get [Symbol.dispose](){events.push('sync');mark(2);${throwing?"throw new TypeError('bad');":"return ()=>events.push('dispose-b');"}}};events.push('body');}}
    catch(e){events.push(e.name);}return events;`;
  const expected=throwing?['async','sync','dispose-a','TypeError']:['async','sync','body','dispose-b','dispose-a'];
  let snapshot;
  for(const point of [1,2]){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{if(n===point)entered.resolve();},'re-issue')}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing fallback checkpoint');})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  }
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated fallback lookup');}}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it.each([false,true])('continues later iterations after resource acquisition (async=%s)',async async=>{
  const source=`const events=[];const make=n=>({get [Symbol.dispose](){events.push('get'+n);mark(n);return ()=>events.push('dispose'+n);}});
    for(${async?'await using':'using'} r of [make(1),make(2)]){events.push('body');}return events;`;
  const expected=['get1','body','dispose1','get2','body','dispose2'];
  let snapshot;
  for(const point of [1,2]){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{if(n===point)entered.resolve();},'re-issue')}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing iteration checkpoint');})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  }
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated iteration');}}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it.each(['phase','index','call'])('rejects inconsistent resource acquisition %s',async kind=>{
  const source='using r={get [Symbol.dispose](){mark();return ()=>{};}};';
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error('Missing acquisition checkpoint');})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true});}
  const frame=Object.values(snapshot.heap).find((node:any)=>node.kind==='guest-generator'&&Object.values(node.expressionStates??{}).some((state:any)=>state.kind==='declaration'&&state.phase!==undefined)) as any;
  const state=Object.values(frame.expressionStates).find((state:any)=>state.kind==='declaration'&&state.phase!==undefined) as any;
  if(kind==='phase')state.phase='async';
  else if(kind==='index')state.index++;
  else delete state.call;
  await expect(run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated acquisition');}}}))
    .rejects.toMatchObject({name:'SnapshotValidationError'});
});
