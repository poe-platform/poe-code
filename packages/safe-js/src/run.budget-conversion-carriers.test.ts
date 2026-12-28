import {expect, it} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name:"unary conversion",source:"let calls=0;const v={valueOf(){calls++;return 42;}};return [+v,calls];",expected:[42,1],steps:1},
  {name:"binary conversion",source:"let calls=0;const v={toString(){calls++;return 'a';}};return [v+'b',calls];",expected:["ab",1],steps:1},
  {name:"sync function conversion",source:"let calls=0;function f(){const v={valueOf(){calls++;return 42;}};return +v;}return [f(),calls];",expected:[42,1],steps:1},
  {name:"async function conversion",source:"let calls=0;async function f(){const v={valueOf(){calls++;return 42;}};return +v;}return [await f(),calls];",expected:[42,1],steps:1},
  {name:"update conversion",source:"let calls=0;let v={valueOf(){calls++;return 41;}};const old=v++;return [old,v,calls];",expected:[41,42,1],steps:1},
  {name:"compound conversion",source:"let calls=0;let v={valueOf(){calls++;return 41;}};v+=1;return [v,calls];",expected:[42,1],steps:1},
  {name:"member compound conversion",source:"let calls=0;const box={v:{valueOf(){calls++;return 41;}}};box.v+=1;return [box.v,calls];",expected:[42,1],steps:1},
  {name:"member update conversion",source:"let calls=0;const box={v:{valueOf(){calls++;return 41;}}};const old=box.v++;return [old,box.v,calls];",expected:[41,42,1],steps:1},
  {name:"Date conversion",source:"const d=new Date(0);return d+'';",expected:"Thu Jan 01 1970 00:00:00 GMT+0000 (Coordinated Universal Time)",steps:1},
  {name:"String conversion",source:"let calls=0;const v={toString(){calls++;return 'a';}};return [String(v),calls];",expected:["a",1],steps:1},
  {name:"boxed String conversion",source:"let calls=0;const v={toString(){calls++;return 'a';}};return [new String(v).valueOf(),calls];",expected:["a",1],steps:1},
  {name:"Number conversion",source:"let calls=0;const v={valueOf(){calls++;return 42;}};return [Number(v),calls];",expected:[42,1],steps:1},
  {name:"boxed Number conversion",source:"let calls=0;const v={valueOf(){calls++;return 42;}};return [new Number(v).valueOf(),calls];",expected:[42,1],steps:1},
  {name:"String subclass",source:"let calls=0;const value={toString(){calls++;return 'a';}};class C extends String{}const box=new C(value);return [box.valueOf(),Object.getPrototypeOf(box)===C.prototype,calls];",expected:["a",true,1],steps:1},
  {name:"Number subclass",source:"let calls=0;const value={valueOf(){calls++;return 42;}};class C extends Number{}const box=new C(value);return [box.valueOf(),Object.getPrototypeOf(box)===C.prototype,calls];",expected:[42,true,1],steps:1},
  {name:"proxy conversion",source:"let gets=0;const base={get [Symbol.toPrimitive](){gets++;return ()=> 'ok';}};const p=new Proxy(Object.create(Object.create(base)),{});return [[p].join(),gets];",expected:["ok",1],steps:1}
])("retains $name across $steps-step slices",async({source,expected,steps})=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue:expected});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:steps})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});
