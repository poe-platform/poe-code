import {expect, it, vi} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";

it.each([
  {name: "implicit base", declaration: "class C {}", expected: "true:undefined"},
  {name: "explicit base", declaration: "class C {constructor(){this.x=7;}}", expected: "true:7"},
  {name: "base fields", declaration: "class C {x=7;}", expected: "true:7"},
  {name: "derived", declaration: "class B {x=7;} class C extends B {}", expected: "true:7"},
  {name: "explicit derived", declaration: "class B {} class C extends B {constructor(){super();this.x=7;}}", expected: "true:7"},
])("retains newTarget prototype lookup for $name constructors", async ({declaration, expected}) => {
  const source = `${declaration};const New=new Proxy(C,{get(t,k,r){if(k==='prototype'){mark();}return Reflect.get(t,k,r);}});
    const value=Reflect.construct(C,[],New);return (Object.getPrototypeOf(value)===C.prototype)+':'+value.x;`;
  const entered = Promise.withResolvers<void>();
  const originalMark = vi.fn(() => entered.resolve());
  const execution = run(source, {bindings: {mark: declareHostOperation(originalMark, "re-issue")}});
  await Promise.race([entered.promise, execution.then(() => {throw new Error("Missing construction checkpoint");})]);
  let snapshot;
  try {
    await execution.pause();
    snapshot = JSON.parse(await dump(execution));
  } finally {
    execution.resume();
    expect(await execution).toMatchObject({ok: true, returnValue: expected});
  }
  expect(originalMark).toHaveBeenCalledTimes(1);
  for (let cycle = 0; cycle < 2; cycle++) {
    const mark = vi.fn(() => {throw new Error("Repeated construction prefix");});
    expect(await run(source, {snapshot, bindings: {mark}})).toMatchObject({ok: true, returnValue: expected});
    expect(mark).not.toHaveBeenCalled();
  }
});

it.each([
  {name: "Reflect.construct", expression: "Reflect.construct(C,[],New)"},
  {name: "Proxy construction", expression: "new New()"},
  {name: "bound Proxy construction", expression: "new (New.bind(null))()"},
])("keeps prototype and body progress across successive $name checkpoints", async ({expression}) => {
  const source = `const events=[];
    class C {#x=7;constructor(){events.push('body');mark(3);}read(){return this.#x;}}
    const New=new Proxy(C,{get(t,k,r){if(k==='prototype'){events.push('prototype');mark(1);mark(2);}return Reflect.get(t,k,r);}});
    const value=${expression};return [value.read(),events,Object.getPrototypeOf(value)===C.prototype];`;
  const expected = [7, ["prototype", "body"], true];
  let snapshot;
  for (const point of [1, 2, 3]) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((n: number) => {
      if (n < point) throw new Error("Repeated construction work");
      if (n === point) entered.resolve();
    }, "re-issue")}});
    await Promise.race([entered.promise, execution.then(() => {throw new Error("Missing construction checkpoint");})]);
    try {
      await execution.pause();
      snapshot = JSON.parse(await dump(execution));
    } finally {
      execution.resume();
      expect(await execution).toMatchObject({ok: true, returnValue: expected});
    }
  }
  expect(await run(source, {snapshot, bindings: {mark: () => {throw new Error("Repeated construction work");}}}))
    .toMatchObject({ok: true, returnValue: expected});
});

it("propagates abrupt prototype lookup without entering the constructor", async () => {
  const source = `const events=[];class C {constructor(){events.push('body');}}
    const New=new Proxy(C,{get(t,k,r){if(k==='prototype'){mark();throw new RangeError('prototype');}return Reflect.get(t,k,r);}});
    try{Reflect.construct(C,[],New);}catch(e){events.push(e.name,e.message);}return events;`;
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await Promise.race([entered.promise, execution.then(() => {throw new Error("Missing construction checkpoint");})]);
  let snapshot;
  try {await execution.pause(); snapshot = JSON.parse(await dump(execution));}
  finally {execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: ["RangeError", "prototype"]});}
  expect(await run(source, {snapshot, bindings: {mark: () => {throw new Error("Repeated construction work");}}}))
    .toMatchObject({ok: true, returnValue: ["RangeError", "prototype"]});
});

it.each(["undefined", "null", "7"])("retains the newTarget realm after its prototype getter returns %s", async prototype => {
  const foreign = (await run("return {Target: function(){}, prototype: ()=>Object.prototype};")).returnValue;
  const source = `class C {x=7;}const New=new Proxy(foreign.Target,{get(t,k,r){if(k==='prototype'){mark();return ${prototype};}return Reflect.get(t,k,r);}});
    const value=Reflect.construct(C,[],New);return [value.x,Object.getPrototypeOf(value)===foreign.prototype(),Object.getPrototypeOf(value)===Object.prototype];`;
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {foreign, mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await Promise.race([entered.promise, execution.then(() => {throw new Error("Missing construction checkpoint");})]);
  let snapshot;
  try {await execution.pause(); snapshot = JSON.parse(await dump(execution));}
  finally {execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: [7,true,false]});}
  expect(await run(source, {snapshot, bindings: {foreign, mark: () => {throw new Error("Repeated construction work");}}}))
    .toMatchObject({ok: true, returnValue: [7,true,false]});
});

it.each(["derived owner", "missing state", "null receiver", "completed phase", "premature prototype"])(
  "rejects a class prefix checkpoint with $0", async change => {
    const source = `class B{}class D extends B{};const New=new Proxy(B,{get(t,k,r){if(k==='prototype')mark();return Reflect.get(t,k,r);}});return Reflect.construct(B,[],New) instanceof B;`;
    const entered = Promise.withResolvers<void>();
    const original = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
    await entered.promise;
    let snapshot;
    try {await original.pause(); snapshot = JSON.parse(await dump(original));}
    finally {original.resume(); expect(await original).toMatchObject({ok:true,returnValue:true});}
    const [frameId, frame] = Object.entries(snapshot.heap).find(([,value]: [string, any]) => value.kind === "reflection-frame" && value.operation === "Class.construct")! as [string, any];
    if (change === "derived owner") {
      const classes = Object.entries(snapshot.heap).filter(([,value]: [string, any]) => value.kind === "guest-class");
      const owner = Object.values(snapshot.heap).find((value: any) => value.call?.frame?.id === Number(frameId)) as any;
      const [derived] = classes.find(([id]) => Number(id) !== owner.call.callee.id)!;
      owner.call.callee = {kind:"ref",id:Number(derived)};
    } else if (change === "missing state") frame.state = {kind:"undefined"};
    else {
      const state = snapshot.heap[frame.state.id].entries;
      if (change === "null receiver") state.receiver = null;
      else if (change === "completed phase") state.phase = "body";
      else state.selected = state.receiver;
    }
    const {restore} = await import("./restore.js");
    expect(() => restore(snapshot, {source})).toThrow(/class construction|class prefix/i);
  }
);
