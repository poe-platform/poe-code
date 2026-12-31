import {expect,it} from "vitest";
import {Budget,dump,run} from "./index.js";

it.each([false,true])("retains Date entry properties after a copy budget failure (extensions=%s)",async extensions=>{
  const input=Object.assign(new Date(1234),{before:7,large:"x".repeat(256),after:9});
  const source='export default input=>[input.getTime(),input.before,input.large.length,input.after]';
  const options={...(extensions?{extensions:[]}:{}),hostInputIdentity:{id:()=>"input",resolve:()=>input}};
  const first=run(source,{...options,entryPointArgs:[input],budget:new Budget({stringLength:128})});
  await expect(first).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(first,{onFailure:"checkpoint"}));
  Object.assign(input,{before:99,large:"changed",after:99});
  input.setTime(9999);
  expect(await run(source,{...options,snapshot})).toMatchObject({ok:true,returnValue:[1234,7,256,9]});
});

it.each([false,true])("keeps Date cycles and property descriptors through repeated recovery (extensions=%s)",async extensions=>{
  const key=Symbol("key");
  const input=Object.assign(new Date(1234),{self:null as unknown});
  input.self=input;
  Object.defineProperty(input,key,{value:"x".repeat(256),enumerable:false,writable:false,configurable:false});
  Object.preventExtensions(input);
  const source='export default input=>{const key=Object.getOwnPropertySymbols(input)[0],d=Object.getOwnPropertyDescriptor(input,key);return [input.getTime(),input.self===input,d.value.length,d.enumerable,d.writable,d.configurable,Object.isExtensible(input)]}';
  const first=run(source,{...(extensions?{extensions:[]}:{}),entryPointArgs:[input],budget:new Budget({stringLength:128}),hostInputIdentity:{
    id:value=>value===input?"input":"key",resolve:id=>id==="input"?input:key
  }});
  await expect(first).rejects.toMatchObject({budget:"stringLength"});
  let snapshot=JSON.parse(await dump(first,{onFailure:"checkpoint"}));
  for(let cycle=0;cycle<2;cycle++) {
    const replacement=Object.assign(new Date(9999),{self:null as unknown});replacement.self=replacement;
    const newKey=Symbol("key");
    Object.defineProperty(replacement,newKey,{value:"changed"});Object.preventExtensions(replacement);
    const resumed=run(source,{...(extensions?{extensions:[]}:{}),snapshot,budget:new Budget({stringLength:cycle===0?128:1024}),hostInputIdentity:{
      id:value=>value===replacement?"input":"key",resolve:id=>id==="input"?replacement:newKey
    }});
    if(cycle===0) {
      await expect(resumed).rejects.toMatchObject({budget:"stringLength"});
      snapshot=JSON.parse(await dump(resumed,{onFailure:"checkpoint"}));
    } else expect(await resumed).toMatchObject({ok:true,returnValue:[1234,true,256,false,false,false,false]});
  }
});
