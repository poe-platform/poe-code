import {expect,it,vi} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";
import {restore} from "./restore.js";

it.each([
  {name:"fromHex",body:`return Uint8Array.fromHex('0102aBff');`,expected:new Uint8Array([1,2,171,255])},
  {name:"toHex",body:`return bytes.toHex();`,expected:"0102abff"},
  {name:"setFromHex",body:`return [bytes.setFromHex('abcd0908'),bytes];`,expected:[{read:8,written:4},new Uint8Array([171,205,9,8])]},
  {name:"setFromHex syntax error",body:`try{bytes.setFromHex('abcdXX08')}catch(error){return [error.name,bytes]}`,expected:["SyntaxError",new Uint8Array([171,205,171,255])]}
])("retains Uint8Array $name across one-step budgets",async({name,body,expected})=>{
  const source=`effect();const bytes=new Uint8Array([1,2,171,255]);await 0;${body}`,effect=vi.fn();
  const initial=run(source,{bindings:{effect}});
  let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject({ok:true,returnValue:expected});
  for(let slice=0;slice<60;slice++){
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    const heap=snapshot.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame" && node.operation===`Uint8Array.${name}`);
    if(frame)for(const field of ["index","length",...(name==="toHex"?["phase","result"]:[])]){
      const invalid=structuredClone(snapshot);
      (invalid.heap as Record<string,any>)[frame.state.id].entries[field]=field==="phase"?"invalid":field==="result"?"z":-1;
      expect(()=>restore(invalid,{source})).toThrow();
    }
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
  expect(effect).toHaveBeenCalledOnce();
});

it("retains bytes already read by toHex when output admission fails",async()=>{
  const source=`effect();const bytes=new Uint8Array([171,205]);await 0;return bytes.toHex();`,effect=vi.fn();
  const initial=run(source,{bindings:{effect}});
  let snapshot:RunSnapshot=JSON.parse(await dump(initial));
  expect(await initial).toMatchObject({ok:true,returnValue:"abcd"});
  for(let failure=0;failure<2;failure++){
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({stringLength:3})});
    await expect(task).rejects.toMatchObject({budget:"stringLength"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    const buffer=Object.values(snapshot.heap as Record<string,any>).find(node=>node.kind==="arraybuffer" && node.bytes?.length===2);
    expect(buffer).toBeDefined();buffer.bytes[1]=239;
  }
  expect(await run(source,{snapshot,bindings:{effect}})).toMatchObject({ok:true,returnValue:"abcd"});
  expect(effect).toHaveBeenCalledOnce();
});

it("does not overwrite completed setFromHex writes after restoration",async()=>{
  const source=`effect();const bytes=new Uint8Array(3);await 0;bytes.setFromHex('aabbcc');return bytes;`,effect=vi.fn();
  const initial=run(source,{bindings:{effect}});
  let snapshot:RunSnapshot=JSON.parse(await dump(initial));await initial;
  let found=false;
  for(let slice=0;slice<20;slice++){
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({budget:"steps"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    const heap=snapshot.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame" && node.operation==="Uint8Array.setFromHex");
    if(frame && heap[frame.state.id].entries.index===1){
      const buffer=Object.values(heap).find(node=>node.kind==="arraybuffer" && node.bytes?.length===3);
      expect(buffer.bytes).toEqual([170,0,0]);buffer.bytes[0]=99;found=true;break;
    }
  }
  expect(found).toBe(true);
  for(let cycle=0;cycle<2;cycle++)
    expect(await run(source,{snapshot,bindings:{effect}})).toMatchObject({ok:true,returnValue:new Uint8Array([99,187,204])});
  expect(effect).toHaveBeenCalledOnce();
});

it("retains fromHex across repeated allocation failures",async()=>{
  const source=`effect();await 0;return Uint8Array.fromHex('aabbcc');`,effect=vi.fn();
  const initial=run(source,{bindings:{effect}});
  let snapshot:RunSnapshot=JSON.parse(await dump(initial));await initial;
  for(let failure=0;failure<2;failure++){
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({arrayLength:2})});
    await expect(task).rejects.toMatchObject({budget:"arrayLength"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(await run(source,{snapshot,bindings:{effect}})).toMatchObject({ok:true,returnValue:new Uint8Array([170,187,204])});
  expect(effect).toHaveBeenCalledOnce();
});
