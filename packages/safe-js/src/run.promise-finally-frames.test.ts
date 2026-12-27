import {expect,it} from "vitest";
import {declareHostOperation,dump,run} from "./index.js";

it.each([
  {name:"cleanup callback",source:"let calls=0;const result=await Promise.resolve(7).finally(()=>{calls++;mark();});return [result,calls];",expected:[7,1]},
  {name:"cleanup result then getter",source:"let calls=0,n=0;const value={get then(){n++;mark();return undefined;}};const result=await Promise.resolve(7).finally(()=>{calls++;return value;});return [result,calls,n];",expected:[7,1,1]},
  {name:"cleanup result constructor getter",source:"let calls=0,n=0;const p=Promise.resolve();Object.defineProperty(p,'constructor',{get(){if(++n===1)mark();return Promise;}});const result=await Promise.resolve(7).finally(()=>{calls++;return p;});return [result,calls,n];",expected:[7,1,2]},
  {name:"cleanup promise then getter",source:"let calls=0;const p=Promise.resolve();const then=p.then;Object.defineProperty(p,'then',{get(){mark();return then;}});const result=await Promise.resolve(7).finally(()=>{calls++;return p;});return [result,calls];",expected:[7,1]},
  {name:"rejected source",source:"let calls=0;const reason={};const p=Promise.reject(reason).finally(()=>{calls++;mark();});return [await p.catch(e=>e===reason),calls];",expected:[true,1]},
  {name:"cleanup throw",source:"let calls=0;const reason={};return [await Promise.resolve(7).finally(()=>{calls++;mark();throw reason;}).catch(e=>e===reason),calls];",expected:[true,1]},
  {name:"cleanup getter throw",source:"let calls=0;const reason={};const value={get then(){mark();throw reason;}};return [await Promise.resolve(7).finally(()=>{calls++;return value;}).catch(e=>e===reason),calls];",expected:[true,1]},
  {name:"bound cleanup",source:"let calls=0;function cleanup(x){calls++;mark();return this.n+x;}const result=await Promise.resolve(7).finally(cleanup.bind({n:2},3));return [result,calls];",expected:[7,1]},
  {name:"Proxy cleanup",source:"let calls=0;const cleanup=new Proxy(()=>{}, {apply(t,v,a){calls++;mark();return 99;}});return [await Promise.resolve(7).finally(cleanup),calls];",expected:[7,1]},
  {name:"async cleanup",source:"let calls=0;return [await Promise.resolve(7).finally(async()=>{await Promise.resolve();calls++;mark();return 99;}),calls];",expected:[7,1]},
  {name:"original intrinsic resolve",source:"const resolve=Promise.resolve.bind(Promise);Promise.resolve=()=>{throw new Error('replaced resolve');};let calls=0;return [await resolve(7).finally(()=>{calls++;mark();return 99;}),calls];",expected:[7,1]},
  {name:"custom cleanup species construction",source:"let constructions=0,calls=0;function C(exec){const p=new Promise(exec);if(++constructions===2)mark();return p;}const p=Promise.resolve(7);p.constructor={[Symbol.species]:C};return [await p.finally(()=>{calls++;return 99;}),calls,constructions];",expected:[7,1,2]},
  {name:"cleanup then invocation",source:"const p=Promise.resolve();const then=p.then;p.then=function(...args){mark();return then.apply(this,args);};return await Promise.resolve(7).finally(()=>p);",expected:7},
])("retains $name across repeated restores",async({source,expected})=>{
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing cleanup checkpoint");})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated cleanup work");}}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it("restores an existing checkpoint taken inside the cleanup callback",async()=>{
  const source="let n=0;const result=await Promise.resolve(7).finally(()=>{n++;mark();return 99;});return [result,n];";
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[7,1]});}
  const reaction=Object.values(snapshot.heap).find((v:any)=>v.kind==="promise-reaction"&&v.call!==undefined&&snapshot.heap[v.call.frame?.id]?.operation==="Promise.finally") as any;
  const oldFrameId=reaction.call.frame.id;
  reaction.call=snapshot.heap[oldFrameId].call;
  delete snapshot.heap[oldFrameId];
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated cleanup callback");}}}))
    .toMatchObject({ok:true,returnValue:[7,1]});
});

