import {expect,it} from "vitest";
import {Budget,createRealm,dump,run} from "./index.js";
import {restoreTypedArrayView} from "./interp/typed-array.js";
import {createSharedArrayBufferStorage} from "./interp/shared-array-buffer.js";

it("retains an unfinished shared-storage property copy",async()=>{
  const buffer=Object.assign(createSharedArrayBufferStorage(8,16,new Budget()),{before:7,large:"x".repeat(256)});
  new Int32Array(buffer)[0]=11;
  const source='return [buffer.before,buffer.large.length,new Int32Array(buffer)[0],buffer.growable]';
  const identity={id:()=>"buffer",resolve:()=>buffer};
  const first=run(source,{bindings:{buffer},budget:new Budget({stringLength:128}),hostInputIdentity:identity});
  await expect(first).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(first,{onFailure:"checkpoint"}));
  expect(await run(source,{snapshot,hostInputIdentity:identity})).toMatchObject({ok:true,returnValue:[7,256,11,true]});
});

it("retains a completed shared buffer alias when copying a later view",async()=>{
  const buffer=createSharedArrayBufferStorage(8,undefined,new Budget());
  const source='return [view.buffer===buffer,view[0],new Int32Array(buffer)[0]]';
  new Int32Array(buffer)[0]=11;
  const first=run(source,{bindings:{buffer,large:"x".repeat(256),view:new Int32Array(buffer)},budget:new Budget({stringLength:128}),hostInputIdentity:{id:()=>"buffer",resolve:()=>buffer}});
  await expect(first).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(first,{onFailure:"checkpoint"}));
  const replacement=createSharedArrayBufferStorage(8,undefined,new Budget());
  new Int32Array(replacement)[0]=99;
  expect(await run(source,{snapshot,bindings:{view:new Int32Array(replacement)},hostInputIdentity:{id:()=>"buffer",resolve:()=>replacement}}))
    .toMatchObject({ok:true,returnValue:[true,11,11]});
});

it.each(["binding","entry","module","source-module","extension","realm"])("retains shared buffer data and properties through repeated %s recovery",async mode=>{
  const buffer=Object.assign(createSharedArrayBufferStorage(8,16,new Budget()),{before:7,large:"x".repeat(1024)});
  new Int32Array(buffer)[0]=11;
  const expression='[buffer.before,buffer.large.length,new Int32Array(buffer)[0],buffer.byteLength,buffer.maxByteLength]';
  const source=mode==="entry"?`export default buffer=>${expression}`:mode==="module"||mode==="source-module"?`import {buffer} from "inputs";${mode==="source-module"?"export const result=":"return "}${expression}`:`return ${expression}`;
  const options={...(mode==="entry"?{entryPointArgs:[buffer]}:mode==="module"||mode==="source-module"?{modules:{inputs:{buffer}}}:{bindings:{buffer}}),
    ...(mode==="extension"?{extensions:[]}:{}),...(mode==="source-module"?{sourceType:"module" as const}:{}),budget:new Budget({stringLength:512}),hostInputIdentity:{id:()=>"buffer",resolve:()=>buffer}};
  const realm=mode==="realm"?createRealm(options):undefined;
  const first=realm===undefined?run(source,options):realm.evaluate(source);
  await expect(first).rejects.toMatchObject({budget:"stringLength"});
  let snapshot=JSON.parse(await dump(realm??first,{onFailure:"checkpoint"}));
  await realm?.close();
  for(let cycle=0;cycle<2;cycle++) {
    const replacement=Object.assign(createSharedArrayBufferStorage(8,16,new Budget()),{before:99,large:"changed"});
    new Int32Array(replacement)[0]=99;
    const restoredOptions={snapshot,...(mode==="extension"?{extensions:[]}:{}),budget:new Budget({stringLength:cycle===0?512:2048}),hostInputIdentity:{id:()=>"buffer",resolve:()=>replacement}};
    const restoredRealm=mode==="realm"?createRealm(restoredOptions):undefined;
    const resumed=restoredRealm===undefined?run(source,restoredOptions):restoredRealm.evaluate(source);
    try {
      if(cycle===0) {await expect(resumed).rejects.toMatchObject({budget:"stringLength"});snapshot=JSON.parse(await dump(restoredRealm??resumed,{onFailure:"checkpoint"}));}
      else expect(await resumed).toMatchObject({ok:true,returnValue:mode==="source-module"?{result:[7,1024,11,8,16]}:[7,1024,11,8,16]});
    } finally {await restoredRealm?.close();}
  }
});

it.each(["fixed","tracking"])("preserves a later %s view's shared backing and growth",async kind=>{
  const buffer=createSharedArrayBufferStorage(8,16,new Budget());
  new Int32Array(buffer)[0]=11;
  const source='buffer.grow(16);view[0]=23;return [view.buffer===buffer,view.length,new Int32Array(buffer)[0],buffer.byteLength]';
  const first=run(source,{bindings:{buffer,large:"x".repeat(256),view:restoreTypedArrayView(buffer,0,kind==="fixed"?2:undefined,undefined,Int32Array)},budget:new Budget({stringLength:128}),hostInputIdentity:{id:()=>"buffer",resolve:()=>buffer}});
  await expect(first).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(first,{onFailure:"checkpoint"}));
  const replacement=createSharedArrayBufferStorage(8,16,new Budget());
  new Int32Array(replacement)[0]=99;
  expect(await run(source,{snapshot,bindings:{view:restoreTypedArrayView(replacement,0,kind==="fixed"?2:undefined,undefined,Int32Array)},hostInputIdentity:{id:()=>"buffer",resolve:()=>replacement}}))
    .toMatchObject({ok:true,returnValue:[true,kind==="fixed"?2:4,23,16]});
  expect(new Int32Array(replacement)[0]).toBe(99);
});
