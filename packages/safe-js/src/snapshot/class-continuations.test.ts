import { assert, expect, it } from "vitest";
import { run } from "../run.js";
import { Budget } from "../interp/budget.js";
import { invokeBuiltinClosure } from "../interp/builtin-call.js";
import { awaitSandboxValue } from "../interp/cancel.js";
import { isSandboxClosure } from "../interp/values.js";
import { serialize, type RuntimeSnapshotValue } from "./serialize.js";
import { restore } from "./restore.js";
import { dump } from "../dump.js";
import { restore as restoreDump } from "../restore.js";
import { interpret } from "../interp/interpreter.js";
import { parseModule } from "../parse/parser.js";

it.each(["(){}", "=1;"])("rejects a computed static prototype key before later keys (%s)", async suffix => {
  const result = await run(`const events=[];try {class C {
    static [(events.push("first"),"prototype")]${suffix}
    [(events.push("second"),"x")](){}
  }}catch(error){return [error.name,events]}`);
  expect(result).toMatchObject({ok:true,returnValue:["TypeError",["first"]]});
});

it.each([
  ["", "Object", "parent"],
  ["", "{}", "prototypeParent"],
  ["extends Object", "undefined", "parent"],
  ["extends Object", "undefined", "prototypeParent"],
  ["extends null", "{}", "prototypeParent"],
  ["extends Object", "()=>{}", "parent"],
  ["extends Object", "Math.max", "parent"],
  ["extends Object", "(()=>{}).bind(null)", "parent"],
  ["extends Object", "new Proxy(()=>{},{})", "parent"]
])("rejects forged class heritage %s / %s / %s", async (heritage, replacement, field) => {
  const source = `const replacement=${replacement};function* values(){return class ${heritage} {[yield 0](){}}}
    const iterator=values();iterator.next();return {iterator,replacement};`;
  const execution = run(source);
  const result = await execution;
  assert(result.ok);
  const low = serialize({source,currentAstNodeId:1,
    scopeChain:[{id:"module",bindings:{value:result.returnValue as RuntimeSnapshotValue}}],
    callStack:[],pendingPromises:[],moduleBindings:{}});
  const publicSnapshot = JSON.parse(await dump(execution));
  for (const snapshot of [low,publicSnapshot]) {
    const wire = JSON.parse(JSON.stringify(snapshot));
    const heap = Object.values(wire.heap) as Array<Record<string, unknown>>;
    const scope = heap.find(node => node.kind === "scope-frame" &&
      (node.bindings as Array<[string,number]>).some(([name]) => name === "replacement"));
    assert(scope);
    const cell = (scope.bindings as Array<[string,number]>).find(([name]) => name === "replacement")![1];
    const value = (scope.cells as Array<{value:unknown}>)[cell]!.value;
    const progress = heap.flatMap(node => Object.values(node.expressionStates ?? {}) as Array<Record<string,unknown>>)
      .find(expression => expression.kind === "class");
    assert(progress);
    progress[field!] = value;
    expect(() => snapshot === low ? restore(wire,{source}) : restoreDump(wire,{source})).toThrow();
  }
});

