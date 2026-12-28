import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
  ["getter and setter", 'let log="";const target={set a(v){log+="s"}};Object.assign(target,{get a(){log+="g";return 1}});return log;', "gs"],
  ["source Proxy", 'let log="";const source=new Proxy({a:1},{ownKeys(t){log+="k";return Reflect.ownKeys(t)}});return [Object.assign({},source).a,log];', [1,"k"]],
  ["primitive target", 'return Object.assign("x",{a:1}).a;', 1]
] as const)("retains Object.assign %s across checkpoints",async(_name,source,returnValue)=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<200;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:"steps"})}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue});
});

it.each([
  ["multiple sources, symbols and overwrite order", `
    let log="";const s=Symbol();const target={};const source={get a(){log+="a";return 1},[s]:2};
    Object.defineProperty(source,"hidden",{value:3});
    const result=Object.assign(target,null,source,undefined,{get a(){log+="b";return 4}},"hi");
    return [result===target,log,target.a,target[s],target[0],target[1],Object.hasOwn(target,"hidden")];`, [true,"ab",4,2,"h","i",false]],
  ["deleted and added source keys", `
    let log="";const source={get a(){log+="a";delete source.b;source.c=3;return 1},b:2};
    const result=Object.assign({},source);return [log,result.a,Object.hasOwn(result,"b"),Object.hasOwn(result,"c")];`, ["a",1,false,false]],
  ["partial mutation before a getter throws", `
    let log="";const target={};let caught;
    try{Object.assign(target,{get a(){log+="a";return 1},get b(){log+="b";throw 17}},{get c(){log+="c"}})}catch(e){caught=e}
    return [log,caught,target.a,Object.hasOwn(target,"b"),Object.hasOwn(target,"c")];`, ["ab",17,1,false,false]],
  ["nested target proxies and inherited setters", `
    let log="";const target=Object.create({set a(v){log+="s"+v}});
    const proxy=new Proxy(new Proxy(target,{set(t,k,v,r){log+="p";return Reflect.set(t,k,v,r)}}),{});
    const result=Object.assign(proxy,{get a(){log+="g";return 2},b:3});
    return [result===proxy,log,target.b,Object.hasOwn(target,"a")];`, [true,"gps2p",3,false]],
  ["target aliases the source", `
    let log="";let value=1;const target={get a(){log+="g";return value},set a(v){log+="s";value=v+1}};
    const result=Object.assign(target,target,target);return [result===target,log,value];`, [true,"gsgs",3]]
] as const)("preserves Object.assign %s",async(_name,source,returnValue)=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<250;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:"steps"})}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue});
});
