import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "../index.js";

it.each(["1", '"text"', "true", "1n", 'Symbol("value")'])("coerces destructuring keys and respects strictness on %s", async primitive => {
  for (const strict of [false, true]) for (const assignment of ["[value[key]]=[7]", "({x:value[key]}={x:7})"]) {
    const body = `${strict ? '"use strict";' : ''}const value=${primitive};const events=[];
      const key={toString(){events.push("key");return "x"}};let error;
      try{${assignment}}catch(e){error=e.name}return [events,error];`;
    expect(await run(`return Function(${JSON.stringify(body)})()`))
      .toMatchObject({ok: true, returnValue: [["key"], strict ? "TypeError" : undefined]});
  }
});

it.each([
  ["Number", "1"], ["String", '"text"'], ["Boolean", "true"], ["BigInt", "1n"], ["Symbol", 'Symbol("value")']
])("calls inherited setters with the %s primitive receiver", async (constructor, primitive) => {
  for (const assignment of ["value.x=7", "[value.x]=[7]", "({x:value.x}={x:7})"]) {
    const source = `const value=${primitive};let receiver;let assigned;
      Object.defineProperty(${constructor}.prototype,"x",{set(v){receiver=this;assigned=v},configurable:true});
      ${assignment};return [receiver===value,assigned];`;
    expect(await run(source)).toMatchObject({ok: true, returnValue: [true,7]});
  }
});

it.each(["super[key]=7", "super[key]+=7", "super[key]&&=7", "super[key]||=7", "super[key]??=7", "[super[key]]=[7]", "({x:super[key]}={x:7})"])("coerces the key before rejecting a null super base: %s", async assignment => {
  const source = `const events=[];const key={toString(){events.push("key");return "x"}};
    const obj={m(){try{${assignment}}catch(e){return [events,e.name]}}};
    Object.setPrototypeOf(obj,null);return obj.m();`;
  expect(await run(source)).toMatchObject({ok: true, returnValue: [["key"],"TypeError"]});
});

it("keeps null ordinary property bases ahead of key conversion", async () => {
  const source = `const events=[];const key={toString(){events.push("key");return "x"}};
    try{[null[key]]=[7]}catch(e){return [events,e.name]}`;
  expect(await run(source)).toMatchObject({ok: true, returnValue: [[],"TypeError"]});
});

it("does not invoke inherited setters for string indices or length", async () => {
  const source = `const events=[];Object.defineProperty(String.prototype,"0",{set(v){events.push(v)}});
    Object.setPrototypeOf(String.prototype,{set length(v){events.push(v)}});
    for(const key of ["0","length"]){try{["abc"[key]]=[7]}catch(e){events.push(e.name)}}return events;`;
  expect(await run(source)).toMatchObject({ok: true, returnValue: ["TypeError","TypeError"]});
});

it("propagates setter exceptions and closes the destructuring iterator", async () => {
  const source = `const events=[];const reason={};Object.defineProperty(Number.prototype,"x",{set(v){events.push(v);throw reason}});
    function* values(){try{yield 7}finally{events.push("close")}}try{[(1).x]=values()}catch(e){return [events,e===reason]}`;
  expect(await run(source)).toMatchObject({ok: true, returnValue: [[7,"close"],true]});
});

it("passes the primitive receiver to a prototype Proxy set trap", async () => {
  const source = `const events=[];Object.setPrototypeOf(Number.prototype,new Proxy({},
    {set(target,key,value,receiver){events.push([key,value,receiver===1]);return true}}));
    [(1).x]=[7];return events;`;
  expect(await run(source)).toMatchObject({ok: true, returnValue: [["x",7,true]]});
});

it.each(["(1)", "super"])("preserves key coercion exceptions for %s", async base => {
  const source = `const reason={};const key={toString(){throw reason}};
    const obj={m(){try{[${base}[key]]=[7]}catch(e){return e===reason}}};
    Object.setPrototypeOf(obj,null);return obj.m();`;
  expect(await run(source)).toMatchObject({ok: true, returnValue: true});
});

it.each([
  ["primitive setter", 'let result;Object.defineProperty(Number.prototype,"x",{set(v){result=[this===1,v]}});[(1).x=await wait()]=[];return result;', [true,7]],
  ["null super", 'const events=[];const key={toString(){events.push("key");return "x"}};const obj={async m(){try{[super[key]=await wait()]=[]}catch(e){return [events,e.name]}}};Object.setPrototypeOf(obj,null);return await obj.m();', [["key"],"TypeError"]]
])("preserves %s assignment across repeated checkpoints", async (_name, source, expected) => {
  let snapshot;
  for(let cycle=0;cycle<3;cycle++) {
    let finish!: (value: number) => void;
    let entered!: () => void;
    const ready=new Promise<void>(resolve=>{entered=resolve;});
    const running=run(source as string,{snapshot,bindings:{wait:declareHostOperation(
      ()=>new Promise<number>(resolve=>{finish=resolve;entered();}),"re-issue")}});
    await Promise.race([ready,running]);
    try{snapshot=JSON.parse(await dump(running));}finally{finish(7);}
    expect(await running).toMatchObject({ok:true,returnValue:expected});
  }
});
