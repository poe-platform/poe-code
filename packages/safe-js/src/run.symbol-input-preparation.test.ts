import {expect, it} from "vitest";
import {Budget, createRealm, dump, run} from "./index.js";

it.each(["value", "key"])("reconnects a native Symbol %s before reading a later binding", async mode => {
  const original = Symbol("key");
  let reads = 0;
  const firstObject = mode === "key" ? {[original]: 7} : original;
  const bindings = {
    get first() {reads++;return firstObject;},
    large: "x".repeat(256),
    get later() {return original;}
  };
  const source = mode === "key" ? 'return [Reflect.ownKeys(first)[0]===later,first[later]]' : 'return first===later';
  const first = run(source, {bindings,budget:new Budget({stringLength:128}),hostInputIdentity:{
    id: value => value === firstObject && mode === "key" ? "object" : "symbol",resolve:()=>firstObject
  }});
  await expect(first).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(first,{onFailure:"checkpoint"}));
  const replacement=Symbol("key");
  const replacementObject={[replacement]:99};
  const restored=await run(source,{snapshot,bindings:{get first(){throw new Error("Repeated first getter");},get later(){return replacement;}},hostInputIdentity:{
    id:value=>value===replacementObject?"object":"symbol",resolve:id=>id==="object"?replacementObject:replacement
  }});
  expect(restored).toMatchObject({ok:true,returnValue:mode==="key"?[true,7]:true});
  expect(reads).toBe(1);
});

it.each(["binding", "entry", "module", "source-module", "extension", "realm"])("retains a Symbol key in an unfinished %s copy through repeated restore", async mode => {
  const key=Symbol("key");
  const child={large:"x".repeat(256)};
  const input=/a/;
  Object.defineProperties(input,{key:{value:key,enumerable:true},[key]:{value:child,enumerable:true}});
  const expression='[Reflect.ownKeys(input).includes(input.key),input[input.key].large.length]';
  const source=mode==="entry"?`export default input=>${expression}`:mode==="module"||mode==="source-module"?`import {input} from "inputs";${mode==="source-module"?"export const result=":"return "}${expression}`:`return ${expression}`;
  const options={...(mode==="entry"?{entryPointArgs:[input]}:mode==="module"||mode==="source-module"?{modules:{inputs:{input}}}:{bindings:{input}}),
    ...(mode==="source-module"?{sourceType:"module" as const}:{}),...(mode==="extension"?{extensions:[]}:{}),budget:new Budget({stringLength:128}),hostInputIdentity:{
      id:value=>value===input?"input":value===child?"child":"key",resolve:id=>id==="input"?input:id==="child"?child:key
    }};
  const realm=mode==="realm"?createRealm(options):undefined;
  const first=realm===undefined?run(source,options):realm.evaluate(source);
  await expect(first).rejects.toMatchObject({budget:"stringLength"});
  let snapshot=JSON.parse(await dump(realm??first,{onFailure:"checkpoint"}));
  await realm?.close();
  for(let cycle=0;cycle<2;cycle++) {
    const newKey=Symbol("key");
    const newChild={large:"changed"};
    const newInput=/b/;
    Object.defineProperties(newInput,{key:{value:newKey,enumerable:true},[newKey]:{value:newChild,enumerable:true}});
    const restoredOptions={snapshot,budget:new Budget({stringLength:cycle===0?128:1024}),...(mode==="extension"?{extensions:[]}:{}),hostInputIdentity:{
      id:value=>value===newInput?"input":value===newChild?"child":"key",resolve:id=>id==="input"?newInput:id==="child"?newChild:newKey
    }};
    const restoredRealm=mode==="realm"?createRealm(restoredOptions):undefined;
    const result=restoredRealm===undefined?run(source,restoredOptions):restoredRealm.evaluate(source);
    try {
      if(cycle===0) {
        await expect(result).rejects.toMatchObject({budget:"stringLength"});
        snapshot=JSON.parse(await dump(restoredRealm??result,{onFailure:"checkpoint"}));
      } else expect(await result).toMatchObject({ok:true,returnValue:mode==="source-module"?{result:[true,256]}:[true,256]});
    } finally {await restoredRealm?.close();}
  }
});