it.each([
  {
    name: "fresh and well-known Symbol keys",
    body: `const key=Symbol("key");const C=class {
      [key](){return 3} [Symbol.iterator](){return 4} [await c.promise](){}
    };const value=new C();return [value[key](),value[Symbol.iterator]()];`,
    result: [3,4], events: []
  },
  {
    name: "null heritage and inferred class name",
    body: `const C=class extends null {[await c.promise](){}};
      return [Object.getPrototypeOf(C.prototype)===null,C.name];`,
    result: [true,"C"], events: []
  },
  {
    name: "nested class keys",
    body: `const C=class Outer {
      [(events.push("outer"),class Inner {
        [events.push("inner")](){} [await c.promise](){}
      }) ? "x" : "y"](){return 3}
    };return new C().x();`,
    result: 3, events: ["outer","inner"]
  },
  {
    name: "static prototype key abrupt completion",
    body: `try {class C {
      static [(await c.promise,"prototype")](){}
      [(events.push("later"),"x")](){}
    }}catch(error){return error.name}`,
    result: "TypeError", events: []
  },
  {
    name: "heritage",
    body: `const C=class extends (events.push("base"), await c.promise, Object) {};
      return new C() instanceof C;`,
    result: true,
    events: ["base"]
  },
  {
    name: "computed methods after an evaluated heritage",
    body: `const C=class extends (events.push("base"), Object) {
      [events.push("first")](){return 3}
      [await c.promise](){return 4}
    }; const value=new C(); return [value[2](),value[7]()];`,
    result: [3, 4],
    events: ["base", "first"]
  },
  {
    name: "escaped class lexical binding",
    body: `let read;const C=class Named {
      [(read=()=>Named,events.push("capture"))](){}
      [await c.promise](){}
    };return read()===C;`,
    result: true,
    events: ["capture"]
  },
  {
    name: "captured superclass prototype",
    body: `const original={};function Base(){};Base.prototype=original;
      const Parent=new Proxy(Base,{get(target,key){events.push(key);return target[key]}});
      const C=class extends Parent {
        [(Base.prototype={},events.push("key"))](){}
        [await c.promise](){}
      };return Object.getPrototypeOf(C.prototype)===original;`,
    result: true,
    events: ["prototype", "key"]
  },
  {
    name: "fields, private methods and static initialization",
    body: `class C {
      #value=3;
      #read(){return this.#value}
      static #staticRead(){return 5}
      static before=(events.push("static"),C.#staticRead());
      [events.push("field")]=4;
      [await c.promise](){return this.#read()}
      static {events.push("block")}
    } const value=new C(); return [value[1],value[7](),C.before];`,
    result: [4, 3, 5],
    events: ["field", "static", "block"]
  }
])("restores class $name without repeating completed evaluation", async ({ body, result, events }) => {
  const setup = `const events=[];const c=Promise.withResolvers();const pending=(async()=>{${body}})();`;
  const source = setup + "return async()=>{c.resolve(7);return [await pending,events]};";
  const fresh = await run(source);
  assert(fresh.ok);
  let read = fresh.returnValue as RuntimeSnapshotValue;
  for (let cycle = 0; cycle < 2; cycle++) {
    const snapshot = serialize({ source, currentAstNodeId: 1,
      scopeChain: [{ id: "module", bindings: { read } }],
      callStack: [], pendingPromises: [], moduleBindings: {} });
    const budget = new Budget();
    const restored = restore(JSON.parse(JSON.stringify(snapshot)), { source, budget });
    const binding = restored.currentScope.lookup("read");
    assert(binding.found && isSandboxClosure(binding.value));
    read = binding.value;
    if (cycle === 1) {
      const value = await invokeBuiltinClosure(binding.value, [], budget, undefined, undefined);
      expect(await awaitSandboxValue(value, undefined, budget)).toEqual([result, events]);
    }
  }
  expect(await run(setup + "c.resolve(7);return [await pending,events];"))
    .toMatchObject({ok: true, returnValue: [result, events]});
});

