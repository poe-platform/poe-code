import {expect,it,vi} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

const cases=[
  {input:"a,b,c",separator:",",expected:["a","b","c"]},
  {input:"🧪a",separator:"",expected:["\ud83e","\uddea","a"]},
  {input:"baabaab",separator:"aa",expected:["b","b","b"]},
  {input:"a,b,c,d",separator:",",limit:3,expected:["a","b","c"]}
];

it.each(cases.flatMap(test=>[false,true].map(extension=>({...test,extension}))))
("retains split output for $input with $separator (extension=$extension)",async({input,separator,limit,expected,extension})=>{
  const source=`prefix();return '${input}'.split({toString(){converted();return '${separator}'}}${limit===undefined?"":`,{valueOf(){limited();return ${limit}}}`});`;
  const prefix=vi.fn(),converted=vi.fn(),limited=vi.fn();const bindings={prefix,converted,limited};let snapshot:RunSnapshot|undefined;
  for(let failure=0;failure<2;failure++){
    const task=run(source,{snapshot,bindings,extensions:extension?[]:undefined,budget:new Budget({arrayLength:2})});
    await expect(task).rejects.toMatchObject({budget:"arrayLength"});
    expect(prefix).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledOnce();expect(limited).toHaveBeenCalledTimes(limit===undefined?0:1);
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot?.execution).toBeDefined();
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings,extensions:extension?[]:undefined})).toMatchObject({ok:true,returnValue:expected});
  expect(prefix).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledOnce();expect(limited).toHaveBeenCalledTimes(limit===undefined?0:1);
});

it("continues counting through successive container limits",async()=>{
  const source="prefix();return 'a,b,c,d,e'.split({toString(){converted();return ','}});";
  const prefix=vi.fn(),converted=vi.fn();const bindings={prefix,converted};let snapshot:RunSnapshot|undefined;
  for(const limit of [2,3,4]){
    const task=run(source,{snapshot,bindings,budget:new Budget({arrayLength:limit})});
    await expect(task).rejects.toMatchObject({budget:"arrayLength",current:limit+1});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot?.execution).toBeDefined();
    expect(prefix).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledOnce();
  }
  expect(await run(source,{snapshot,bindings})).toMatchObject({ok:true,returnValue:["a","b","c","d","e"]});
  expect(prefix).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledOnce();
});

it.each([false,true])("keeps admitted output strings when a later string is too long (extension=%s)",async extension=>{
  const source="p();return 'ab,aaaa'.split({toString(){c();return ','}});";
  const prefix=vi.fn(),converted=vi.fn();const bindings={p:prefix,c:converted};let snapshot:RunSnapshot|undefined;
  for(const limits of [{arrayLength:1},{stringLength:3},{stringLength:1}]){
    const task=run(source,{snapshot,bindings,extensions:extension?[]:undefined,budget:new Budget(limits)});
    await expect(task).rejects.toMatchObject(limits.stringLength===undefined?{budget:"arrayLength",current:2}:{budget:"stringLength",current:4});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot?.execution).toBeDefined();
    expect(prefix).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledOnce();
  }
  expect(await run(source,{snapshot,bindings,extensions:extension?[]:undefined})).toMatchObject({ok:true,returnValue:["ab","aaaa"]});
  expect(prefix).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledOnce();
});

it.each([false,true])("retains the native split result across output admission (extension=%s)",async extension=>{
  const descriptor=Object.getOwnPropertyDescriptor(String.prototype,"split")!;
  let calls=0;
  Object.defineProperty(String.prototype,"split",{configurable:true,get(){
    if(this==="ab,aaaa")calls++;
    return descriptor.value;
  }});
  try{
    const source="return 'ab,aaaa'.split(',');";let snapshot:RunSnapshot|undefined;
    for(const limits of [{arrayLength:1},{stringLength:3},{stringLength:1}]){
      const task=run(source,{snapshot,extensions:extension?[]:undefined,budget:new Budget(limits)});
      await expect(task).rejects.toMatchObject({budget:limits.stringLength===undefined?"arrayLength":"stringLength"});
      snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot?.execution).toBeDefined();
      expect(calls).toBe(limits.stringLength===undefined?0:1);
    }
    expect(await run(source,{snapshot,extensions:extension?[]:undefined})).toMatchObject({ok:true,returnValue:["ab","aaaa"]});expect(calls).toBe(1);
  }finally{Object.defineProperty(String.prototype,"split",descriptor);}
});
