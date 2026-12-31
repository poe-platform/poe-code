import {expect,it,vi} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

const methods=[
  ["exec","/0/.exec(input)[0]","0"],
  ["test","/0/.test(input)",true],
  ["search","/0/[Symbol.search](input)",1],
  ["match","/0/[Symbol.match](input)[0]","0"],
  ["matchAll","/0/[Symbol.matchAll](input).next().value[0]","0"],
  ["replace","/0/[Symbol.replace](input,'x')","1x"+"0".repeat(19)]
] as const;

it.each(methods.flatMap(([name,expression,expected])=>[false,true].flatMap(extension=>["toString","[Symbol.toPrimitive]"].map(hook=>({name,expression,expected,extension,hook})))))(
  "retains RegExp $name input conversion using $hook (extension=$extension)",async({expression,expected,extension,hook})=>{
    const source=`prefix();const input={${hook}(){converted();return 1e20}};return ${expression};`;
    const prefix=vi.fn(),converted=vi.fn();const bindings={prefix,converted};let snapshot:RunSnapshot|undefined;
    for(let failure=0;failure<2;failure++){
      const task=run(source,{snapshot,bindings,extensions:extension?[]:undefined,budget:new Budget({stringLength:16})});
      await expect(task).rejects.toMatchObject({budget:"stringLength"});
      snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot?.execution).toBeDefined();
      expect(prefix).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledOnce();
    }
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings,extensions:extension?[]:undefined}))
      .toMatchObject({ok:true,returnValue:expected});
    expect(prefix).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledOnce();
  });

it("admits the converted test input before reading a custom exec hook",async()=>{
  const source=`const input={toString(){converted();return 1e20}};
    const receiver={get exec(){examined();return function(text){return text==='100000000000000000000'?{}:null}}};
    return RegExp.prototype.test.call(receiver,input);`;
  const converted=vi.fn(),examined=vi.fn();const bindings={converted,examined};
  const task=run(source,{bindings,budget:new Budget({stringLength:16})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(converted).toHaveBeenCalledOnce();expect(examined).not.toHaveBeenCalled();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings})).toMatchObject({ok:true,returnValue:true});
  expect(converted).toHaveBeenCalledOnce();expect(examined).toHaveBeenCalledTimes(2);
});

it("validates saved RegExp input admission before resuming",async()=>{
  const {restore}=await import("./restore.js");
  const source="return /0/.exec(1e20)[0];",task=run(source,{budget:new Budget({stringLength:16})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:"0"});
  for(const field of ["input","conversion","lastIndex"]){
    const wire=structuredClone(snapshot);
    const frame=Object.values(wire.heap).find((node:any)=>node.kind==="reflection-frame"&&node.operation==="RegExp.exec") as any;
    wire.heap[frame.state.id].entries[field]=field==="conversion"?frame.property:0;
    expect(()=>restore(wire,{source})).toThrow();
  }
});
