import {expect,it,vi} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

const cases=[
  {name:"replacement text",input:"'a'",replacement:"value",limit:16,expected:"100000000000000000000",calls:0,conversions:1},
  {name:"callback result",input:"'a'",replacement:"()=>{called();return value}",limit:16,expected:"100000000000000000000",calls:1,conversions:1},
  {name:"async callback result",input:"'a'",replacement:"async()=>{called();return 'b'}",limit:12,expected:"[object Promise]",calls:1,conversions:0},
  {name:"literal concatenation",input:"'za'+'c'.repeat(8)",replacement:"'b'.repeat(10)",limit:10,expected:"z"+"b".repeat(10)+"c".repeat(8),calls:0,conversions:0},
  {name:"prefix concatenation",input:"'za'+'c'.repeat(8)",replacement:"()=>{called();return 'b'.repeat(10)}",limit:10,expected:"z"+"b".repeat(10)+"c".repeat(8),calls:1,conversions:0},
  {name:"final suffix",input:"'a'.repeat(10)",replacement:"()=>{called();return 'b'.repeat(10)}",limit:10,expected:"b".repeat(10)+"a".repeat(9),calls:1,conversions:0}
];

it.each(cases.flatMap(test=>[false,true].flatMap(generic=>[false,true].map(extension=>({...test,generic,extension})))))
("retains $name (generic=$generic,extension=$extension)",async({input,replacement,limit,expected,calls,conversions,generic,extension})=>{
  const source=`prefix();const value={toString(){converted();return 1e20}},regex=${generic?"/(?<x>a)/":"/a/"};
    return regex[Symbol.replace](${input},${replacement});`;
  const prefix=vi.fn(),converted=vi.fn(),called=vi.fn();const bindings={prefix,converted,called};let snapshot:RunSnapshot|undefined;
  for(let failure=0;failure<2;failure++){
    const task=run(source,{snapshot,bindings,extensions:extension?[]:undefined,budget:new Budget({stringLength:limit})});
    await expect(task).rejects.toMatchObject({budget:"stringLength"});
    expect(prefix).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledTimes(conversions);expect(called).toHaveBeenCalledTimes(calls);
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot?.execution).toBeDefined();
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings,extensions:extension?[]:undefined}))
    .toMatchObject({ok:true,returnValue:expected});
  expect(prefix).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledTimes(conversions);expect(called).toHaveBeenCalledTimes(calls);
});

it.each([false,true])("resumes successive replacement outputs without repeating callbacks (generic=%s)",async generic=>{
  const source=`prefix();const regex=${generic?"/(?<x>a)/g":"/a/g"};return regex[Symbol.replace]('aaa',()=>{
    called();return {[Symbol.toPrimitive](){converted();return '123456'}}});`;
  const prefix=vi.fn(),called=vi.fn(),converted=vi.fn();const bindings={prefix,called,converted};let snapshot:RunSnapshot|undefined;
  for(const [limit,count] of [[8,2],[13,3]]){
    const task=run(source,{snapshot,bindings,budget:new Budget({stringLength:limit})});
    await expect(task).rejects.toMatchObject({budget:"stringLength"});
    expect(called).toHaveBeenCalledTimes(count);expect(converted).toHaveBeenCalledTimes(count);
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot?.execution).toBeDefined();
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings})).toMatchObject({ok:true,returnValue:"123456".repeat(3)});
  expect(prefix).toHaveBeenCalledOnce();expect(called).toHaveBeenCalledTimes(3);expect(converted).toHaveBeenCalledTimes(3);
});

it.each([false,true])("preserves a later replacement throw after output recovery (generic=%s)",async generic=>{
  const source=`const token={};let count=0;try{return ${generic?"/(?<x>a)/g":"/a/g"}[Symbol.replace]('aa',()=>{
    called();if(++count===2)throw token;return 1e20})}catch(error){return [error===token,count]}`;
  const called=vi.fn();const task=run(source,{bindings:{called},budget:new Budget({stringLength:16})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});expect(called).toHaveBeenCalledOnce();
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{called}})).toMatchObject({ok:true,returnValue:[true,2]});
  expect(called).toHaveBeenCalledTimes(3);
});
