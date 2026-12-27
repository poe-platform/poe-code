import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";

it.each([
  {name:"bound callback", source:"let n=0;function f(a,x){n++;mark();return this.v+a+x+n;}return await Promise.resolve(3).then(f.bind({v:1},2));", expected:7},
  {name:"Proxy callback", source:"let n=0;const f=new Proxy(x=>x+1,{apply(t,r,a){n++;mark();return Reflect.apply(t,r,a)+n;}});return await Promise.resolve(3).then(f);", expected:5},
  {name:"forwarding Proxy callback", source:"let n=0;const f=new Proxy(x=>{n++;mark();return x+n;},{});return await Promise.resolve(3).then(f);", expected:4},
  {name:"bound async prefix", source:"let n=0;async function f(x){n++;mark();await 0;return this.v+x+n;}return await Promise.resolve(3).then(f.bind({v:2}));", expected:6},
  {name:"Proxy finally callback", source:"let n=0;const f=new Proxy(()=>{n++;mark();},{});await Promise.resolve(3).finally(f);return n;", expected:1},
  {name:"native iterator consumer", source:"let i=0;const source={next(){if(i++===0){mark();return {value:7,done:false};}return {done:true};}};return await Promise.resolve().then(Iterator.prototype.toArray.bind(source));", expected:[7]},
  {name:"native string conversion", source:"const value={toString(){mark();return 'abc';}};return await Promise.resolve().then(Array.prototype.join.bind([value]));", expected:"abc"},
  {name:"intrinsic resolver callback", source:"let n=0;const value={};const ready=Promise.resolve(value);Object.defineProperty(value,'then',{get(){n++;mark();return undefined;}});const c=Promise.withResolvers();ready.then(c.resolve);return [await c.promise===value,n];", expected:[true,1]},
  {name:"native Object.keys callback", source:"const p=new Proxy({a:1},{ownKeys(t){mark();return Reflect.ownKeys(t);}});return await Promise.resolve(p).then(Object.keys);", expected:["a"]},
  {name:"native Reflect.ownKeys callback", source:"const p=new Proxy({a:1},{ownKeys(t){mark();return Reflect.ownKeys(t);}});return await Promise.resolve(p).then(Reflect.ownKeys);", expected:["a"]},
])("resumes a $name reaction", async ({source,expected}) => {
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,original.then(()=>{throw new Error("Missing reaction checkpoint");})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
  for(let cycle=0;cycle<2;cycle++)
    expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated callback work");}}}))
      .toMatchObject({ok:true,returnValue:expected});
});

it.each(["callee", "operation"])("rejects an inconsistent native reaction %s", async change => {
  const source="const p=new Proxy({a:1},{ownKeys(t){mark();return Reflect.ownKeys(t);}});return await Promise.resolve(p).then(Object.keys);";
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:["a"]});}
  const reaction=Object.values(snapshot.heap).find((v:any)=>v.kind==="promise-reaction"&&v.call!==undefined) as any;
  if(change==="operation")snapshot.heap[reaction.call.frame.id].operation="Object.values";
  else{
    const [id]=Object.entries(snapshot.heap).find(([,v]:[string,any])=>v.kind==="intrinsic"&&v.id==='["Object","values"]')!;
    reaction.call.callee={kind:"ref",id:Number(id)};
  }
  const {restore}=await import("./restore.js");
  expect(()=>restore(snapshot,{source})).toThrow();
});
