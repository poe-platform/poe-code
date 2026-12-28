import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
  ["seal", "", false, "pkw", true],
  ["freeze", "", false, "pkdw", false],
  ["isSealed", "Object.seal(target);", true, "ikd", true],
  ["isFrozen", "Object.freeze(target);", true, "ikd", false]
] as const)("retains Object.%s across one-step checkpoints",async(method,prepare,query,log,writable)=>{
  const source=`let log="";const target={x:1};${prepare}
    const p=new Proxy(target,{
      isExtensible(t){log+="i";return Reflect.isExtensible(t)},
      preventExtensions(t){log+="p";return Reflect.preventExtensions(t)},
      ownKeys(t){log+="k";return Reflect.ownKeys(t)},
      getOwnPropertyDescriptor(t,k){log+="d";return Reflect.getOwnPropertyDescriptor(t,k)},
      defineProperty(t,k,d){log+="w";return Reflect.defineProperty(t,k,d)}
    });
    const result=Object.${method}(p);const descriptor=Object.getOwnPropertyDescriptor(target,"x");
    return [${query ? "result" : "result===p"},log,Object.isExtensible(target),descriptor.configurable,descriptor.writable];`;
  const expected={ok:true,returnValue:[true,log,false,false,writable]};
  expect(await run(source)).toMatchObject(expected);
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<250;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:"steps"})}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each([
  ["mixed descriptors and symbol keys", `
    let log="";const s=Symbol();const getter=()=>3;
    const target={a:1,get b(){return 2},[s]:3};
    Object.defineProperty(target,"b",{get:getter,configurable:true});
    const p=new Proxy(target,{
      get ownKeys(){log+="K";return t=>Reflect.ownKeys(t)},
      getOwnPropertyDescriptor(t,k){log+=k===s?"S":k;return Reflect.getOwnPropertyDescriptor(t,k)},
      defineProperty(t,k,d){log+="w";return Reflect.defineProperty(t,k,d)}
    });Object.freeze(p);
    const d=Object.getOwnPropertyDescriptor(target,"b");
    return [log,Object.isFrozen(target),d.get===getter,"writable" in d];`, ["KawbwSw",true,true,false]],
  ["a key removed by a descriptor trap", `
    let log="";const target={a:1,b:2};
    Object.freeze(new Proxy(target,{
      getOwnPropertyDescriptor(t,k){log+=k;if(k==="a")delete t.b;return Reflect.getOwnPropertyDescriptor(t,k)},
      defineProperty(t,k,d){log+="w";return Reflect.defineProperty(t,k,d)}
    }));return [log,Object.isFrozen(target),Object.hasOwn(target,"b")];`, ["awb",true,false]],
  ["partial mutation before a refused definition", `
    let log="";const target={a:1,b:2};let caught=false;
    try{Object.freeze(new Proxy(target,{
      defineProperty(t,k,d){log+=k;return k==="a"&&Reflect.defineProperty(t,k,d)}
    }))}catch(e){caught=e instanceof TypeError}
    return [log,caught,Object.isExtensible(target),Object.getOwnPropertyDescriptor(target,"a").writable,Object.getOwnPropertyDescriptor(target,"b").writable];`, ["ab",true,false,false,true]],
  ["nested forwarding proxies", `
    let log="";const target={a:1};
    const inner=new Proxy(target,{get defineProperty(){log+="D";return (t,k,d)=>Reflect.defineProperty(t,k,d)}});
    Object.seal(new Proxy(inner,{}));return [log,Object.isSealed(target),target.a];`, ["D",true,1]],
  ["query short circuits", `
    let log="";const a=Object.isFrozen(new Proxy({}, {isExtensible(){log+="i";return true},ownKeys(){throw 1}}));
    const target=Object.preventExtensions({a:1,b:2});
    const b=Object.isSealed(new Proxy(target,{getOwnPropertyDescriptor(t,k){log+=k;return Reflect.getOwnPropertyDescriptor(t,k)}}));
    Object.seal(target);
    const c=Object.isFrozen(new Proxy(target,{getOwnPropertyDescriptor(t,k){log+=k;return Reflect.getOwnPropertyDescriptor(t,k)}}));
    return [log,a,b,c];`, ["iaa",false,false,false]],
  ["typed array seal and freeze", `
    const target=new Uint8Array(1);target[0]=4;let sealed=false,frozen=false;
    try{Object.seal(target)}catch(e){sealed=e instanceof TypeError}
    try{Object.freeze(target)}catch(e){frozen=e instanceof TypeError}
    return [sealed,frozen,Object.isExtensible(target),Object.isSealed(target),Object.isFrozen(target),target[0],Object.isFrozen(Object.freeze(new Uint8Array(0)))];`, [true,true,false,false,false,4,true]]
] as const)("preserves integrity semantics for %s",async(_name,source,returnValue)=>{
  const expected={ok:true,returnValue};
  expect(await run(source)).toMatchObject(expected);
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<500;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:"steps"})}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});
