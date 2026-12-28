import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
  ["Object aliases", 'let n=0;const p=new Proxy({},{getOwnPropertyDescriptor(){n++;return {value:7,configurable:true}},isExtensible(){n++;return true},getPrototypeOf(){n++;return null}});return [Object.getOwnPropertyDescriptor(p,"x").value,Object.isExtensible(p),Object.getPrototypeOf(p),n];', [7,true,null,3]],
  ["symbol key conversion", 'let log="";const s=Symbol();const key={[Symbol.toPrimitive](){log+="k";return s}};const p=new Proxy({},{getOwnPropertyDescriptor(t,k){log+=k===s?"d":"bad";return {get enumerable(){log+="e";return true},configurable:true,value:7}}});return [Object.hasOwn(p,key),log];', [true,"kde"]],
  ["throwing descriptor getter", 'let log="";const error={};const p=new Proxy({},{getOwnPropertyDescriptor(){log+="d";return {get enumerable(){log+="e";throw error}}}});try{Reflect.getOwnPropertyDescriptor(p,"x")}catch(e){return [e===error,log]}', [true,"de"]],
  ["extensibility invariant", 'let n=0;const t=Object.preventExtensions({});const p=new Proxy(t,{isExtensible(){n++;return true}});try{Reflect.isExtensible(p)}catch(e){return [e instanceof TypeError,n]}', [true,1]],
  ["prototype invariant", 'let n=0;const t=Object.preventExtensions({});const p=new Proxy(t,{getPrototypeOf(){n++;return null}});try{Object.getPrototypeOf(p)}catch(e){return [e instanceof TypeError,n]}', [true,1]],
  ["delete key and mutation", 'let log="";const t={x:1};const key={toString(){log+="k";return "x"}};const p=new Proxy(t,{deleteProperty(t,k){log+="d";return Reflect.deleteProperty(t,k)}});return [Reflect.deleteProperty(p,key),t.x,log];', [true,undefined,"kd"]],
  ["nested prototype identity", 'let log="";const proto={};const inner=new Proxy({},{getPrototypeOf(){log+="i";return proto}});const outer=new Proxy(inner,{getPrototypeOf(t){log+="o";return Reflect.getPrototypeOf(t)}});return [Reflect.getPrototypeOf(outer)===proto,log];', [true,"oi"]],
  ["hasOwn", 'let n=0;const p=new Proxy({x:1},{getOwnPropertyDescriptor(t,k){n++;return {value:1,configurable:true}}});return [Object.hasOwn(p,"x"),n];', [true,1]],
  ["getOwnPropertyDescriptor", 'let n=0;const p=new Proxy({x:1},{getOwnPropertyDescriptor(t,k){n++;return {value:1,configurable:true}}});return [Reflect.getOwnPropertyDescriptor(p,"x").value,n];', [1,1]],
  ["isExtensible", 'let n=0;const p=new Proxy({},{isExtensible(){n++;return true}});return [Reflect.isExtensible(p),n];', [true,1]],
  ["getPrototypeOf", 'let n=0;const p=new Proxy({},{getPrototypeOf(){n++;return null}});return [Reflect.getPrototypeOf(p),n];', [null,1]],
  ["deleteProperty", 'let n=0;const p=new Proxy({x:1},{deleteProperty(){n++;return true}});return [Reflect.deleteProperty(p,"x"),n];', [true,1]]
] as const)("retains %s across one-step checkpoints",async(_label,source,expected)=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue:expected});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<150;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:"steps"})}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});
