import {expect,it} from "vitest";
import {run} from "../index.js";

it.each(["new ArrayBuffer(1)","new SharedArrayBuffer(1)","new DataView(new ArrayBuffer(1))"])("retains accessors on %s during array allocation",async expression=>{
  const source=`let calls=0;const value=${expression};const get=()=>{calls++;return 7};const key=Symbol('key');Object.defineProperty(value,key,{get});const a=Array.from([value]);return [a[0]===value,calls,Object.getOwnPropertyDescriptor(a[0],key).get===get];`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:[true,0,true]});
});
