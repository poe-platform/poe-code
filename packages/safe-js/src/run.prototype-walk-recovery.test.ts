import {expect,it,vi} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([false,true].flatMap(extension=>[false,true].map(found=>({extension,found}))))(
  "retains isPrototypeOf traversal (extension=$extension,found=$found)",async({extension,found})=>{
    const source=`prefix();const target={};const parent=new Proxy({}, {getPrototypeOf(){parentRead();return ${found?"target":"null"};}});
      const child=new Proxy({}, {getPrototypeOf(){childRead();return parent;}});return target.isPrototypeOf(child);`;
    const prefix=vi.fn(),parentRead=vi.fn(),childRead=vi.fn();const bindings={prefix,parentRead,childRead};
    let snapshot:RunSnapshot|undefined,result;
    for(let cycle=0;cycle<50;cycle++){
      const task=run(source,{snapshot,bindings,extensions:extension?[]:undefined,budget:new Budget({maxSteps:3})});
      try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
      snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot?.execution).toBeDefined();
    }
    expect(result).toMatchObject({ok:true,returnValue:found});
    expect(prefix).toHaveBeenCalledOnce();expect(parentRead).toHaveBeenCalledOnce();expect(childRead).toHaveBeenCalledOnce();
  });

it("preserves a later prototype trap exception across slices",async()=>{
  const source=`const reason={};const parent=new Proxy({}, {getPrototypeOf(){parentRead();throw reason;}});
    const child=new Proxy({}, {getPrototypeOf(){childRead();return parent;}});
    try{return ({}).isPrototypeOf(child);}catch(e){return e===reason;}`;
  const parentRead=vi.fn(),childRead=vi.fn();let snapshot:RunSnapshot|undefined,result;
  for(let cycle=0;cycle<50;cycle++){
    const task=run(source,{snapshot,bindings:{parentRead,childRead},budget:new Budget({maxSteps:3})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:true});
  expect(parentRead).toHaveBeenCalledOnce();expect(childRead).toHaveBeenCalledOnce();
});

it("retains primitive receiver semantics while traversing a proxy",async()=>{
  const source=`const child=new Proxy({}, {getPrototypeOf(){read();return Number.prototype;}});
    return Object.prototype.isPrototypeOf.call(7,child);`;
  const read=vi.fn();let snapshot:RunSnapshot|undefined,result;
  for(let cycle=0;cycle<40;cycle++){
    const task=run(source,{snapshot,bindings:{read},budget:new Budget({maxSteps:3})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:false});expect(read).toHaveBeenCalledOnce();
});

it("validates the saved prototype walk",async()=>{
  const {restore}=await import("./restore.js");
  const source="const target={};const child=new Proxy({}, {getPrototypeOf(){return target;}});return target.isPrototypeOf(child);";
  let snapshot:RunSnapshot|undefined;
  for(let cycle=0;cycle<40;cycle++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({budget:"steps"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot?.execution).toBeDefined();
    const frame=Object.values(snapshot!.heap).find((node:any)=>node.kind==="reflection-frame"&&node.operation==="Object.isPrototypeOf") as any;
    if(frame===undefined)continue;
    expect(()=>restore(snapshot!,{source})).not.toThrow();
    for(let repeat=0;repeat<2;repeat++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:true});
    for(const mutation of ["phase","receiver","current","depth","property","key"]){
      const wire=structuredClone(snapshot) as any;
      const changed=Object.values(wire.heap).find((node:any)=>node.kind==="reflection-frame"&&node.operation==="Object.isPrototypeOf") as any;
      const progress=wire.heap[changed.state.id].entries;
      if(mutation==="phase")progress.phase="missing";
      else if(mutation==="receiver")progress.receiver=null;
      else if(mutation==="current")progress.current=1;
      else if(mutation==="depth")progress.depth=-1;
      else if(mutation==="property"){
        if(progress.phase==="prototype")delete progress.property;
        else progress.property=changed.property;
      }else changed.key="x";
      expect(()=>restore(wire,{source}),mutation).toThrow();
    }
    return;
  }
  throw new Error("No prototype walk checkpoint.");
});
