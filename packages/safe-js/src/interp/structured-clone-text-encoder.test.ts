import {expect,it,vi} from "vitest";
import {dump,run} from "../index.js";
import {cloneSandboxValue} from "./values.js";

const setups=[
  "const encoder=new TextEncoder();",
  "const encoder=new TextEncoder();Object.setPrototypeOf(encoder,null);",
  "class Encoder extends TextEncoder {}const encoder=new Encoder();"
];

it.each(setups)("rejects TextEncoder before reading properties: %s",async setup=>{
  expect(await run(`${setup}let reads=0;Object.defineProperty(encoder,'payload',{enumerable:true,get(){reads++;return 1}});
    const buffer=new ArrayBuffer(4);try{structuredClone({encoder,buffer},{transfer:[buffer]});return ['accepted',reads,buffer.byteLength]}
    catch(e){return [e.name,reads,buffer.byteLength]}`)).toMatchObject({ok:true,returnValue:['DataCloneError',0,4]});
});

it.each(setups)("rejects TextEncoder in SDK structured cloning: %s",async setup=>{
  const result=await run(setup+"return encoder;");if(!result.ok)throw new Error('Failed to create encoder');
  for(const value of [result.returnValue,{encoder:result.returnValue}])
    expect(()=>cloneSandboxValue(value,{structuredClone:true})).toThrow(expect.objectContaining({name:'DataCloneError'}));
});

it("retains the cloning restriction after restoring an encoder",async()=>{
  const source="const encoder=new TextEncoder();mark();try{structuredClone(encoder);return 'accepted'}catch(e){return e.name}";
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:'DataCloneError'});
    expect(mark).not.toHaveBeenCalled();
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:'DataCloneError'});}
});

it("still clones ordinary records inheriting a TextEncoder prototype",async()=>{
  const source="const value=Object.create(TextEncoder.prototype);value.answer=42;return structuredClone(value);";
  expect(await run(source)).toMatchObject({ok:true,returnValue:{answer:42}});
  const result=await run(source.replace('structuredClone(value)','value'));
  if(!result.ok)throw new Error('Failed to create record');
  expect(cloneSandboxValue(result.returnValue,{structuredClone:true})).toEqual({answer:42});
});
