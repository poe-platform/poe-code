import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
  ["null prototype", `const value={};value.__proto__=null;return Object.getPrototypeOf(value);`, null],
  ["refused proxy setter", `let calls=0,caught=false;const value=new Proxy({},{setPrototypeOf(){calls++;return false}});try{value.__proto__={}}catch(e){caught=e instanceof TypeError}return [calls,caught];`, [1,true]],
  ["nested proxy getter", `let calls=0;const parent={};const value=new Proxy(new Proxy({},{getPrototypeOf(){calls++;return parent}}),{});const get=Object.getOwnPropertyDescriptor(Object.prototype,'__proto__').get;return [get.call(value)===parent,calls];`, [true,1]],
  ["ignored primitive parent", `let calls=0;const value=new Proxy({},{setPrototypeOf(){calls++;return false}});value.__proto__=7;return calls;`, 0],
  ["ordinary setter", `const parent={};Object.setPrototypeOf(parent,{x:7});const value={};value.__proto__=parent;return [value.x,Object.getPrototypeOf(value)===parent];`, [7,true]],
  ["setter through assignment", `const parent={};Object.setPrototypeOf(parent,{x:7});const value={};Object.assign(value,{['__proto__']:parent});return [value.x,Object.getPrototypeOf(value)===parent];`, [7,true]],
  ["proxy setter", `let calls=0;const parent={x:7};const value=new Proxy({},{setPrototypeOf(t,p){calls++;return Reflect.setPrototypeOf(t,p)}});value.__proto__=parent;return [value.x,calls];`, [7,1]],
  ["proxy getter", `let calls=0;const parent={x:7};const value=new Proxy({},{getPrototypeOf(){calls++;return parent}});return [value.__proto__===parent,calls];`, [true,1]]
])("retains legacy prototype %s across one-step checkpoints",async(_name,source,returnValue)=>{
  expect(await run(source as string)).toMatchObject({ok:true,returnValue});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<180;slice++){
    const task=run(source as string,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:"steps"})}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue});
});
