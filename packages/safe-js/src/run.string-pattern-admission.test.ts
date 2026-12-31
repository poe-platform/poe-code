import {expect,it,vi} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

const cases=[
  {name:"match receiver",body:"return String.prototype.match.call(value,'a')",expected:null,reads:0},
  {name:"search receiver",body:"return String.prototype.search.call(value,'a')",expected:-1,reads:0},
  {name:"matchAll receiver",body:"return Array.from(String.prototype.matchAll.call(value,'a'))",expected:[],reads:0},
  {name:"split receiver",body:"return String.prototype.split.call(value,'a')",expected:["100000000000000000000"],reads:0},
  {name:"match pattern",body:"return 'a'.match(value)",expected:null,reads:0},
  {name:"search pattern",body:"return 'a'.search(value)",expected:-1,reads:0},
  {name:"matchAll pattern",body:"return Array.from('a'.matchAll(value))",expected:[],reads:0},
  {name:"split pattern",body:"return 'a'.split(value,{valueOf(){read();return 2}})",expected:["a"],reads:1},
  {name:"matchAll flags",body:"try{return 'a'.matchAll({[Symbol.match]:true,get flags(){read();return value},[Symbol.matchAll](){called();return 'x'}})}catch(error){return error instanceof TypeError}",expected:true,reads:1}
];

it.each(cases.flatMap(test=>[false,true].map(extension=>({...test,extension}))))
("retains $name (extension=$extension)",async({body,expected,reads,extension})=>{
  const source=`prefix();const value={toString(){converted();return 1e20}};${body}`;
  const prefix=vi.fn(),converted=vi.fn(),read=vi.fn(),called=vi.fn();const bindings={prefix,converted,read,called};let snapshot:RunSnapshot|undefined;
  for(let failure=0;failure<2;failure++){
    const task=run(source,{snapshot,bindings,extensions:extension?[]:undefined,budget:new Budget({stringLength:16})});
    await expect(task).rejects.toMatchObject({budget:"stringLength"});
    expect(prefix).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledOnce();expect(read).toHaveBeenCalledTimes(reads);
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot?.execution).toBeDefined();
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings,extensions:extension?[]:undefined})).toMatchObject({ok:true,returnValue:expected});
  expect(prefix).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledOnce();expect(read).toHaveBeenCalledTimes(reads);expect(called).not.toHaveBeenCalled();
});

it("keeps the hook lookup before receiver admission and a later pattern throw",async()=>{
  const source=`const token={};const value={[Symbol.toPrimitive](hint){converted();if(hint!=='string')throw 1;return 1e20}};
    const pattern={get [Symbol.search](){read();return null},toString(){called();throw token}};
    try{return String.prototype.search.call(value,pattern)}catch(error){return error===token}`;
  const converted=vi.fn(),read=vi.fn(),called=vi.fn();const bindings={converted,read,called};
  const task=run(source,{bindings,budget:new Budget({stringLength:16})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});expect(called).not.toHaveBeenCalled();
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot,bindings})).toMatchObject({ok:true,returnValue:true});
  expect(read).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledOnce();expect(called).toHaveBeenCalledOnce();
});

it("validates saved pattern source admission",async()=>{
  const {restore}=await import("./restore.js");
  const source="return 'a'.search(1e20);",task=run(source,{budget:new Budget({stringLength:16})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:-1});
  for(const field of ["source","conversion","parser"]){
    const wire=structuredClone(snapshot);
    const frame=Object.values(wire.heap).find((node:any)=>node.kind==="reflection-frame"&&node.operation==="String.search") as any;
    const created=wire.heap[frame.state.id].entries.created;
    wire.heap[created.id].entries[field]=field==="source"?0:frame.property;
    expect(()=>restore(wire,{source})).toThrow();
  }
});
