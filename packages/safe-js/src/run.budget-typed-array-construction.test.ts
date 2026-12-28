import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
  ["array input", "return new Uint8Array([4])[0];"],
  ["array-like input", "return new Uint8Array({0:4,length:1})[0];"],
  ["iterable input", "return new Uint8Array({*[Symbol.iterator](){yield 4}})[0];"]
])("retains typed-array construction from %s",async(_name,source)=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue:4});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<200;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:"steps"})}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:4});
});

it.each([
  ["iterator result accessors", `
    let log='';const input={[Symbol.iterator](){let index=0;return {next(){index++;return {get done(){log+='d'+index;return index>1},get value(){log+='v'+index;return 42}}}}}};
    const a=new Uint8Array(input);return [log,a[0],a.length];`, ['d1v1d2',42,1]],
  ["proxy iterator results", `
    let log='';const input={[Symbol.iterator](){let index=0;return {next(){index++;return new Proxy({done:index>1,value:42},{get(t,k,r){log+=k+',';return Reflect.get(t,k,r)}})}}}};
    const a=new Uint8Array(input);return [log,a[0],a.length];`, ['done,value,done,',42,1]],
  ["iterable collection before element conversion", `
    let log="";function* values(){log+="a";yield {valueOf(){log+="x";return 1}};log+="b";yield {valueOf(){log+="y";return 2}};log+="c"}
    const a=new Uint8Array(values());return [log,a[0],a[1]];`, ["abcxy",1,2]],
  ["array-like length and element conversion", `
    let log="";const a=new Uint8Array({get length(){log+="L";return {valueOf(){log+="l";return 2}}},get 0(){log+="0";return {valueOf(){log+="x";return 1}}},get 1(){log+="1";return {valueOf(){log+="y";return 2}}}});
    return [log,a[0],a[1]];`, ["Ll0x1y",1,2]],
  ["newTarget prototype identity", `
    let log="";function Target(){}const next=new Proxy(Target,{get(t,k,r){if(k==="prototype")log+="p";return Reflect.get(t,k,r)}});
    const a=Reflect.construct(Uint8Array,[[4]],next);return [log,a[0],Object.getPrototypeOf(a)===Target.prototype];`, ["p",4,true]],
  ["negative zero offset before length conversion", `
    let calls=0;const buffer=new ArrayBuffer(3);const a=new Uint8Array(buffer,-0.5,{valueOf(){calls++;return 1}});return [calls,a.byteOffset,a.length];`, [1,0,1]],
  ["negative zero length before prototype installation", `
    function Target(){}Object.setPrototypeOf(Target.prototype,Uint8Array.prototype);const buffer=new ArrayBuffer(3);
    const a=Reflect.construct(Uint8Array,[buffer,0,-0],Target);return [a.length,Object.getPrototypeOf(a)===Target.prototype];`, [0,true]],
  ["buffer offset and length conversion", `
    let log="";const buffer=new ArrayBuffer(8);const a=new Uint16Array(buffer,{valueOf(){log+="o";return 2}},{valueOf(){log+="l";return 2}});
    return [log,a.buffer===buffer,a.byteOffset,a.length];`, ["ol",true,2,2]],
  ["BigInt element conversion", `
    let log="";const a=new BigInt64Array([{[Symbol.toPrimitive](hint){log+=hint;return 4n}}]);return [log,a[0]===4n];`, ["number",true]],
  ["nested construction during an input read", `
    let log="";const a=new Uint8Array({length:1,get 0(){log+="g";const inner=new Uint8Array([7]);log+=inner[0];return 2}});
    return [log,a[0]];`, ["g7",2]],
  ["abrupt element conversion after iterable collection", `
    let log="",caught;function* values(){log+="a";yield {valueOf(){log+="x";throw 9}};log+="b";yield {valueOf(){log+="y";return 2}};log+="c"}
    try{new Uint8Array(values())}catch(e){caught=e}return [log,caught];`, ["abcx",9]],
  ["Float16 copy conversion", `
    const source=new Float32Array(2);source[0]=1.5;source[1]=2.25;
    const a=new Float16Array(source);return [a[0],a[1]];`, [1.5,2.25]]
] as const)("preserves typed-array %s across checkpoints",async(_name,source,returnValue)=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<250;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:"steps"})}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue});
});


it.each(["Float32Array","Float64Array","Uint8ClampedArray","BigUint64Array","Float16Array"])("restores the %s constructor identity",async name=>{
  const value=name==="BigUint64Array"?"4n":"4";
  const source=`const a=new ${name}([${value}]);return [a[0]===${value},Object.getPrototypeOf(a)===${name}.prototype];`;
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:"steps"})}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:[true,true]});
});
