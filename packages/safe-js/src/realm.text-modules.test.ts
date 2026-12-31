import {expect, it, vi} from "vitest";
import {createRealm} from "./realm.js";
import {dump} from "./dump.js";
import {run} from "./run.js";
import {Budget} from "./interp/budget.js";
import {createRootedSourceResolver} from "./modules/source-files.js";
import {createMemoryFuseFileSystem,mkdirFusePath,writeFuseFile} from "@poe-platform/safe-fs/core";

it.each(["", "not JavaScript!\n\uFEFF\0\uD800", "globalThis.executed=true;export default 7"])("imports literal text as the sole default export: %j", async text => {
  const realm=createRealm({sourceResolver:()=>({id:"text",source:text,type:"text"})});
  try {
    expect(await realm.evaluate(`import first from 'data' with {type:'text'};const second=await import('data',{with:{type:'text'}});export const result=[first,second.default,Object.keys(second),globalThis.executed]`,{filename:"entry",sourceType:"module"}))
      .toMatchObject({ok:true,returnValue:{result:[text,text,["default"],undefined]}});
  } finally {await realm.close();}
});

it("re-exports text and loads the same file as both JavaScript and literal text",async()=>{
  const fs=createMemoryFuseFileSystem();
  await mkdirFusePath(fs,"/source");
  const source=`import text from './entry.js' with {type:'text'};export {default as text} from './entry.js' with {type:'text'};export const matches=text.includes('import text');`;
  await writeFuseFile(fs,"/source/entry.js",new TextEncoder().encode(source));
  const resolver=await createRootedSourceResolver("/source",fs);
  try {
    expect(await run(source,{sourceType:"module",filename:"/source/entry.js",sourceResolver:resolver}))
      .toMatchObject({ok:true,returnValue:{text:source,matches:true}});
  }finally{await resolver.dispose();await fs.destroy();}
});

it.each([
  {type:undefined,attribute:"text"},
  {type:"json" as const,attribute:"text"},
  {type:"text" as const,attribute:"json"},
  {type:"text" as const,attribute:undefined}
])("rejects mismatched source type $type and request $attribute",async({type,attribute})=>{
  const options=attribute===undefined?"":`,{with:{type:${JSON.stringify(attribute)}}}`;
  expect(await run(`let result;try{await import('data'${options})}catch(e){result=e.name}export {result}`,{sourceType:"module",sourceResolver:()=>({id:"data",source:"{}",type})}))
    .toMatchObject({ok:true,returnValue:{result:"TypeError"}});
});

it("rejects named text imports before executing the importing module",async()=>{
  const effect=vi.fn();
  await expect(run(`import {missing} from 'text' with {type:'text'};effect();export {missing}`,{
    sourceType:"module",bindings:{effect},sourceResolver:()=>({id:"text",source:"anything",type:"text"})
  })).rejects.toBeDefined();
  expect(effect).not.toHaveBeenCalled();
});

it("resumes text admission without asking the resolver for completed input again",async()=>{
  const text="x".repeat(1024);
  const resolver=vi.fn(()=>({id:"text",source:text,type:"text" as const}));
  const source=`import text from 'data' with {type:'text'};export const length=text.length`;
  const task=run(source,{sourceType:"module",sourceResolver:resolver,budget:new Budget({stringLength:256})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  resolver.mockClear();
  for(let cycle=0;cycle<2;cycle++){
    expect(await run(source,{sourceType:"module",sourceResolver:resolver,snapshot,budget:new Budget({stringLength:2048})}))
      .toMatchObject({ok:true,returnValue:{length:1024}});
  }
  expect(resolver).not.toHaveBeenCalled();
});

it("restores a pending text source request with its import attributes",async()=>{
  const started=Promise.withResolvers<void>();
  const pending=Promise.withResolvers<{id:string;source:string;type:"text"}>();
  const original=createRealm({classicScripts:true,sourceResolver:()=>{started.resolve();return pending.promise;}});
  const execution=original.evaluate(`globalThis.pending=import('data',{with:{type:'text'}});0;`).catch(error=>error);
  let snapshot;
  try{await started.promise;await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();pending.resolve({id:"text",source:"literal",type:"text"});await execution;await original.close();}
  const resolver=vi.fn(()=>({id:"text",source:"literal",type:"text" as const}));
  const restored=createRealm({snapshot,sourceResolver:resolver});
  try{
    expect(await restored.evaluate(`export const result=(await globalThis.pending).default`,{filename:"next",sourceType:"module"}))
      .toMatchObject({ok:true,returnValue:{result:"literal"}});
    expect(resolver).toHaveBeenCalledWith("data",expect.any(String),expect.objectContaining({attributes:[["type","text"]]}));
  }finally{await restored.close();}
});

it("restores a linked text module before its evaluation",async()=>{
  const started=Promise.withResolvers<void>();
  const resolver=(id:string)=>id==="text"?{id,source:"not JavaScript!",type:"text" as const}:{id,source:`console.log('pause');export const ready=true`};
  const original=createRealm({sourceResolver:resolver,sink:{log:()=>started.resolve(),error:vi.fn()}});
  const execution=original.evaluate(`import 'slow';import text from 'text' with {type:'text'};globalThis.text=text;export {text}`,{sourceType:"module",filename:"entry"}).catch(error=>error);
  let snapshot;
  try{await started.promise;await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{await original.close();await execution;}
  const restored=createRealm({snapshot,sourceResolver:resolver,sink:{log:vi.fn(),error:vi.fn()}});
  try{expect(await restored.evaluate("return globalThis.text;")).toMatchObject({ok:true,returnValue:"not JavaScript!"});}
  finally{await restored.close();}
});

it("restores cached text modules without resolving or evaluating their text again",async()=>{
  const resolver=vi.fn(()=>({id:"text",source:"export default 'literal text'",type:"text" as const}));
  let realm=createRealm({sourceResolver:resolver});
  try {
    expect(await realm.evaluate(`globalThis.read=()=>import('data',{with:{type:'text'}});globalThis.saved=await read();export const ready=true`,{filename:"entry",sourceType:"module"})).toMatchObject({ok:true});
    resolver.mockClear();
    for(let cycle=0;cycle<2;cycle++){
      const snapshot=JSON.parse(await dump(realm));
      await realm.close();
      realm=createRealm({snapshot,sourceResolver:resolver});
      expect(await realm.evaluate(`const ns=await read();export const result=[ns===globalThis.saved,ns.default]`,{filename:`next-${cycle}`,sourceType:"module"}))
        .toMatchObject({ok:true,returnValue:{result:[true,"export default 'literal text'"]}});
    }
    expect(resolver).not.toHaveBeenCalled();
  }finally{await realm.close();}
});
