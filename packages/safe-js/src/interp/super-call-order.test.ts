import {expect, it} from "vitest";
import {run} from "../index.js";

it.each([
  ["null", 1],
  ["Other", 1],
  ["Math.sin", 1],
])("captures the super constructor before arguments change it to %s", async (parent, expected) => {
  expect(await run(`class B{constructor(){this.value=1}}
    class Other{constructor(){this.value=2}}
    class D extends B{constructor(){super(Object.setPrototypeOf(D,${parent}))}}
    try{return new D().value}catch(e){return e.name}`)).toMatchObject({ok:true,returnValue:expected});
});

it.each(["null", "Math.sin", "{}"])("checks the captured %s parent after argument evaluation", async parent => {
  expect(await run(`const events=[];class B{}class D extends B{
    constructor(){super((events.push('argument'),Object.setPrototypeOf(D,B)))}}
    Object.setPrototypeOf(D,${parent});
    try{new D();events.push('constructed')}catch(e){events.push(e.name)}
    return events`)).toMatchObject({ok:true,returnValue:["argument","TypeError"]});
});

it("preserves argument errors before checking the captured parent's constructibility", async () => {
  expect(await run(`const marker={};function argument(){throw marker}
    class D extends null{constructor(){super(argument())}}
    try{new D()}catch(e){return e===marker}`)).toMatchObject({ok:true,returnValue:true});
});