it.each([
  {name:"phase",source:"let n=0;return await Promise.resolve(7).finally(()=>{n++;mark();return 99;});"},
  {name:"callback arguments",source:"let n=0;return await Promise.resolve(7).finally(()=>{n++;mark();return 99;});"},
  {name:"resolver receiver",source:"return await Promise.resolve(7).finally(()=>({get then(){mark();return undefined;}}));"},
  {name:"then receiver",source:"const p=Promise.resolve();const then=p.then;Object.defineProperty(p,'then',{get(){mark();return then;}});return await Promise.resolve(7).finally(()=>p);"},
  {name:"invoke handler",source:"const p=Promise.resolve();const then=p.then;p.then=function(...args){mark();return then.apply(this,args);};return await Promise.resolve(7).finally(()=>p);"},
  {name:"invoke completion value",source:"const p=Promise.resolve();const then=p.then;p.then=function(...args){mark();return then.apply(this,args);};return await Promise.resolve(7).finally(()=>p);"},
])("rejects inconsistent cleanup frame: $name",async({name,source})=>{
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:7});}
  const frame=Object.values(snapshot.heap).find((v:any)=>v.kind==="reflection-frame"&&v.operation==="Promise.finally") as any;
  const progress=snapshot.heap[frame.state.id].entries;
  if(name==="phase")progress.phase="done";
  if(name==="callback arguments")snapshot.heap[frame.call.args.id].items.push(42);
  if(name==="resolver receiver"||name==="then receiver")frame.call.thisValue=42;
  if(name==="invoke handler")progress.handler=frame.call.callee;
  if(name==="invoke completion value")snapshot.heap[progress.handler.id].handler.value=99;
  const {restore}=await import("./restore.js");
  expect(()=>restore(snapshot,{source})).toThrow();
});

it("resumes successive cleanup phases without repeating the callback",async()=>{
  const source="let calls=0,reads=0;const value={get then(){reads++;mark(2);return undefined;}};return [await Promise.resolve(7).finally(()=>{calls++;mark(1);return value;}),calls,reads];";
  let snapshot;
  for(const point of [1,2]){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<point)throw new Error("Repeated cleanup phase");
      if(n===point)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing cleanup checkpoint");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[7,1,1]});}
  }
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated cleanup phase");}}}))
    .toMatchObject({ok:true,returnValue:[7,1,1]});
});

it.each(["proxy", "prototype proxy", "trap accessor"])("restores cleanup then lookup through a %s",async kind=>{
  const source=`let inCleanup=false;const target=Promise.resolve();
    const handler=${kind==="trap accessor"?"{get get(){if(inCleanup)mark();return (t,k,r)=>k==='then'?(...a)=>t.then(...a):Reflect.get(t,k,r);}}":"{get(t,k,r){if(k==='then'){if(inCleanup)mark();return (...a)=>t.then(...a);}return Reflect.get(t,k,r);}}"};
    const proxy=new Proxy(target,handler);const result=${kind==="prototype proxy"?"Object.create(proxy)":"proxy"};
    function C(exec){if(!inCleanup)return new Promise(exec);exec(()=>{},()=>{});return result;}
    const p=Promise.resolve(7);p.constructor={[Symbol.species]:C};return await p.finally(()=>{inCleanup=true;return 99;});`;
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:7});}
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated Proxy lookup");}}}))
    .toMatchObject({ok:true,returnValue:7});
});

it.each(["value", "action", "resolve receiver", "callback owner"])("validates a guest-invoked cleanup handler's %s",async change=>{
  const cleanup=change==="resolve receiver"?"()=>({get then(){mark();return undefined;}})":change==="callback owner"?"()=>{mark();return 99;}":"()=>p";
  const source=`let handler;const fake={constructor:Promise,then(f){handler=f;}};
    const p=Promise.resolve();const then=p.then;p.then=function(...args){mark();return then.apply(this,args);};
    Promise.prototype.finally.call(fake,${cleanup});return await handler(7);`;
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:7});}
  const {restore}=await import("./restore.js");
  expect(()=>restore(snapshot,{source})).not.toThrow();
  const frame=Object.values(snapshot.heap).find((v:any)=>v.kind==="reflection-frame"&&v.operation==="Promise.finally") as any;
  const progress=snapshot.heap[frame.state.id].entries;
  if(change==="value")snapshot.heap[progress.handler.id].handler.value=999;
  if(change==="action")snapshot.heap[progress.handler.id].action="rejected";
  if(change==="resolve receiver")frame.call.thisValue=42;
  if(change==="callback owner"){
    const owner=Object.values(snapshot.heap).find((v:any)=>v.kind==="finally-handler"&&v.handler.kind==="callback") as any;
    owner.handler.callback=owner.handler.constructor;
  }
  expect(()=>restore(snapshot,{source})).toThrow();
});