it.each(["heritage", "keys"])("rejects forged class scopes in %s", async phase => {
  const source = `function* values(){return class Named ${phase === "heritage" ? "extends (yield 0)" : ""} {
    #value;${phase === "keys" ? "[yield 0](){}" : ""}
  }}const iterator=values();iterator.next();return iterator;`;
  const execution = run(source);
  const result = await execution;
  assert(result.ok);
  const low = serialize({source,currentAstNodeId:1,
    scopeChain:[{id:"module",bindings:{iterator:result.returnValue as RuntimeSnapshotValue}}],
    callStack:[],pendingPromises:[],moduleBindings:{}});
  for (const snapshot of [low,JSON.parse(await dump(execution))]) {
    for (const corruption of ["binding", "initialized", "privateNames", "parent", "withObject", "globalEnvironment"]) {
      const wire = JSON.parse(JSON.stringify(snapshot));
      const progress = (Object.values(wire.heap) as Array<{expressionStates?:Record<string,{kind:string;scope:{id:number};privateScope?:{id:number}}> }>)
        .flatMap(node => Object.values(node.expressionStates ?? {})).find(state => state.kind === "class");
      assert(progress);
      const scope = wire.heap[progress.scope.id];
      if (corruption === "binding") {scope.bindings=[];scope.cells=[];}
      else if (corruption === "initialized") scope.cells[0]={kind:"const",initialized:true,value:7};
      else if (corruption === "parent") scope.parent={kind:"undefined"};
      else if (corruption === "globalEnvironment") scope.globalEnvironment=true;
      else if (corruption === "withObject") {
        const id = Math.max(...Object.keys(wire.heap).map(Number)) + 1;
        wire.heap[id]={kind:"object",entries:{}};
        scope.withObject={kind:"ref",id};
      }
      else if (phase === "keys") delete wire.heap[(progress.privateScope ?? progress.scope).id].privateNames;
      else {
        const id = Math.max(...Object.keys(wire.heap).map(Number)) + 1;
        wire.heap[id]={kind:"object",entries:{description:"extra"}};
        scope.privateNames=[["extra",{kind:"ref",id}]];
      }
      expect(() => snapshot === low ? restore(wire,{source}) : restoreDump(wire,{source})).toThrow();
    }
  }
});

it.each(["heritage", "keys"])("preserves injected abrupt completion during class %s", async phase => {
  const source = `const events=[];function* values(){try {events.push("before");
    return class Named ${phase === "heritage" ? "extends (yield 0)" : ""} {
      ${phase === "keys" ? "[yield 0](){}" : ""}
    };}finally{events.push("finally")}}
    const iterator=values();iterator.next();return {iterator,events};`;
  const initial = await run(source);
  assert(initial.ok);
  const snapshot = serialize({source,currentAstNodeId:1,
    scopeChain:[{id:"module",bindings:{value:initial.returnValue as RuntimeSnapshotValue}}],
    callStack:[],pendingPromises:[],moduleBindings:{}});
  for (const action of ["throw","return"]) {
    const restored = restore(JSON.parse(JSON.stringify(snapshot)),{source});
    const binding = restored.currentScope.lookup("value");
    assert(binding.found);
    const result = await interpret(parseModule(`{let completion;
      try{completion=value.iterator.${action}(7)}catch(error){completion=error}
      return [completion,value.events,value.iterator.next()];}`).body[0]!,{
      budget:restored.budget,bindings:{value:binding.value}
    });
    expect(result).toMatchObject({ok:true,returnValue:[
      action === "throw" ? 7 : {value:7,done:true},["before","finally"],{value:undefined,done:true}
    ]});
  }
});

it.each([false, true])("preserves class keys through successive generator suspensions (async=%s)", async async => {
  const source = `const events=[];${async ? "async " : ""}function* values(){
    const C=class Named {
      [events.push("first")](){return 1}
      [yield 0](){return 2}
      [events.push("second")](){return 3}
      [yield 0](){return 4}
    };const value=new C();return [value[1](),value[7](),value[2](),value[8](),events];
  }const iterator=values();await iterator.next();return iterator;`;
  const initial = await run(source);
  assert(initial.ok);
  let iterator = initial.returnValue as RuntimeSnapshotValue;
  for (const sent of [7, 8]) {
    const snapshot = serialize({source, currentAstNodeId: 1,
      scopeChain: [{id: "module", bindings: {iterator}}], callStack: [], pendingPromises: [], moduleBindings: {}});
    const restored = restore(JSON.parse(JSON.stringify(snapshot)), {source});
    const binding = restored.currentScope.lookup("iterator");
    assert(binding.found);
    iterator = binding.value;
    const result = await interpret(parseModule(`{return iterator.next(${sent})}`).body[0]!, {
      budget: restored.budget, bindings: {iterator: binding.value}
    });
    assert(result.ok);
    expect(await awaitSandboxValue(result.returnValue, undefined, restored.budget)).toEqual(sent === 7
      ? {value: 0, done: false} : {value: [1, 2, 3, 4, ["first", "second"]], done: true});
  }
});