it("reconnects an unread saved Symbol property key to its new native descriptor",async()=>{
  const key=Symbol("key");
  const input=/a/;
  Object.defineProperties(input,{large:{value:"x".repeat(256),enumerable:true},[key]:{value:7,enumerable:true}});
  const source='return input[Reflect.ownKeys(input).find(key=>typeof key==="symbol")]';
  const first=run(source,{bindings:{input},budget:new Budget({stringLength:128}),hostInputIdentity:{id:value=>value===input?"input":"key",resolve:id=>id==="input"?input:key}});
  await expect(first).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(first,{onFailure:"checkpoint"}));
  const replacementKey=Symbol("key");
  const replacement=/a/;
  Object.defineProperty(replacement,replacementKey,{value:9,enumerable:true});
  expect(await run(source,{snapshot,hostInputIdentity:{id:value=>value===replacement?"input":"key",resolve:id=>id==="input"?replacement:replacementKey}}))
    .toMatchObject({ok:true,returnValue:9});
});

it.each(["local", "registered", "well-known"])("retains %s Symbols while copying a later input section",async kind=>{
  const key=kind==="local"?Symbol("key"):kind==="registered"?Symbol.for("key"):Symbol.iterator;
  const source='return first===import.meta.key';
  const metadata={large:"x".repeat(256),key};
  const first=run(source,{bindings:{first:key},importMeta:metadata,budget:new Budget({stringLength:128}),
    hostInputIdentity:{id:value=>value===metadata?"metadata":"key",resolve:id=>id==="metadata"?metadata:key}});
  await expect(first).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(first,{onFailure:"checkpoint"}));
  const replacement=kind==="local"?Symbol("key"):key;
  expect(await run(source,{snapshot,hostInputIdentity:{id:value=>value===metadata?"metadata":"key",resolve:id=>id==="metadata"?metadata:replacement}}))
    .toMatchObject({ok:true,returnValue:true});
});

it("keeps well-known Symbols usable without a host identity resolver",async()=>{
  const source='return first===later&&later===Symbol.iterator';
  const first=run(source,{bindings:{first:Symbol.iterator,large:"x".repeat(256),later:Symbol.iterator},budget:new Budget({stringLength:128})});
  await expect(first).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(first,{onFailure:"checkpoint"}));
  expect(await run(source,{snapshot,bindings:{later:Symbol.iterator}})).toMatchObject({ok:true,returnValue:true});
});

it("keeps distinct native Symbols with equal descriptions distinct",async()=>{
  const a=Symbol("same"),b=Symbol("same");
  const first=run('return [a===laterA,b===laterB,a===b]',{bindings:{a,b,large:"x".repeat(256),laterA:a,laterB:b},budget:new Budget({stringLength:128}),
    hostInputIdentity:{id:value=>value===a?"a":"b",resolve:id=>id==="a"?a:b}});
  await expect(first).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(first,{onFailure:"checkpoint"}));
  const newA=Symbol("same"),newB=Symbol("same");
  expect(await run('return [a===laterA,b===laterB,a===b]',{snapshot,bindings:{laterA:newA,laterB:newB},hostInputIdentity:{
    id:value=>value===newA?"a":"b",resolve:id=>id==="a"?newA:newB
  }})).toMatchObject({ok:true,returnValue:[true,true,false]});
});

it.each([{},Symbol("different")])("rejects a resolver that changes the saved Symbol (%s)",async replacement=>{
  const original=Symbol("saved");
  const source='return first';
  const first=run(source,{bindings:{first:original,large:"x".repeat(256)},budget:new Budget({stringLength:128}),hostInputIdentity:{id:()=>"symbol",resolve:()=>original}});
  await expect(first).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(first,{onFailure:"checkpoint"}));
  await expect(run(source,{snapshot,hostInputIdentity:{id:()=>"symbol",resolve:()=>replacement}})).rejects.toThrow("different symbol");
});
