import {expect, it} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

const asyncIterator = `let factoryCalls=0,nexts=0;const out=[];
  const it={[Symbol.asyncIterator](){factoryCalls++;return {next(){nexts++;
    if(nexts>2)return Promise.resolve({value:undefined,done:true});
    return {then(resolve){resolve({value:nexts*5,done:false});}};}};}};
  for await(const x of it)out[out.length]=x;return [out,factoryCalls,nexts];`;

it.each([33,34,35,36,37,38,39,40,41,42])("retains the delivered async iterator result at step %i", async steps => {
  const execution=run(asyncIterator,{budget:new Budget({maxSteps:steps})});
  await expect(execution).rejects.toMatchObject({code:"budgetExceeded",budget:"steps"});
  const snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  expect(await run(asyncIterator,{snapshot})).toMatchObject({ok:true,returnValue:[[5,10],1,3]});
});

it.each([
  {name:"async iterator thenable result",source:asyncIterator,expected:[[5,10],1,3]},
  {name:"reaction returning a promise",source:"return await Promise.resolve(1).then(v=>Promise.resolve(v+41));",expected:42},
  {name:"adopting a promise",source:"const p=Promise.resolve(42);return await new Promise(resolve=>resolve(p));",expected:42},
  {name:"one-step rejected adoption",steps:1,source:"try{await Promise.resolve(1).then(()=>Promise.reject('no'));}catch(error){return error;}",expected:"no"},
  {name:"catch getter",source:"let gets=0;const p=Promise.resolve(1);Object.defineProperty(p,'then',{get(){gets++;return Promise.prototype.then;}});const q=p.catch(()=>{});return [await q,gets];",expected:[1,1]},
  {name:"catch method",source:"let x=0;const p=Promise.resolve(1);p.then(()=>{x++;});p.catch(()=>{});await p;return x;",expected:1}
].map(test=>({...test,steps:test.steps??2})))("retains $name across $steps-step slices",async({source,expected,steps})=>{
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<80;slice++){
    const execution=run(source,{snapshot,budget:new Budget({maxSteps:steps})});
    try{result=await execution;break;}catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});
