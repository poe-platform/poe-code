import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";
import {interpret} from "./interp/interpreter.js";
import {parse} from "./parse.js";
import {setSandboxPrototype} from "./interp/object-model.js";

it.each([
  ['inherited typed array', `const value=Object.create(new Uint8Array(2));return value.missing;`],
  ['inherited map', `const value=Object.create(new Map());return value.missing;`],
  ['deep object', `const value=Object.create(Object.create(Object.create(Object.create(null))));return value.missing;`],
  ['object', `const value=Object.create(Object.create(null));return value.missing;`],
  ['array', `const value=[];return value.missing;`],
  ['buffer', `const value=new ArrayBuffer(2);return value.missing;`],
  ['shared buffer', `const value=new SharedArrayBuffer(2);return value.missing;`],
  ['view', `const value=new DataView(new ArrayBuffer(2));return value.missing;`],
  ['custom buffer prototype', `const value=new ArrayBuffer(2);Object.setPrototypeOf(value,Object.create(Object.create(null)));return value.byteLength;`]
])('finishes missing property lookup on %s across one-step checkpoints',async(_name,source)=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue:undefined});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<60;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:undefined});
});

it.each([
  [`const parent={get x(){return this.own}};const value=Object.create(parent);value.own=7;return value.x;`,7],
  [`let calls=0;const parent=new Proxy({},{get(){calls++;return undefined}});const value=Object.create(parent);return [value.missing,calls];`,[undefined,1]],
  [`const value=Object.create([1,2]);return value.join('-');`,'1-2'],
  [`const value=Object.create(Object.setPrototypeOf([],null));return value.join;`,undefined]
])('preserves inherited lookup behavior across checkpoints: %s',async(source,returnValue)=>{
  expect(await run(source as string)).toMatchObject({ok:true,returnValue});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<120;slice++){
    const task=run(source as string,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue});
});

it('preserves raw SDK own properties with a custom host prototype',async()=>{
  const value=Object.create(Object.create(null));value.own=7;
  expect(await interpret(parse('return value.own'),{bindings:{value}})).toMatchObject({ok:true,returnValue:7});
});
it('preserves raw SDK inherited array methods without realm intrinsics',async()=>{
  const budget=new Budget();const value=Object.create(null);setSandboxPrototype(value,[1,2],budget);
  expect(await interpret(parse('return value.join("-")'),{bindings:{value},budget})).toMatchObject({ok:true,returnValue:'1-2'});
});
