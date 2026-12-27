import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name:"options evaluation before coercion",specifier:`({toString(){mark(2);return 'data'}})`,options:`(mark(1),{get with(){mark(3);return {get type(){mark(4);return 'json'}}}})`,steps:4},
  {name:"nested import in a specifier hook",specifier:`({toString(){globalThis.nested=import('data',{get with(){mark(1);return {type:'json'}}});mark(2);return 'data'}})`,options:`({with:{type:'json'}})`,steps:2},
  {name:"specifier coercion",specifier:`({get [Symbol.toPrimitive](){mark(1);return function(){mark(2);return 'data'}}})`,options:`({with:{type:'json'}})`,steps:2},
  {name:"with getter",specifier:`'data'`,options:`({get with(){mark(1);return {type:'json'}}})`,steps:1},
  {name:"specifier proxy lookup",specifier:`new Proxy({},{get(t,k){if(k===Symbol.toPrimitive){mark(1);return undefined}mark(2);return function(){mark(3);return 'data'}}})`,options:`({with:{type:'json'}})`,steps:3},
  {name:"attribute getter deleting itself",specifier:`'data'`,options:`({with:{get type(){delete this.type;mark(1);return 'json'}}})`,steps:1},
  {name:"attribute getter",specifier:`'data'`,options:`({with:{get type(){mark(1);return 'json'}}})`,steps:1},
  {name:"attribute proxy traps",specifier:`'data'`,options:`({with:new Proxy({type:'json'},{ownKeys(t){mark(1);return Reflect.ownKeys(t)},getOwnPropertyDescriptor(t,k){mark(2);return Reflect.getOwnPropertyDescriptor(t,k)},get(t,k){mark(3);return t[k]}})})`,steps:3},
  {name:"specifier getter replacing itself",specifier:`({get toString(){Object.defineProperty(this,'toString',{value(){throw 'reread'}});mark(1);return function(){mark(2);return 'data'}}})`,options:`({with:{type:'json'}})`,steps:2},
  {name:"with getter replacing itself",specifier:`'data'`,options:`({get with(){Object.defineProperty(this,'with',{value:{type:'invalid'}});mark(1);return {type:'json'}}})`,steps:1},
])("resumes dynamic import hooks without repeating completed work: $name",async({name,specifier,options,steps})=>{
  const source=`import {mark} from 'host';const ns=await import(${specifier},${options});export const result=ns.default.value;`;
  const sourceResolver=(id:string)=>({id,source:'{"value":7}',type:'json' as const});
  let snapshot:RunSnapshot|undefined;
  for(let step=1;step<=steps;step++){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,sourceType:"module",filename:"entry",sourceResolver,modules:{host:{mark:declareHostOperation((index:number)=>{
      if(index<step)throw new Error("Repeated import prefix");
      if(index===step)entered.resolve();
    },"re-issue")}}});
    await Promise.race([entered.promise,execution.then(result=>{throw new Error(`Finished before ${name}: ${JSON.stringify(result)}`)})]);
    try{
      await execution.pause();
      snapshot=JSON.parse(await dump(execution));
    }finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:{result:7}});}
    expect(await run(source,{snapshot,sourceType:"module",filename:"entry",sourceResolver,modules:{host:{mark:(index:number)=>{
      if(index<=step)throw new Error("Repeated import prefix");
    }}}})).toMatchObject({ok:true,returnValue:{result:7}});
  }
});

it.each([
  {specifier:`({toString(){mark();throw failure}})`,options:`({with:{type:'json'}})`},
  {specifier:`'data'`,options:`({get with(){mark();throw failure}})`},
  {specifier:`'data'`,options:`({with:{get type(){mark();throw failure}}})`}
])("preserves the thrown value across a paused import hook: $specifier / $options",async({specifier,options})=>{
  const source=`import {mark} from 'host';const failure={};let result;try{await import(${specifier},${options})}catch(e){result=e===failure}export {result}`;
  const entered=Promise.withResolvers<void>();
  const sourceResolver=()=>({id:'data',source:'{}',type:'json' as const});
  const execution=run(source,{sourceType:'module',filename:'entry',sourceResolver,modules:{host:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}}});
  await entered.promise;
  let snapshot:RunSnapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:{result:true}});}
  expect(await run(source,{snapshot,sourceType:'module',filename:'entry',sourceResolver,modules:{host:{mark:()=>{throw new Error('Repeated import hook')}}}}))
    .toMatchObject({ok:true,returnValue:{result:true}});
});

it("retains a coerced specifier while the import options getter is paused",async()=>{
  const source=`import {mark} from 'host';const ns=await import({toString(){return 'a'.repeat(8000)}},{get with(){mark();return {type:'json'}}});export const result=ns.default.value;`;
  const sourceResolver=()=>({id:'data',source:'{"value":7}',type:'json' as const});
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{sourceType:'module',filename:'entry',sourceResolver,modules:{host:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}}});
  await entered.promise;
  let snapshot:RunSnapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:{result:7}});}
  const modules={host:{mark:()=>{throw new Error('Repeated import hook')}}};
  expect(await run(source,{snapshot,sourceType:'module',filename:'entry',sourceResolver,modules})).toMatchObject({ok:true,returnValue:{result:7}});
  await expect(run(source,{snapshot,sourceType:'module',filename:'entry',sourceResolver,modules,budget:new Budget({dataSize:7000})}))
    .rejects.toMatchObject({code:'budgetExceeded'});
});

it("rejects unsupported import attributes after reading all getters across restore",async()=>{
  const source=`import {mark} from 'host';const log=[];let result;try{await import('data',{with:{get other(){log.push('other');mark();return 'json'},get type(){log.push('type');return 'json'}}})}catch(e){result=[e instanceof TypeError,log.join(',')]}export {result}`;
  const entered=Promise.withResolvers<void>();
  const sourceResolver=()=>{throw new Error('Unsupported attributes reached the resolver')};
  const execution=run(source,{sourceType:'module',filename:'entry',sourceResolver,modules:{host:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}}});
  await entered.promise;
  let snapshot:RunSnapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:{result:[true,'other,type']}});}
  expect(await run(source,{snapshot,sourceType:'module',filename:'entry',sourceResolver,modules:{host:{mark:()=>{throw new Error('Repeated import hook')}}}}))
    .toMatchObject({ok:true,returnValue:{result:[true,'other,type']}});
});