it("validates class continuation ownership in both checkpoint formats", async () => {
  const source = `function* values(){return class { static ["first"](){} [yield 0](){} }}
    const iterator=values();iterator.next();return iterator;`;
  const execution = run(source);
  const result = await execution;
  assert(result.ok);
  const low = serialize({source, currentAstNodeId: 1,
    scopeChain: [{id: "module", bindings: {iterator: result.returnValue as RuntimeSnapshotValue}}],
    callStack: [], pendingPromises: [], moduleBindings: {}});
  const publicSnapshot = JSON.parse(await dump(execution));
  for (const snapshot of [low, publicSnapshot]) {
    for (const corruption of ["phase", "index", "keys", "scope", "parent", "prototype", "staticPrototype"]) {
      const wire = JSON.parse(JSON.stringify(snapshot));
      const expressions = Object.values(wire.heap as Record<string, {expressionStates?: Record<string, Record<string, unknown>>}>)
        .flatMap(node => Object.values(node.expressionStates ?? {}));
      const progress = expressions.find(expression => expression.kind === "class");
      assert(progress);
      if (corruption === "phase") progress.phase = "heritage";
      else if (corruption === "index") progress.index = 0;
      else if (corruption === "keys") progress.keys = [];
      else if (corruption === "staticPrototype") progress.keys = ["prototype"];
      else if (corruption === "scope") progress.scope = {kind: "undefined"};
      else if (corruption === "parent") progress.parent = 7;
      else progress.prototypeParent = 7;
      expect(() => snapshot === low ? restore(wire, {source}) : restoreDump(wire, {source})).toThrow();
    }
  }
});

it.each(["read", "read.bind(null)", "new Proxy(read,{})"])("rejects non-constructible restored module heritage %s", async expression => {
  const source = `const {read}=await import("fixture");const replacement=${expression};
    function* values(){return class extends Object {[yield 0](){}}}
    const iterator=values();iterator.next();return iterator;`;
  const modules={fixture:{read:()=>7}};
  const result=await run(source,{modules});
  assert(result.ok);
  const wire=serialize({source,currentAstNodeId:1,
    scopeChain:[{id:"module",bindings:{iterator:result.returnValue as RuntimeSnapshotValue}}],
    callStack:[],pendingPromises:[],moduleBindings:{}});
  const heap=Object.values(wire.heap);
  const scope=heap.find(node=>node.kind === "scope-frame" && node.bindings.some(([name])=>name === "replacement"));
  assert(scope?.kind === "scope-frame");
  const binding=scope.bindings.find(([name])=>name === "replacement")!;
  const cell=scope.cells[binding[1]]!;
  assert(cell.initialized);
  const generator=heap.find(node=>node.kind === "guest-generator");
  assert(generator?.kind === "guest-generator");
  const progress=Object.values(generator.expressionStates!).find(state=>state.kind === "class");
  assert(progress?.kind === "class");
  progress.parent=cell.value;
  expect(()=>restore(wire,{source,modules})).toThrow("constructible class heritage");
});

it.each(["swap", "alias"])("rejects %s of nested class lexical scopes", async corruption => {
  const source=`function* values(){return class { [class { [yield 0](){} } ? "x" : "y"](){} }}
    const iterator=values();iterator.next();return iterator;`;
  const execution=run(source);
  const result=await execution;
  assert(result.ok);
  const low=serialize({source,currentAstNodeId:1,
    scopeChain:[{id:"module",bindings:{iterator:result.returnValue as RuntimeSnapshotValue}}],
    callStack:[],pendingPromises:[],moduleBindings:{}});
  for(const snapshot of [low,JSON.parse(await dump(execution))]) {
    const wire=JSON.parse(JSON.stringify(snapshot));
    const expressions=(Object.values(wire.heap) as Array<{expressionStates?:Record<string,{kind:string;scope:unknown}>}>)
      .flatMap(node=>Object.values(node.expressionStates ?? {})).filter(state=>state.kind === "class");
    expect(expressions).toHaveLength(2);
    const [outer,inner]=expressions;
    [outer!.scope,inner!.scope]=[inner!.scope,corruption === "swap" ? outer!.scope : inner!.scope];
    expect(()=>snapshot === low ? restore(wire,{source}) : restoreDump(wire,{source})).toThrow();
  }
});
