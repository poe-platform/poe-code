import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
  ["values", `let calls=0;const result=Object.values({get x(){calls++;return 7}});return [result,calls]`, [[7],1]],
  ["entries", `let calls=0;const result=Object.entries({get x(){calls++;return 7}});return [result,calls]`, [[["x",7]],1]],
  ["proxy keys", `let log="";const result=Object.keys(new Proxy({x:7},{ownKeys(){log+="k";return ["x"]},getOwnPropertyDescriptor(){log+="d";return {enumerable:true,configurable:true}}}));return [result,log]`, [["x"],"kd"]],
  ["values with mutation", `let log="";const o={get x(){log+="x";delete o.y;return 1},y:2,get z(){log+="z";return 3}};return [Object.values(o),log]`, [[1,3],"xz"]],
  ["entries throwing getter", `let calls=0;const marker={};try{Object.entries({get x(){calls++;throw marker}})}catch(e){return [e===marker,calls]}`, [true,1]],
  ["values proxy", `let log="";const o=new Proxy({x:7},{ownKeys(){log+="k";return ["x"]},getOwnPropertyDescriptor(){log+="d";return {enumerable:true,configurable:true}},get(){log+="v";return 7}});return [Object.values(o),log]`, [[7],"kdv"]],
  ["entries keys", `const s=Symbol();const o={2:"b",1:"a",x:"c",[s]:"ignored"};Object.defineProperty(o,"hidden",{value:7});return Object.entries(o)`, [["1","a"],["2","b"],["x","c"]]]

] as const)("retains Object.%s enumeration across one-step budgets",async(_label,source,expected)=>{
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<150;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:"steps"})}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});
