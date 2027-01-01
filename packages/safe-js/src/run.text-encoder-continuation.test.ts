import {expect,it,vi} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";
import {restore} from "./restore.js";

it.each([
  {name:"encode conversion",body:`const encoder=new TextEncoder(),input={toString(){delete input.toString;mark();return 'é😀'}};return Array.from(encoder.encode(input));`,expected:[195,169,240,159,152,128]},
  {name:"encodeInto conversion",body:`const encoder=new TextEncoder(),bytes=new Uint8Array(8),input={toString(){delete input.toString;mark();return 'é😀'}};const result=encoder.encodeInto(input,bytes.subarray(1,7));return [result,Array.from(bytes)];`,expected:[{read:3,written:6},[0,195,169,240,159,152,128,0]]},
  {name:"constructor prototype getter",body:`const prototype=Object.create(TextEncoder.prototype);const Target=new Proxy(function(){},{get(target,key){if(key==='prototype'){mark();return prototype}return Reflect.get(target,key)}});const encoder=Reflect.construct(TextEncoder,[],Target);return [Object.getPrototypeOf(encoder)===prototype,encoder.encoding];`,expected:[true,"utf-8"]}
])("retains TextEncoder $name across checkpoints",async({body,expected})=>{
  const source=`effect();${body}`,entered=Promise.withResolvers<void>(),effect=vi.fn();
  const initial=run(source,{bindings:{effect,mark:()=>entered.resolve()}});
  try {
    await entered.promise;await initial.pause();
    const snapshot=JSON.parse(await dump(initial));
    for(const field of body.includes("Reflect.construct")?["phase"]:["phase","index","length"]){
      const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
      const frame=Object.values(heap).find(node=>node.kind==="reflection-frame" && node.operation.startsWith("TextEncoder."));
      heap[frame.state.id].entries[field]=field==="phase"?"invalid":-1;
      expect(()=>restore(invalid,{source})).toThrow();
    }
    for(let cycle=0;cycle<2;cycle++){
      const mark=vi.fn();
      expect(await run(source,{snapshot,bindings:{effect,mark}})).toMatchObject({ok:true,returnValue:expected});
      expect(mark).not.toHaveBeenCalled();
    }
    expect(effect).toHaveBeenCalledOnce();
  } finally {initial.resume();expect(await initial).toMatchObject({ok:true,returnValue:expected});}
});

it.each([
  {name:"encode",body:`const encoder=new TextEncoder();await 0;return encoder.encode('é😀\\ud800');`,expected:new Uint8Array([195,169,240,159,152,128,239,191,189])},
  {name:"encodeInto",body:`const encoder=new TextEncoder(),bytes=new Uint8Array(7);bytes.fill(42);await 0;const result=encoder.encodeInto('é😀x',bytes.subarray(1,6));return [result,bytes];`,expected:[{read:1,written:2},new Uint8Array([42,195,169,42,42,42,42])]},
  {name:"constructor prototype chain",body:`let prototype=TextEncoder.prototype;for(let i=0;i<4;i++)prototype=Object.create(prototype);function Target(){}Target.prototype=prototype;await 0;const encoder=Reflect.construct(TextEncoder,[],Target);return [Object.getPrototypeOf(encoder)===prototype,encoder.encoding];`,expected:[true,"utf-8"]}
])("makes progress in TextEncoder $name under one-step budgets",async({name,body,expected})=>{
  const source=`effect();${body}`,effect=vi.fn(),initial=run(source,{bindings:{effect}});
  let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject({ok:true,returnValue:expected});
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    const heap=snapshot.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame" && node.operation===`TextEncoder.${name}`);
    if(name==="encodeInto" && frame){
      const buffers=Object.values(heap).filter(node=>node.kind==="arraybuffer" && Array.isArray(node.bytes));
      expect(buffers).toContainEqual(expect.objectContaining({bytes:Array(7).fill(42)}));
    }
    if(frame && heap[frame.state.id].entries.phase==="count"){
      const invalid=structuredClone(snapshot),nodes=invalid.heap as Record<string,any>;
      nodes[frame.state.id].entries.length++;
      expect(()=>restore(invalid,{source})).toThrow();
    }
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
  expect(effect).toHaveBeenCalledOnce();
});

it.each(["encode","encodeInto"])("retains %s string conversion across repeated string budget failures",async method=>{
  const source=`const encoder=new TextEncoder(),bytes=new Uint8Array(32),text={toString(){effect();return 1e20}};await 0;const result=encoder.${method}(text${method==="encodeInto"?",bytes":""});return ${method==="encodeInto"?"[result.read,result.written]":"result.length"};`;
  const expected=method==="encodeInto"?[21,21]:21,effect=vi.fn();
  const initial=run(source,{bindings:{effect:()=>{}}});
  let snapshot:RunSnapshot=JSON.parse(await dump(initial));
  expect(await initial).toMatchObject({ok:true,returnValue:expected});
  for(let failure=0;failure<2;failure++){
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({stringLength:10})});
    await expect(task).rejects.toMatchObject({budget:"stringLength"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();expect(effect).toHaveBeenCalledOnce();
  }
  expect(await run(source,{snapshot,bindings:{effect}})).toMatchObject({ok:true,returnValue:expected});
  expect(effect).toHaveBeenCalledOnce();
});

it("retains converted text when encoded bytes exceed the array budget",async()=>{
  const source=`const encoder=new TextEncoder(),text={toString(){effect();return 'éé'}};await 0;return Array.from(encoder.encode(text));`;
  const initial=run(source,{bindings:{effect:()=>{}}}),effect=vi.fn();
  let snapshot:RunSnapshot=JSON.parse(await dump(initial));await initial;
  for(let failure=0;failure<2;failure++){
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({arrayLength:3})});
    await expect(task).rejects.toMatchObject({budget:"arrayLength"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();expect(effect).toHaveBeenCalledOnce();
  }
  expect(await run(source,{snapshot,bindings:{effect}})).toMatchObject({ok:true,returnValue:[195,169,195,169]});
  expect(effect).toHaveBeenCalledOnce();
});
