import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
  ["negative zero length", `const b=new ArrayBuffer(1);const c=b.transfer(-0);return [b.detached,c.byteLength];`, [true,0]],
  ["negative fractional length", `const b=new ArrayBuffer(1);const c=b.transfer(-0.5);return [b.detached,c.byteLength];`, [true,0]],
  ["coerced negative zero fixed length", `let calls=0;const b=new ArrayBuffer(1);const c=b.transferToFixedLength({valueOf(){calls++;return -0}});return [calls,b.detached,c.byteLength];`, [1,true,0]],
  ["length coercion exactly once", `let log='';const b=new ArrayBuffer(3);const c=b.transfer({valueOf(){log+='n';return 2}});return [log,b.detached,c.byteLength];`, ['n',true,2]],
  ["abrupt length coercion", `let log='',caught;const b=new ArrayBuffer(3);try{b.transfer({valueOf(){log+='n';throw 7}})}catch(e){caught=e}return [log,caught,b.detached,b.byteLength];`, ['n',7,false,3]],
  ["nested transfer during length coercion", `let log='',caught;const b=new ArrayBuffer(3);try{b.transfer({valueOf(){log+='n';b.transfer(1);return 2}})}catch(e){caught=e instanceof TypeError}return [log,caught,b.detached];`, ['n',true,true]],
  ["preserved resizable capacity", `const b=new ArrayBuffer(3,{maxByteLength:8});const c=b.transfer(5);return [b.detached,c.byteLength,c.resizable,c.maxByteLength];`, [true,5,true,8]],
  ["exact bytes and zero extension", `const a=new Uint8Array(3);a[0]=7;a[2]=9;const c=a.buffer.transfer(4);const b=new Uint8Array(c);return [a.length,b[0],b[1],b[2],b[3]];`, [0,7,0,9,0]],
  ["buffer transfer", `const b=new ArrayBuffer(3);const c=b.transfer();return [b.detached,c.byteLength];`, [true,3]],
  ["fixed buffer transfer", `const b=new ArrayBuffer(3,{maxByteLength:8});const c=b.transferToFixedLength(5);return [b.detached,c.byteLength,c.resizable];`, [true,5,false]],
  ["detachment during buffer coercion", `
    let log="",caught=false;const buffer=new ArrayBuffer(8);
    try{new Uint16Array(buffer,{valueOf(){log+="o";buffer.transfer();return 0}},{valueOf(){log+="l";return 1}})}catch(e){caught=e instanceof TypeError}
    return [log,caught];`, ["ol",true]]
] as const)("preserves %s across checkpoints",async(_name,source,returnValue)=>{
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
