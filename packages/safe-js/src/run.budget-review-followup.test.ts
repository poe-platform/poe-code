import {expect, it} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name:"chained thenable",source:"let gets=0,calls=0;const inner={get then(){gets++;return resolve=>{calls++;resolve(77);};}};const outer={then(resolve){resolve(inner);}};return [await Promise.resolve(outer),gets,calls];",expected:[77,1,1]},
  {name:"nested get invariant",source:"let calls=0,descriptors=0;const target=new Proxy({x:1},{getOwnPropertyDescriptor(){descriptors++;return {value:1,writable:true,configurable:true};}});const outer=new Proxy(target,{get(){calls++;return 7;}});return [Reflect.get(outer,'x'),calls,descriptors];",expected:[7,1,1]},
  {name:"nested has invariant",source:"let calls=0,descriptors=0;const target=new Proxy({x:1},{getOwnPropertyDescriptor(){descriptors++;return {value:1,writable:true,configurable:true};}});const outer=new Proxy(target,{has(){calls++;return false;}});return [Reflect.has(outer,'x'),calls,descriptors];",expected:[false,1,1]},
  {name:"nested set invariant",source:"let calls=0,descriptors=0;const target=new Proxy({x:1},{getOwnPropertyDescriptor(){descriptors++;return {value:1,writable:true,configurable:true};}});const outer=new Proxy(target,{set(){calls++;return true;}});return [Reflect.set(outer,'x',7),calls,descriptors];",expected:[true,1,1]},
  {name:"proxy receiver",source:"let calls=0;const receiver=new Proxy({},{defineProperty(){calls++;return true;}});return [Reflect.set({},'x',7,receiver),calls];",expected:[true,1]},
  {name:"array push",source:"const values=[];values.push(7);return values[0];",expected:7},
  {name:"error construction",source:"return new Error('boom').message;",expected:"boom"}
])("retains $name across one-step slices", async({source,expected})=>{
  let snapshot: RunSnapshot|undefined, result;
  for(let slice=0;slice<65;slice++){
    const pending=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await pending;break;}catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(pending,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});
