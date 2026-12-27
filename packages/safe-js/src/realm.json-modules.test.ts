import {expect, it, vi} from "vitest";
import {dump} from "./dump.js";
import {createRealm} from "./realm.js";

it.each([
  {name:"object",json:'{"value":7}',expression:'value.value',expected:7},
  {name:"array",json:'[1,2]',expression:'(value.push(3),value.join(","))',expected:"1,2,3"},
  {name:"null",json:'null',expression:'value',expected:null},
])("imports a JSON $name as its default export", async ({json,expression,expected}) => {
  const realm=createRealm({sourceResolver:specifier=>specifier==='data.json'?{id:specifier,source:json,type:'json' as const}:undefined});
  try {
    expect(await realm.evaluate(`import value from 'data.json' with {type:'json'};export const result=${expression}`,{filename:'entry',sourceType:'module'}))
      .toMatchObject({ok:true,returnValue:{result:expected}});
  } finally {await realm.close();}
});

it("shares a JSON default object between static and dynamic imports", async () => {
  const realm=createRealm({sourceResolver:specifier=>({id:specifier,source:'{"value":1}',type:'json' as const})});
  try {
    expect(await realm.evaluate(`import first from 'data.json' with {type:'json'};first.value=2;const second=await import('data.json',{with:{type:'json'}});export const result=[first===second.default,second.default.value,Object.keys(second)]`,{filename:'entry',sourceType:'module'}))
      .toMatchObject({ok:true,returnValue:{result:[true,2,["default"]]}});
  } finally {await realm.close();}
});

it("keeps distinct typed requests for the same specifier and re-exports their bindings", async () => {
  const seen: unknown[]=[];
  const realm=createRealm({sourceResolver:(specifier,_referrer,{attributes=[]})=> {
    seen.push([specifier,attributes]);
    if(specifier==='bridge')return {id:specifier,source:`export {default as json} from 'same' with {type:'json'};export {default as js} from 'same';`};
    return attributes.length ? {id:'json',source:'{"n":2}',type:'json'} : {id:'js',source:'export default 1'};
  }});
  try {
    expect(await realm.evaluate(`import {json,js} from 'bridge';import direct from 'same' with {type:'json'};export const result=[js,json.n,json===direct]`,{filename:'entry',sourceType:'module'}))
      .toMatchObject({ok:true,returnValue:{result:[1,2,true]}});
    expect(seen).toContainEqual(['same',[]]);
    expect(seen).toContainEqual(['same',[['type','json']]]);
  } finally {await realm.close();}
});

it.each([
  {source:'{"n":1}',type:'json' as const,options:'',error:'TypeError'},
  {source:'export default 1',type:undefined,options:',{with:{type:"json"}}',error:'TypeError'},
  {source:'{"n":}',type:'json' as const,options:',{with:{type:"json"}}',error:'SyntaxError'},
  {source:'{}',type:'json' as const,options:',{with:{type:"css"}}',error:'TypeError'},
  {source:'{}',type:'json' as const,options:',{with:{other:"json"}}',error:'SyntaxError'}
])("rejects incompatible or invalid JSON input: $source / $options",async ({source,type,options,error})=>{
  const realm=createRealm({sourceResolver:()=>({id:'data',source,type})});
  try {
    expect(await realm.evaluate(`try{await import('data'${options})}catch(e){globalThis.result=e.name}export const result=globalThis.result`,{filename:'entry',sourceType:'module'}))
      .toMatchObject({ok:true,returnValue:{result:error}});
  }finally{await realm.close();}
});

it("gives JSON values ordinary realm prototypes and data properties",async()=>{
  const realm=createRealm({sourceResolver:()=>({id:'data',source:'{"__proto__":{"x":1},"items":[1]}',type:'json'})});
  try {
    expect(await realm.evaluate(`import value from 'data' with {type:'json'};export const result=[Object.getPrototypeOf(value)===Object.prototype,Object.getPrototypeOf(value.items)===Array.prototype,Object.hasOwn(value,'__proto__'),Object.isExtensible(value),Object.isExtensible(value.items),value.x]`,{filename:'entry',sourceType:'module'}))
      .toMatchObject({ok:true,returnValue:{result:[true,true,true,true,true,undefined]}});
  }finally{await realm.close();}
});

it("restores JSON identity and mutations across repeated checkpoints", async () => {
  const resolver=vi.fn(()=>({id:'data',source:'{"count":0,"nested":[]}',type:'json' as const}));
  let realm=createRealm({sourceResolver:resolver});
  try {
    expect(await realm.evaluate(`import value from 'data' with {type:'json'};value.count++;globalThis.saved=value;export const ready=true`,{filename:'first',sourceType:'module'})).toMatchObject({ok:true});
    for(let cycle=0;cycle<2;cycle++){
      const snapshot=JSON.parse(await dump(realm));
      await realm.close();
      realm=createRealm({snapshot,sourceResolver:resolver});
      expect(await realm.evaluate(`const value=(await import('data',{with:{type:'json'}})).default;value.nested.push(++value.count);export const result=[value===globalThis.saved,value.count,value.nested.slice()]`,{filename:`next-${cycle}`,sourceType:'module'}))
        .toMatchObject({ok:true,returnValue:{result:[true,cycle+2,cycle===0?[2]:[2,3]]}});
    }
  }finally{await realm.close();}
});

it("restores an import still waiting for its JSON source with its attributes",async()=>{
  let ready!:()=>void;
  const started=new Promise<void>(resolve=>{ready=resolve});
  let finish!:()=>void;
  const original=createRealm({classicScripts:true,sourceResolver:()=>new Promise(resolve=>{finish=()=>resolve({id:'data',source:'{"value":7}',type:'json'});ready();})});
  const execution=original.evaluate(`globalThis.pending=import('data',{with:{type:'json'}});0;`).catch(error=>error);
  let snapshot;
  try{await started;await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();finish();await execution;await original.close();}
  const resolver=vi.fn(()=>({id:'data',source:'{"value":7}',type:'json' as const}));
  const restored=createRealm({snapshot,sourceResolver:resolver});
  try{
    expect(await restored.evaluate(`export const result=(await globalThis.pending).default.value`,{filename:'next',sourceType:'module'}))
      .toMatchObject({ok:true,returnValue:{result:7}});
    expect(resolver).toHaveBeenCalledWith('data',expect.any(String),expect.objectContaining({attributes:[['type','json']]}));
  }finally{await restored.close();}
});

it("restores a linked JSON module before its evaluation without reparsing its data",async()=>{
  let ready!:()=>void;
  const started=new Promise<void>(resolve=>{ready=resolve});
  const json='{"value":7}';
  const resolver=(id:string)=>id==='data'?{id,source:json,type:'json' as const}:{id,source:'console.log("pause");export const ready=true;'};
  const original=createRealm({sourceResolver:resolver,sink:{log:ready,error:vi.fn()}});
  const source=`import 'slow';import value from 'data' with {type:'json'};globalThis.value=value;export const result=value.value`;
  const execution=original.evaluate(source,{sourceType:'module',filename:'entry'}).catch(error=>error);
  let snapshot;
  try{await started;await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{await original.close();await execution;}
  const parse=vi.spyOn(JSON,'parse');
  const restored=createRealm({snapshot,sourceResolver:resolver,sink:{log:vi.fn(),error:vi.fn()}});
  try{
    expect(await restored.evaluate('return globalThis.value.value;')).toMatchObject({ok:true,returnValue:7});
    expect(parse.mock.calls.some(([text])=>text===json)).toBe(false);
  }finally{await restored.close();parse.mockRestore();}
});
