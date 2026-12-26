import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";

it.each([false, true])("retains a guest generator binding and its heap across recovery (async=%s)", async async => {
  const owner = await run(`let count=0;
    ${async ? "async " : ""}function* factory(){factory.calls++;yield ++count;yield ++count}
    factory.calls=0;return factory;`);
  expect(owner.ok).toBe(true);
  const source = `const iterator=factory();const first=(${async ? "await " : ""}iterator.next()).value;
    await wait();const second=(${async ? "await " : ""}iterator.next()).value;
    const next=factory();return [first,second,(${async ? "await " : ""}next.next()).value,factory.calls,
      factory===alias,Object.getPrototypeOf(iterator)===factory.prototype,
      Object.getPrototypeOf(next)===factory.prototype,await input];`;
  let finish!: () => void;
  const pending = new Promise<void>(resolve => {finish=resolve;});
  const bindings = {factory:owner.returnValue,alias:owner.returnValue,input:Promise.resolve(7)};
  const execution = run(source, {bindings:{...bindings,wait:declareHostOperation(() => pending,"re-issue")}});
  let snapshot;
  try {snapshot=JSON.parse(await dump(execution));} finally {finish();}
  await expect(execution).resolves.toMatchObject({ok:true,returnValue:[1,2,3,2,true,true,true,7]});
  for (let cycle=0;cycle<2;cycle++) {
    const pending = new Promise<void>(resolve => {finish=resolve;});
    const resumed = run(source,{snapshot,bindings:{...bindings,wait:declareHostOperation(() => pending,"re-issue")}});
    try {snapshot=JSON.parse(await dump(resumed));} finally {finish();}
    await expect(resumed).resolves.toMatchObject({ok:true,returnValue:[1,2,3,2,true,true,true,7]});
  }
});

it("retains a guest class binding when constructing after restore",async()=>{
  const owner=await run("return class Box{constructor(value){this.value=value}get(){return this.value}}");
  expect(owner.ok).toBe(true);
  const source="const a=new Box(1);await wait();const b=new Box(2);return [a.get(),b.get(),a instanceof Box,b instanceof Box]";
  let finish!:()=>void;
  const pending=new Promise<void>(resolve=>{finish=resolve;});
  const original=run(source,{bindings:{Box:owner.returnValue,wait:declareHostOperation(()=>pending,"re-issue")}});
  let snapshot;
  try{snapshot=JSON.parse(await dump(original));}finally{finish();}
  expect(await original).toMatchObject({ok:true,returnValue:[1,2,true,true]});
  expect(await run(source,{snapshot,bindings:{Box:owner.returnValue,wait:declareHostOperation(()=>Promise.resolve(),"re-issue")}}))
    .toMatchObject({ok:true,returnValue:[1,2,true,true]});
});
