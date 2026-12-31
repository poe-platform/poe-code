import {expect,it,vi} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

const cases=[
  {name:"match text",body:"const r={flags:'g',exec(){executed();return n++?null:{0:value}}};return RegExp.prototype[Symbol.match].call(r,'a')",limits:{stringLength:16},before:[1,1,0],after:[2,1,0],expected:["100000000000000000000"]},
  {name:"matched text",body:"const r={flags:'',exec(){executed();return {0:value,index:0,length:1}}};return RegExp.prototype[Symbol.replace].call(r,'a','x')",limits:{stringLength:16},before:[1,1,0],after:[1,1,0],expected:"x"},
  {name:"capture text",body:"const r={flags:'',exec(){executed();return {0:'a',index:0,length:2,1:value}}};return RegExp.prototype[Symbol.replace].call(r,'a','$1')",limits:{stringLength:16},before:[1,1,0],after:[1,1,0],expected:"100000000000000000000"},
  {name:"global empty-match text",body:"const r={flags:'g',exec(){executed();return n++?null:{0:value,index:0,length:1}}};return RegExp.prototype[Symbol.replace].call(r,'a','x')",limits:{stringLength:16},before:[1,1,0],after:[2,2,0],expected:"x"},
  {name:"named substitution",body:"const r={flags:'',exec(){executed();return {0:'a',index:0,length:1,groups:{get x(){read();return value}}}}};return RegExp.prototype[Symbol.replace].call(r,'a','$<x>')",limits:{stringLength:16},before:[1,1,1],after:[1,1,1],expected:"100000000000000000000"},
  {name:"collected replacements",body:"const r={flags:'g',exec(){executed();return ++n>3?null:{0:'a',index:n-1,length:1}},[Symbol.replace]:RegExp.prototype[Symbol.replace]};return r[Symbol.replace]('aaa','x')",limits:{arrayLength:2},before:[3,0,0],after:[4,0,0],expected:"xxx"},
  {name:"capture capacity",body:"const r={flags:'',exec(){executed();return {0:'a',index:{valueOf(){read();return 0}},length:4,1:'x',2:'y',3:'z'}},[Symbol.replace]:RegExp.prototype[Symbol.replace]};return r[Symbol.replace]('a','$1$2$3')",limits:{arrayLength:2},before:[1,0,1],after:[1,0,1],expected:"xyz"},
  {name:"collected matches",body:"const r={flags:'g',exec(){executed();return ++n>3?null:{0:'a'}},[Symbol.match]:RegExp.prototype[Symbol.match]};return r[Symbol.match]('aaa')",limits:{arrayLength:2},before:[3,0,0],after:[4,0,0],expected:["a","a","a"]}
];

it.each(cases.flatMap(test=>[false,true].map(extension=>({...test,extension}))))
("retains $name (extension=$extension)",async({body,limits,before,after,expected,extension})=>{
  const source=`prefix();let n=0;const value={toString(){converted();return 1e20}};${body}`;
  const prefix=vi.fn(),executed=vi.fn(),converted=vi.fn(),read=vi.fn();const bindings={prefix,executed,converted,read};
  const counts=()=>[executed.mock.calls.length,converted.mock.calls.length,read.mock.calls.length];
  let snapshot:RunSnapshot|undefined;
  for(let failure=0;failure<2;failure++){
    const task=run(source,{snapshot,bindings,extensions:extension?[]:undefined,budget:new Budget(limits)});
    await expect(task).rejects.toMatchObject({budget:Object.keys(limits)[0]});
    expect(prefix).toHaveBeenCalledOnce();expect(counts()).toEqual(before);
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot?.execution).toBeDefined();
  }
  for(let cycle=1;cycle<=2;cycle++){
    expect(await run(source,{snapshot,bindings,extensions:extension?[]:undefined})).toMatchObject({ok:true,returnValue:expected});
    expect(counts()).toEqual(after.map((count,index)=>before[index]+cycle*(count-before[index])));
  }
  expect(prefix).toHaveBeenCalledOnce();
});

it.each(["$<x>$<x>","$<x>$<x>z"])("retains successive named substitutions for %s",async replacement=>{
  const source=`const value={toString(){converted();return 1e20}};
    const r={flags:'',exec(){executed();return {0:'a',index:0,length:1,groups:{get x(){read();return value}}}}};
    return RegExp.prototype[Symbol.replace].call(r,'a','${replacement}');`;
  const executed=vi.fn(),converted=vi.fn(),read=vi.fn();const bindings={executed,converted,read};let snapshot:RunSnapshot|undefined;
  for(const [limit,count] of [[16,1],[30,2],[30,2]]){
    const task=run(source,{snapshot,bindings,budget:new Budget({stringLength:limit})});
    await expect(task).rejects.toMatchObject({budget:"stringLength"});
    expect(executed).toHaveBeenCalledOnce();expect(read).toHaveBeenCalledTimes(count);expect(converted).toHaveBeenCalledTimes(count);
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot?.execution).toBeDefined();
  }
  expect(await run(source,{snapshot,bindings})).toMatchObject({ok:true,returnValue:"100000000000000000000".repeat(2)+(replacement.endsWith("z")?"z":"")});
  expect(read).toHaveBeenCalledTimes(2);expect(converted).toHaveBeenCalledTimes(2);
});

it("keeps admitted match text when a later array limit is raised with a tighter string limit",async()=>{
  const source=`let n=0;const r={flags:'g',exec(){executed();return ++n>3?null:{0:1e20}},
    [Symbol.match]:RegExp.prototype[Symbol.match]};return r[Symbol.match]('a');`;
  const executed=vi.fn();const task=run(source,{bindings:{executed},budget:new Budget({arrayLength:2})});
  await expect(task).rejects.toMatchObject({budget:"arrayLength"});expect(executed).toHaveBeenCalledTimes(3);
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot,bindings:{executed},budget:new Budget({stringLength:16})}))
    .toMatchObject({ok:true,returnValue:Array(3).fill("100000000000000000000")});
  expect(executed).toHaveBeenCalledTimes(4);
});

it("preserves a later capture conversion throw after recovery",async()=>{
  const source=`const token={};const value={toString(){converted();return 1e20}};
    const r={flags:'',exec(){executed();return {0:'a',index:0,length:3,1:value,get 2(){read();throw token}}}};
    try{return RegExp.prototype[Symbol.replace].call(r,'a','$1$2')}catch(error){return error===token}`;
  const executed=vi.fn(),converted=vi.fn(),read=vi.fn();const bindings={executed,converted,read};
  const task=run(source,{bindings,budget:new Budget({stringLength:16})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});expect(read).not.toHaveBeenCalled();
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot,bindings})).toMatchObject({ok:true,returnValue:true});
  expect(executed).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledOnce();expect(read).toHaveBeenCalledOnce();
});
