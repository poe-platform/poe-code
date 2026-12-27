import {expect,it} from "vitest";
import {declareHostOperation,dump,run} from "./index.js";

it.each([
  {name:"injected thenable with return",value:"({get then(){n++;mark();return r=>r(7);}})",method:"return(x){return {done:true,value:x};}",expected:[7,true,1]},
  {name:"injected promise with return",value:"p",setup:"const p=Promise.resolve(7);Object.defineProperty(p,'constructor',{get(){n++;mark();return Promise;}});",method:"return(x){return {done:true,value:x};}",expected:[7,true,1]},
  {name:"injected thenable without return",value:"({get then(){n++;mark();return r=>r(7);}})",method:"",expected:[7,true,1]},
  {name:"injected promise without return",value:"p",setup:"const p=Promise.resolve(7);Object.defineProperty(p,'constructor',{get(){n++;mark();return Promise;}});",method:"",expected:[7,true,1]},
  {name:"missing return awaits value again",value:"p",setup:"const p={get then(){if(++n===2)mark();return undefined;}};",method:"",identity:true,expected:[true,true,2]}
])("retains delegated $name across checkpoints",async({value,method,setup="",identity=false,expected})=>{
  const source=`let n=0;${setup}const iterator={[Symbol.asyncIterator](){return this;},next(){return {done:false,value:1};},${method}};async function* f(){return yield* iterator;}const g=f();await g.next();const result=await g.return(${value});return [${identity?"result.value===p":"result.value"},result.done,n];`;
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing delegated return checkpoint");})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated delegated preparation");}}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it.each([
  {name:"injected rejection reaches throw method",source:"const reason={};const it={[Symbol.asyncIterator](){return this;},next(){return {done:false,value:1};},throw(e){return {done:true,value:e===reason};}};async function* f(){return yield* it;}const g=f();await g.next();return (await g.return({get then(){mark();throw reason;}})).value;",expected:true},
  {name:"missing return preparation rejection",source:"const reason={};let n=0;const value={get then(){if(++n===2){mark();throw reason;}return undefined;}};const it={[Symbol.asyncIterator](){return this;},next(){return {done:false,value:1};}};async function* f(){yield* it;}const g=f();await g.next();try{await g.return(value);}catch(e){return [e===reason,n];}",expected:[true,2]}
])("preserves $name",async({source,expected})=>{
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing return preparation checkpoint");})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated preparation");}}})).toMatchObject({ok:true,returnValue:expected});
});

it.each([
  {name:"the two return awaits",source:"let n=0;const value={get then(){mark(++n);return undefined;}};const it={[Symbol.asyncIterator](){return this;},next(){return {done:false,value:1};}};async function* f(){yield* it;}const g=f();await g.next();const result=await g.return(value);return [result.value===value,result.done,n];",expected:[true,true,2]},
  {name:"separate injected returns",source:"let n=0;const it={[Symbol.asyncIterator](){return this;},next(){return {done:false,value:1};},return(v){return {done:false,value:v};}};async function* f(){yield* it;}const g=f();await g.next();const a=await g.return({get then(){mark(++n);return r=>r(8);}});const b=await g.return({get then(){mark(++n);return r=>r(9);}});return [a.value,b.value,n];",expected:[8,9,2]}
])("retains successive checkpoints across $name",async({source,expected})=>{
  let snapshot;
  for(const point of [1,2]){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((value:number)=>{
      if(value<point)throw new Error("Repeated delegated return preparation");
      if(value===point)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing successive checkpoint");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  }
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated preparation");}}})).toMatchObject({ok:true,returnValue:expected});
});

it("transitions restored return preparation to a pending await",async()=>{
  const source="let n=0;const it={[Symbol.asyncIterator](){return this;},next(){return {done:false,value:1};},return(v){return {done:true,value:v};}};async function* f(){yield* it;}const g=f();await g.next();const result=await g.return({get then(){n++;mark();return r=>r(wait());}});return [result.value,result.done,n];";
  let snapshot;
  for(const point of [1,2]){
    const entered=Promise.withResolvers<void>();
    const gate=Promise.withResolvers<number>();
    const execution=run(source,{snapshot,bindings:{
      mark:declareHostOperation(()=>{if(point===2)throw new Error("Repeated getter");entered.resolve();},"re-issue"),
      wait:declareHostOperation(()=>{if(point===2){entered.resolve();return gate.promise;}return 7;},"re-issue")
    }});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing return checkpoint");})]);
    try{if(point===1)await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{gate.resolve(7);execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[7,true,1]});}
  }
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated preparation");},wait:declareHostOperation(()=>7,"re-issue")}}))
    .toMatchObject({ok:true,returnValue:[7,true,1]});
});

it.each([
  {name:"throw method",method:"throw(e){mark(2);return {done:true,value:e===reason};}"},
  {name:"throw getter",method:"get throw(){mark(2);return e=>({done:true,value:e===reason});}"},
  {name:"missing throw cleanup",method:"return(){mark(2);return {done:true};}"}
].flatMap(test=>[false,true].map(first=>({...test,first}))))("drops failed preparation before $name (earlier checkpoint=$first)",async({method,first})=>{
  const source=`const reason={};const p=Promise.resolve(7);Object.defineProperty(p,'constructor',{get(){${first?"mark(1);":""}throw reason;}});const it={[Symbol.asyncIterator](){return this;},next(){return {done:false,value:1};},${method}};async function* f(){return yield* it;}const g=f();await g.next();try{return (await g.return(p)).value;}catch(e){return e instanceof TypeError;}`;
  let snapshot;
  for(const point of first?[1,2]:[2]){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((value:number)=>{
      if(value<point)throw new Error("Repeated return preparation");
      if(value===point)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing cleanup checkpoint");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:true});}
  }
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated return effect");}}})).toMatchObject({ok:true,returnValue:true});
});
