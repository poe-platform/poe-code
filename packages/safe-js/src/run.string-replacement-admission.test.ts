import {expect,it,vi} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

const cases=[
  {name:"receiver",body:"String.prototype.METHOD.call(value,'a','x')",limit:16,expected:"100000000000000000000",calls:0,conversions:1},
  {name:"search",body:"'a'.METHOD(value,'x')",limit:16,expected:"a",calls:0,conversions:1},
  {name:"replacement",body:"'a'.METHOD('a',value)",limit:16,expected:"100000000000000000000",calls:0,conversions:1},
  {name:"callback result",body:"'a'.METHOD('a',()=>{called();return value})",limit:16,expected:"100000000000000000000",calls:1,conversions:1},
  {name:"async callback result",body:"'a'.METHOD('a',async()=>{called();return 'b'})",limit:12,expected:"[object Promise]",calls:1,conversions:0},
  {name:"prefix",body:"('za'+'c'.repeat(8)).METHOD('a',()=>{called();return 'b'.repeat(10)})",limit:10,expected:"z"+"b".repeat(10)+"c".repeat(8),calls:1,conversions:0},
  {name:"suffix",body:"'a'.repeat(10).METHOD('a',()=>{called();return 'b'.repeat(10)})",limit:10,expected:"b".repeat(10)+"a".repeat(9),calls:1,conversions:0,only:"replace"}
];

it.each(cases.flatMap(test=>["replace","replaceAll"].filter(method=>test.only===undefined||test.only===method)
  .flatMap(method=>[false,true].map(extension=>({...test,method,extension})))))
("retains $name ($method,extension=$extension)",async({body,method,extension,limit,expected,calls,conversions})=>{
  const source=`prefix();const value={toString(){converted();return 1e20}};return ${body.replace("METHOD",method)};`;
  const prefix=vi.fn(),called=vi.fn(),converted=vi.fn();const bindings={prefix,called,converted};let snapshot:RunSnapshot|undefined;
  for(let failure=0;failure<2;failure++){
    const task=run(source,{snapshot,bindings,extensions:extension?[]:undefined,budget:new Budget({stringLength:limit})});
    await expect(task).rejects.toMatchObject({budget:"stringLength"});
    expect(prefix).toHaveBeenCalledOnce();expect(called).toHaveBeenCalledTimes(calls);expect(converted).toHaveBeenCalledTimes(conversions);
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot?.execution).toBeDefined();
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings,extensions:extension?[]:undefined})).toMatchObject({ok:true,returnValue:expected});
  expect(prefix).toHaveBeenCalledOnce();expect(called).toHaveBeenCalledTimes(calls);expect(converted).toHaveBeenCalledTimes(conversions);
});

it.each([false,true])("retains replaceAll flags before validating global matching (extension=%s)",async extension=>{
  const source=`const value={toString(){converted();return 1e20}};
    try{return 'a'.replaceAll({[Symbol.match]:true,get flags(){read();return value},[Symbol.replace](){called();return 'x'}},'x')}
    catch(error){return error instanceof TypeError}`;
  const converted=vi.fn(),read=vi.fn(),called=vi.fn();const bindings={converted,read,called};let snapshot:RunSnapshot|undefined;
  for(let failure=0;failure<2;failure++){
    const task=run(source,{snapshot,bindings,extensions:extension?[]:undefined,budget:new Budget({stringLength:16})});
    await expect(task).rejects.toMatchObject({budget:"stringLength"});
    expect(read).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledOnce();expect(called).not.toHaveBeenCalled();
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot?.execution).toBeDefined();
  }
  expect(await run(source,{snapshot,bindings,extensions:extension?[]:undefined})).toMatchObject({ok:true,returnValue:true});
  expect(read).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledOnce();expect(called).not.toHaveBeenCalled();
});

it.each(["a",""])("resumes successive replaceAll outputs with search %s",async search=>{
  const source=`prefix();return '${search===""?"aa":"aaa"}'.replaceAll('${search}',()=>{
    called();return {[Symbol.toPrimitive](hint){converted();if(hint!=='string')throw 1;return '123456'}}});`;
  const prefix=vi.fn(),called=vi.fn(),converted=vi.fn();const bindings={prefix,called,converted};let snapshot:RunSnapshot|undefined;
  for(const [limit,count] of [[8,2],[15,3]]){
    const task=run(source,{snapshot,bindings,budget:new Budget({stringLength:limit})});
    await expect(task).rejects.toMatchObject({budget:"stringLength"});
    expect(called).toHaveBeenCalledTimes(count);expect(converted).toHaveBeenCalledTimes(count);
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot?.execution).toBeDefined();
  }
  expect(await run(source,{snapshot,bindings})).toMatchObject({ok:true,returnValue:search===""?"123456a123456a123456":"123456".repeat(3)});
  expect(prefix).toHaveBeenCalledOnce();expect(called).toHaveBeenCalledTimes(3);expect(converted).toHaveBeenCalledTimes(3);
});

it("preserves a later callback throw after output recovery",async()=>{
  const source=`const token={};let count=0;try{return 'aa'.replaceAll('a',()=>{
    called();if(++count===2)throw token;return 1e20})}catch(error){return error===token}`;
  const called=vi.fn();const task=run(source,{bindings:{called},budget:new Budget({stringLength:16})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});expect(called).toHaveBeenCalledOnce();
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot,bindings:{called}})).toMatchObject({ok:true,returnValue:true});expect(called).toHaveBeenCalledTimes(2);
});
