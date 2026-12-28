import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
  ["ordinary prototype",`const parent={x:7};const value={__proto__:parent};return value.x;`,7],
  ["prototype initializer effects",`let calls=0;const parent={x:7};const value={__proto__:(calls++,parent)};return [value.x,calls];`,[7,1]],
  ["nested prototype literal",`let calls=0;const value={__proto__:{__proto__:{x:(calls++,7)}}};return [value.x,calls];`,[7,1]],
  ["quoted prototype key", `let calls=0;const parent={x:7};const value={"__proto__":(calls++,parent),y:8};return [value.x,value.y,calls];`, [7,8,1]],
  ["function prototype", `let calls=0;const value={__proto__:(calls++,function(){})};return [typeof Object.getPrototypeOf(value),Object.getPrototypeOf(value).name,calls];`, ["function","",1]],
  ["null prototype", `const value={__proto__:null,x:7};return [Object.getPrototypeOf(value),value.x];`, [null,7]],
  ["ignored primitive prototype", `let calls=0;const value={__proto__:(calls++,7)};return [Object.getPrototypeOf(value)===Object.prototype,Object.hasOwn(value,"__proto__"),calls];`, [true,false,1]],
  ["computed ordinary property", `const parent={x:7};const value={["__proto__"]:parent};return [Object.getPrototypeOf(value)===Object.prototype,value.__proto__.x];`, [true,7]],
  ["shorthand ordinary property", `const __proto__=7;const value={__proto__};return [Object.getPrototypeOf(value)===Object.prototype,value.__proto__];`, [true,7]],
  ["accessor ordinary property", `const value={get __proto__(){return 7}};return [Object.getPrototypeOf(value)===Object.prototype,value.__proto__];`, [true,7]],
  ["method ordinary property", `const value={__proto__(){return 7}};return [Object.getPrototypeOf(value)===Object.prototype,value.__proto__()];`, [true,7]],
  ["synchronous function prototype literal", `let calls=0;function make(){return {__proto__:(calls++,{x:7})}}const value=make();return [value.x,calls];`, [7,1]],
  ["awaited prototype initializer", `let calls=0;const value={__proto__:await Promise.resolve((calls++,{x:7}))};return [value.x,calls];`, [7,1]]
])("retains %s initialization across one-step checkpoints",async(_name,source,returnValue)=>{
  expect(await run(source as string)).toMatchObject({ok:true,returnValue});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<140;slice++){
    const task=run(source as string,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:"steps"})}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue});
});
