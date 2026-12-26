import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "../index.js";

it.each([
  ['return super[(change(),"x")]', ["key","after:get"], 2],
  ['super[(change(),"x")]=7', ["key","after:set",7], undefined],
  ['[super[(change(),"x")]]=[7]', ["key","after:set",7], undefined],
  ['({x:super[(change(),"x")]}={x:7})', ["key","after:set",7], undefined],
  ['return super[(change(),"x")]++', ["key","after:get","after:set",3], 2],
  ['return super[(change(),"f")]()', ["key","after:call",true], "after"],
  ['return super[(change(),"f")]`tag`', ["key","after:call",true], "after"]
])("reads the super base after its key expression: %s", async (statement, events, value) => {
  const source=`const events=[];const before={get x(){events.push("before:get");return 1},set x(v){events.push("before:set",v)},f(){events.push("before:call");return "before"}};
    const after={get x(){events.push("after:get");return 2},set x(v){events.push("after:set",v)},f(){events.push("after:call",this===obj);return "after"}};
    const obj={m(){${statement}}};function change(){events.push("key");Object.setPrototypeOf(obj,after)}
    Object.setPrototypeOf(obj,before);const value=obj.m();return [events,value];`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:[events,value]});
});

it.each(["super[key]", "super[key]++", "++super[key]", "super[key]()", "super[key]`tag`"])("coerces null-super keys before failing: %s", async expression => {
  const source=`const events=[];const key={toString(){events.push("key");return "x"}};
    const obj={m(){try{return ${expression}}catch(e){return [events,e.name]}}};
    Object.setPrototypeOf(obj,null);return obj.m();`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:[["key"],"TypeError"]});
});

it.each([
  "super[key]", "super[key]++", "++super[key]", 'super[key](events.push("argument"))',
  'super[key]`${events.push("template")}`', 'super[key]&&=(events.push("rhs"),1)',
  'super[key]+=(events.push("rhs"),1)'
])("rejects a null super base with a symbol key before later effects: %s", async expression => {
  const source=`const events=[];const key={[Symbol.toPrimitive](){events.push("key");return Symbol("x")}};
    const obj={m(){try{return ${expression}}catch(e){return [events,e.name]}}};
    Object.setPrototypeOf(obj,null);return obj.m();`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:[["key"],"TypeError"]});
});

it("captures the super base before key coercion", async () => {
  const source=`const events=[];const before={set x(v){events.push("before")}};const after={set x(v){events.push("after")}};
    const key={toString(){Object.setPrototypeOf(obj,after);return "x"}};
    const obj={m(){super[key]=7}};Object.setPrototypeOf(obj,before);obj.m();return events;`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:["before"]});
});

it("checks an uninitialized this binding before evaluating the super key", async () => {
  const source=`const events=[];class B{}class C extends B{constructor(){super[(events.push("key"),"x")]}}
    try{new C}catch(e){return [events,e.name]}`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:[[],"ReferenceError"]});
});

it.each([false,true])("reads the current class home-object prototype (static: %s)", async isStatic => {
  const source=`class B{${isStatic ? "static" : ""} get x(){return "before"}}
    const after={x:"after"};class C extends B{${isStatic ? "static" : ""} m(){
      return super[(Object.setPrototypeOf(${isStatic ? "C" : "C.prototype"},after),"x")]}}
    return ${isStatic ? "C" : "new C()"}.m();`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:"after"});
});

it.each([
  ["base after await", 'let calls=0;const before={x:"before"};const after={x:"after"};const obj={async m(){return super[(++calls,await wait(),Object.setPrototypeOf(obj,after),"x")]}};Object.setPrototypeOf(obj,before);return [await obj.m(),calls];', ["after",1]],
  ["base after yield", 'const before={x:"before"};const after={x:"after"};const obj={*m(){return super[(yield 1,Object.setPrototypeOf(obj,after),"x")]}};Object.setPrototypeOf(obj,before);const g=obj.m();g.next();await wait();return g.next().value;', "after"],
  ["undefined receiver", 'const base={f(){return this===undefined}};const obj={async m(){return super.f(await wait())}};Object.setPrototypeOf(obj,base);return await obj.m.call(undefined);', true],
  ["null receiver", 'const base={f(){return this===null}};const obj={async m(){return super.f(await wait())}};Object.setPrototypeOf(obj,base);return await obj.m.call(null);', true]
])("preserves %s across repeated checkpoints", async (_name, source, expected) => {
  let snapshot;
  for(let cycle=0;cycle<3;cycle++) {
    let finish!: ()=>void;let entered!: ()=>void;
    const ready=new Promise<void>(resolve=>{entered=resolve;});
    const running=run(source as string,{snapshot,bindings:{wait:declareHostOperation(
      ()=>new Promise<void>(resolve=>{finish=resolve;entered();}),"re-issue")}});
    await Promise.race([ready,running]);
    try{snapshot=JSON.parse(await dump(running));}finally{finish();}
    expect(await running).toMatchObject({ok:true,returnValue:expected});
  }
});
