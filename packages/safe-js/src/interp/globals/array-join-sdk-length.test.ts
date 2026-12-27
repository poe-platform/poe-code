import {expect,it} from "vitest";
import {run} from "../../run.js";
import {isSandboxClosure} from "../values.js";

it.each(['Object.assign(Object.create({length:2}),{0:"a",1:"b"})','"ab"'])
("uses inherited and boxed lengths for a direct SDK Array join: %s",async receiver=>{
  const values=(await run(`return [Array.prototype.join,${receiver}]`)).returnValue;
  if(!Array.isArray(values)||!isSandboxClosure(values[0]))throw new Error("Missing join method");
  expect(await values[0].call(['|'],{stack:[],thisValue:values[1]})).toBe('a|b');
});
