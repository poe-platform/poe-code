import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
  ["Object preventExtensions identity", 'let log="";const p=new Proxy({},{get preventExtensions(){log+="g";return t=>{log+="p";return Reflect.preventExtensions(t)}}});return [Object.preventExtensions(p)===p,Object.isExtensible(p),log];', [true,false,"gp"]],
  ["preventExtensions refusal", 'let n=0;const p=new Proxy({},{preventExtensions(){n++;return false}});const result=Reflect.preventExtensions(p);try{Object.preventExtensions(p)}catch(e){return [result,e instanceof TypeError,n]}', [false,true,2]],
  ["prototype cycle", 'const a={},b={};Object.setPrototypeOf(a,b);const result=Reflect.setPrototypeOf(b,a);try{Object.setPrototypeOf(b,a)}catch(e){return [result,e instanceof TypeError,Object.getPrototypeOf(b)===Object.prototype]}', [false,true,true]],
  ["nonextensible unchanged prototype", 'const proto={};const value=Object.create(proto);Object.preventExtensions(value);return [Reflect.setPrototypeOf(value,proto),Reflect.setPrototypeOf(value,{}),Object.getPrototypeOf(value)===proto];', [true,false,true]],
  ["nested setPrototypeOf", 'let log="";const t={};const inner=new Proxy(t,{setPrototypeOf(t,p){log+="i";return Reflect.setPrototypeOf(t,p)}});const outer=new Proxy(inner,{setPrototypeOf(t,p){log+="o";return Reflect.setPrototypeOf(t,p)}});const proto={};return [Object.setPrototypeOf(outer,proto)===outer,Object.getPrototypeOf(t)===proto,log];', [true,true,"oi"]],
  ["preventExtensions", 'let n=0;const p=new Proxy({},{preventExtensions(t){n++;return Reflect.preventExtensions(t)}});return [Reflect.preventExtensions(p),Object.isExtensible(p),n];', [true,false,1]],
  ["setPrototypeOf proxy", 'let n=0;const p=new Proxy({},{setPrototypeOf(t,v){n++;return Reflect.setPrototypeOf(t,v)}});const proto={};return [Reflect.setPrototypeOf(p,proto),Reflect.getPrototypeOf(p)===proto,n];', [true,true,1]],
  ["setPrototypeOf chain", 'const a={},b={},c={};Object.setPrototypeOf(a,b);return [Reflect.setPrototypeOf(c,a),Reflect.getPrototypeOf(c)===a];', [true,true]]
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
