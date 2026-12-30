import {expect,it,vi} from "vitest";
import {serializeSafeJSSnapshot} from "./dump.js";
import type {RunSnapshot} from "./run.js";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it.each([
  {name:"nested initializer call", source:"const events=[];function child(){mark();events.push('child');return 7}function work(a=(events.push('a'),3),b=child()){return [a,b,events]}return work()", expected:[3,7,["a","child"]]},
  {name:"ordinary function body entry", source:"let calls=0;function work(x=(calls++,7)){mark();return x}return [work(),calls]", expected:[7,1]},
  {name:"arrow body entry", source:"let calls=0;const work=(x=(calls++,7))=>(mark(),x);return [work(),calls]", expected:[7,1]},
  {name:"earlier parameter body entry", source:"const events=[];function work(a=(events.push('a'),3),b=a+4){mark();return [a,b,events]}return work()", expected:[3,7,["a"]]},
  {name:"destructured default body entry", source:"let calls=0;function work({x=(calls++,7)}={}){mark();return x}return [work(),calls]", expected:[7,1]},
  {name:"ordinary constructor body entry", source:"let calls=0;function Work(x=(calls++,7)){mark();this.x=x}return [new Work().x,calls]", expected:[7,1]},
  {name:"explicit class constructor body entry", source:"let calls=0;class Work{constructor(x=(calls++,7)){mark();this.x=x}}return [new Work().x,calls]", expected:[7,1]},
  {name:"nested destructuring default", source:"const events=[];function child(){mark();events.push('child');return 7}function work({a=(events.push('a'),3),b=child()}={}){return [a,b,events]}return work()", expected:[3,7,["a","child"]]},
  {name:"nested array default", source:"const events=[];function child(){mark();events.push('child');return 7}function work([a=(events.push('a'),3),b=child(),...rest]=[undefined,undefined,9]){return [a,b,rest,events]}return work()", expected:[3,7,[9],["a","child"]]},
  {name:"nested arrow initializer", source:"const events=[];function child(){mark();events.push('child');return 7}const work=(a=(events.push('a'),3),b=child())=>[a,b,events];return work()", expected:[3,7,["a","child"]]},
  {name:"nested constructor initializer", source:"function child(){mark();return 7}function Work(x=child()){this.x=x}return new Work().x", expected:7},
  {name:"nested derived constructor initializer", source:"function child(){mark();return 7}class Base{constructor(x){this.x=x}}class Work extends Base{constructor(x=child()){super(x)}}return new Work().x", expected:7},
  {name:"parameter closure", source:"function child(){mark();return 7}function work(a=3,get=()=>a,b=child()){var a=9;return [get(),a,b,arguments.length]}return work()", expected:[3,9,7,0]},
  {name:"super in default parameter", source:"class Base{constructor(){mark();this.n=7}}class Work extends Base{constructor(value=super()){this.same=value===this}}const value=new Work();return [value.n,value.same]", expected:[7,true]},
  {name:"computed destructuring key", source:"const events=[];function key(){mark();events.push('key');return 'x'}function work({[key()]:value,...rest}={x:7,y:9}){return [value,rest,events]}return work()", expected:[7,{y:9},["key"]]},
  {name:"rest object mutation", source:"Object.defineProperty(Array.prototype,'p',{get(){this[1]=42;return 1},configurable:true});function child(){mark();return 7}function work(...{p,0:a=child(),1:b}){return [p,a,b]}return work(undefined,9)", expected:[1,7,42]},
  {name:"rest object identity", source:"let first,second;Object.defineProperty(Array.prototype,'p1',{get(){first=this;return 1},configurable:true});Object.defineProperty(Array.prototype,'p2',{get(){second=this;return 2},configurable:true});function child(){mark();return 7}function work(...{p1,0:a=child(),p2}){return [p1,a,p2,first===second]}return work(undefined,9)", expected:[1,7,2,true]},
  {name:"tagged default", source:"function child(){mark();return 7}function work(strings,a=child(),b){return [strings.raw[0],a,b]}return work`first${undefined}last${9}`", expected:["first",7,9]},
  {name:"parameter abrupt completion", source:"function child(){mark();throw new TypeError('parameter')}function work(a=child()){throw new Error('body entered')}try{work()}catch(e){return [e.name,e.message]}", expected:["TypeError","parameter"]},
])("preserves parameter progress in $name", async ({name,source,expected}) => {
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const original=run(source,{bindings:{mark:declareHostOperation(()=>reached(),"re-issue")}});
  await Promise.race([ready,original.then(()=>{throw new Error("Completed before parameter checkpoint");})]);
  await original.pause();
  let snapshot;
  try {snapshot=JSON.parse(await dump(original));}
  finally {original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
  expect(Object.values(snapshot.heap).some((node:any)=>node.syncFrame?.parameters)).toBe(!name.endsWith("body entry"));
  for(let cycle=0;cycle<2;cycle++)
    expect(await run(source,{snapshot,budget:new Budget({maxSteps:300}),bindings:{
      mark:declareHostOperation(()=>{throw new Error("Completed initializer repeated");},"re-issue")
    }})).toMatchObject({ok:true,returnValue:expected});
});


it("checkpoints successive parameter calls without repeating their defaults", async () => {
  const source="const log=[];function step(n){mark(n);log.push(n);return n}function work(a=step(1),b=step(2)){return [a,b,log]}return work()";
  let entered!:()=>void;
  let ready=new Promise<void>(resolve=>{entered=resolve;});
  const first=run(source,{bindings:{mark:declareHostOperation((n:number)=>{if(n===1)entered();},"re-issue")}});
  await ready;
  await first.pause();
  let snapshot;
  try {snapshot=JSON.parse(await dump(first));}
  finally {first.resume();}
  expect(await first).toMatchObject({ok:true,returnValue:[1,2,[1,2]]});
  ready=new Promise<void>(resolve=>{entered=resolve;});
  const second=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{expect(n).toBe(2);entered();},"re-issue")}});
  await Promise.race([ready,second.then(()=>{throw new Error("Second parameter did not execute");})]);
  await second.pause();
  try {snapshot=JSON.parse(await dump(second));}
  finally {second.resume();}
  expect(await second).toMatchObject({ok:true,returnValue:[1,2,[1,2]]});
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Parameter repeated");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:[1,2,[1,2]]});
});

