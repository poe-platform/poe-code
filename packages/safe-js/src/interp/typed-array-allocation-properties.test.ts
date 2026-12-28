import {expect,it} from "vitest";
import {run} from "../index.js";
import {Budget} from "./budget.js";
import {allocateProducedSandboxValue} from "./values.js";

it.each(["Array.from([value])","Array.of(value)"])("retains typed-array symbol hooks through %s",async expression=>{
  const source=`let calls=0;const value=new Int8Array(1);value[Symbol.toPrimitive]=()=>{calls++;throw 9};const values=${expression};let caught;try{new Float64Array(values)}catch(e){caught=e}return [values[0]===value,calls,caught];`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:[true,1,9]});
});

it("retains typed-array accessors without invoking them during allocation",async()=>{
  expect(await run(`let reads=0;const value=new Int8Array(1);const get=()=>{reads++;return 7};Object.defineProperty(value,'extra',{get});const values=Array.from([value]);return [reads,values[0]===value,Object.getOwnPropertyDescriptor(values[0],'extra').get===get];`))
    .toMatchObject({ok:true,returnValue:[0,true,true]});
});

it("charges symbol names on retained typed-array properties",()=>{
  const value=new Uint8Array(1);Object.defineProperty(value,Symbol("long"),{value:7});
  expect(()=>allocateProducedSandboxValue(value,new Budget({stringLength:3}))).toThrow(expect.objectContaining({budget:"stringLength"}));
});
