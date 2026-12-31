import {expect,it} from "vitest";
import {declareHostOperation,dump,run} from "./index.js";

it.each([
  {name:"Map entry key",source:"let n=0;const pair={get 0(){n++;mark();return 'k';},1:7};const m=new Map([pair]);return [m.get('k'),n];",expected:[7,1]},
  {name:"Set iterator next",source:"let n=0;const values={[Symbol.iterator](){return this;},next(){n++;if(n===1){mark();return {value:7,done:false};}return {done:true};}};const s=new Set(values);return [s.has(7),n];",expected:[true,2]},
  {name:"Map adder",source:"let n=0;class M extends Map {set(k,v){n++;mark();return super.set(k,v);}}const m=new M([['k',7]]);return [m.get('k'),n];",expected:[7,1]},
  {name:"Set prototype",source:"let n=0;function C(){}C.prototype=Set.prototype;const c=new Proxy(C,{get(t,k,r){if(k==='prototype'){n++;mark();}return Reflect.get(t,k,r);}});const s=Reflect.construct(Set,[[7]],c);return [s.has(7),n];",expected:[true,1]}
])("retains $name construction across checkpoints",async({source,expected})=>{
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing constructor checkpoint");})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  for(let cycle=0;cycle<2;cycle++) expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated construction");}}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it.each(["Map", "Set"])("retains successive %s construction phases",async name=>{
  const source=`const events=[];function step(n){events.push(n);mark(n);}const base=${name}.prototype;const add=base.${name==="Map"?"set":"add"};
    const proto=Object.create(base,{${name==="Map"?"set":"add"}:{get(){step(2);return function(...args){step(10);return add.apply(this,args);};}}});
    function Target(){}Target.prototype=proto;
    const target=new Proxy(Target,{get(t,k,r){if(k==='prototype')step(1);return Reflect.get(t,k,r);}});
    const pair={get 0(){step(8);return 'k';},get 1(){step(9);return 7;}};
    const iterable={get [Symbol.iterator](){step(3);return function(){step(4);let n=0;return {get next(){step(5);return function(){if(n++>0)return {done:true};step(6);return {get done(){step(7);return false;},get value(){step(11);return ${name==="Map"?"pair":"7"};}};}}};}}};
    const result=Reflect.construct(${name},[iterable],target);return [${name==="Map"?"result.get('k')":"result.has(7)"},events];`;
  const points=name==="Map"?[1,2,3,4,5,6,7,11,8,9,10]:[1,2,3,4,5,6,7,11,10];
  const expected=[name==="Map"?7:true,points];
  let snapshot;
  for(let index=0;index<points.length;index++){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(points.indexOf(n)<index)throw new Error("Repeated construction phase");
      if(n===points[index])entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing construction phase");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  }
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated construction phase");}}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it.each(["Map", "Set"])("retains %s iterator closing after an adder throws",async name=>{
  const source=`let count=0;const reason={};class C extends ${name}{${name==="Map"?"set":"add"}(){throw reason;}}
    const values={[Symbol.iterator](){return this;},next(){return {value:${name==="Map"?"['k',7]":"7"},done:false};},get return(){count++;mark(1);return ()=>{count++;mark(2);throw 'ignored';};}};
    try{new C(values);}catch(e){return [e===reason,count];}`;
  let snapshot;
  for(const point of [1,2]) {
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<point)throw new Error("Repeated iterator close");if(n===point)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing iterator close");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[true,2]});}
  }
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated iterator close");}}}))
    .toMatchObject({ok:true,returnValue:[true,2]});
});

it.each(["phase", "collection", "entry", "iterator", "construct"])("rejects inconsistent collection construction state: %s",async change=>{
  const source="const m=new Map([{get 0(){mark();return 'k';},1:7}]);return m.get('k');";
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:7});}
  const frame=Object.values(snapshot.heap).find((v:any)=>v.kind==="reflection-frame"&&v.operation==="Map.create") as any;
  const state=snapshot.heap[frame.state.id].entries;
  if(change==="phase")state.phase="invalid";
  else if(change==="collection")state.collection=frame.state;
  else if(change==="construct")frame.call.construct=true;
  else delete state[change];
  const {restore}=await import("./restore.js");
  expect(()=>restore(snapshot,{source})).toThrow();
});

it.each(["Map", "Set"].flatMap(name=>["next", "close"].map(phase=>({name,phase}))))("retains a generator used by new $name during $phase",async({name,phase})=>{
  const source=`let n=0;const reason={};${phase==="close"?`${name}.prototype.${name==="Map"?"set":"add"}=()=>{throw reason;};`:""}
    function* values(){try{${phase==="next"?"mark();":""}yield ${name==="Map"?"['k',7]":"7"};}finally{${phase==="close"?"mark();":""}n++;}}
    try{const result=new ${name}(values());return [result.size===1,n];}catch(e){return [e===reason,n];}`;
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[true,1]});}
  for(let cycle=0;cycle<2;cycle++) expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated generator execution");}}}))
    .toMatchObject({ok:true,returnValue:[true,1]});
});

it.each(["Map", "Set"].flatMap(name=>["getter", "call"].map(phase=>({name,phase}))))("propagates a missing host capability from $name iterator close $phase",async({name,phase})=>{
  const source=`const {fn}=await import('fixture');const reason={};${name}.prototype.${name==="Map"?"set":"add"}=()=>{throw reason;};
    const values={[Symbol.iterator](){return this;},next(){return {value:${name==="Map"?"['k',7]":"7"},done:false};},
      get return(){${phase==="getter"?"mark();fn();":""}return ()=>{${phase==="call"?"mark();fn();":""}return {};};}};
    try{new ${name}(values);}catch(e){return e===reason;}`;
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")},modules:{fixture:{fn:()=>0}}});
  await entered.promise;
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:true});}
  const {HostCallResumabilityError}=await import("./index.js");
  await expect(run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated iterator cleanup");}}}))
    .rejects.toBeInstanceOf(HostCallResumabilityError);
});

it.each(["Map", "Set"])("closes %s iteration when an adder loses its host capability",async name=>{
  const source=`const {fn}=await import('fixture');${name}.prototype.${name==="Map"?"set":"add"}=function(){mark();fn();return this;};
    let n=0;const values={[Symbol.iterator](){return this;},next(){return {value:${name==="Map"?"['k',7]":"7"},done:n++>0};},return(){closed();return {};}};
    new ${name}(values);return 1;`;
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue"),closed:()=>{throw new Error("Unexpected live cleanup");}},modules:{fixture:{fn:()=>0}}});
  await entered.promise;
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:1});}
  let closes=0;
  const {HostCallResumabilityError}=await import("./index.js");
  await expect(run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated adder");},closed:()=>{closes++;}}}))
    .rejects.toBeInstanceOf(HostCallResumabilityError);
  expect(closes).toBe(1);
});

it.each([undefined, {fixture: {}}])("retains an unused missing module operation without invoking it (%s)", async modules => {
  const source='const {fn}=await import("fixture");mark();return fn===fn;';
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:()=>entered.resolve()},modules:{fixture:{fn:()=>0}}});
  await entered.promise;
  let snapshot;
  try {await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally {execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:true});}
  expect(await run(source,{snapshot,modules,bindings:{mark:()=>{throw new Error("Repeated completed call");}}}))
    .toMatchObject({ok:true,returnValue:true});
});