it("restores every scheduled parameter and concise arrow checkpoint", async () => {
  const source="const log=[];function step(n){log.push(n);return n}const work=(a=step(1),{b=step(2)}={},...rest)=>[a,b,rest,log];return work(undefined,{},3,4)";
  let time=0;
  const now=vi.spyOn(Date,"now").mockImplementation(()=>++time);
  const snapshots:RunSnapshot[]=[];
  try {
    expect(await run(source,{snapshotIntervalMs:1,snapshotBackend:{
      async read(){return undefined;},
      async write(snapshot){snapshots.push(JSON.parse(serializeSafeJSSnapshot(snapshot)));},
      async remove(){}
    }})).toMatchObject({ok:true,returnValue:[1,2,[3,4],[1,2]]});
  } finally {now.mockRestore();}
  expect(snapshots.some(snapshot=>Object.values(snapshot.heap??{}).some((node:any)=>node.syncFrame?.parameters))).toBe(true);
  for(const snapshot of snapshots){
    const bytes=JSON.stringify(snapshot);
    expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:[1,2,[3,4],[1,2]]});
    expect(JSON.stringify(snapshot)).toBe(bytes);
  }
});


it("rejects inconsistent saved parameter argument lists", async () => {
  const source="function child(){mark();return 7}function work(a,b=child(),c){return [a,b,c]}return work(10,undefined,30)";
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve;});
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered(),"re-issue")}});
  await ready;
  await original.pause();
  let snapshot;
  try{snapshot=JSON.parse(await dump(original));}finally{original.resume();}
  expect(await original).toMatchObject({ok:true,returnValue:[10,7,30]});
  for(const args of [[10,{kind:"undefined"},999],[{kind:"undefined"},...Array(500).fill(1)]]){
    const changed=JSON.parse(JSON.stringify(snapshot));
    const frame=Object.values(changed.heap).find((node:any)=>node.syncFrame?.parameters) as any;
    if(args.length === 3){
      const id=Math.max(...Object.keys(changed.heap).map(Number))+1;
      changed.heap[id]={...changed.heap[frame.syncFrame.parameters.args.id],items:args};
      frame.syncFrame.parameters.args={kind:"ref",id};
    }else frame.syncFrame.parameters.args=args;
    await expect(run(source,{snapshot:changed,budget:new Budget({arrayLength:10}),bindings:{
      mark:declareHostOperation(()=>{throw new Error("Call repeated");},"re-issue")
    }})).rejects.toThrow();
  }
});
