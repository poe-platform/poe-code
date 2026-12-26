import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run} from "./index.js";

it("keeps direct iterator helper calls on the supplied execution budget", async () => {
  const {getSandboxDataProperty} = await import("./interp/object-model.js");
  const {functionRealms, intrinsicRealmContexts} = await import("./interp/function-realm.js");
  const {isSandboxClosure} = await import("./interp/values.js");
  const ownerBudget = new Budget();
  const helper = (await run('return Iterator.from([1,2]).map(x=>x)', {budget:ownerBudget})).returnValue;
  const callerBudget = new Budget();
  const caller = (await run('return eval', {budget:callerBudget})).returnValue;
  const execution = intrinsicRealmContexts.get(functionRealms.get(caller as object)!)!;
  const next = getSandboxDataProperty(helper, "next", ownerBudget);
  if (!isSandboxClosure(next)) throw new Error("Missing helper next");
  const ownerSteps = ownerBudget.stepsUsed;
  const callerRoots = [...callerBudget.retainedValues()];
  expect(await next.call([], {stack:[],thisValue:helper,execution})).toMatchObject({value:1,done:false});
  expect(ownerBudget.stepsUsed).toBe(ownerSteps);
  expect([...callerBudget.retainedValues()]).toEqual(callerRoots);
});

it.each([
  {name: "eval", exported: "eval", expression: 'foreign("[n,typeof local]")'},
  {name: "Function", exported: "Function", expression: 'foreign("return [n,typeof local]")()'},
  {name: "AsyncFunction", exported: "(async function(){}).constructor", expression: 'await foreign("return [n,typeof local]")()'},
  {name: "GeneratorFunction", exported: "(function*(){}).constructor", expression: 'foreign("yield [n,typeof local]")().next().value'},
  {name: "AsyncGeneratorFunction", exported: "(async function*(){}).constructor", expression: '(await foreign("yield [n,typeof local]")().next()).value'},
])("retains an uncalled foreign $name across checkpoints", async ({exported, expression}) => {
  const owner = await run("globalThis.n=7;return eval");
  const source = `const foreign=${exported === "eval" ? "foreignEval" : `foreignEval(${JSON.stringify(exported)})`};globalThis.n=3;let local=11;mark();return [${expression},n];`;
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const original = run(source, {bindings: {foreignEval: owner.returnValue,
    mark: declareHostOperation(() => entered(), "re-issue")
  }});
  await Promise.race([ready, original.then(() => {throw new Error("Run completed before mark");})]);
  await original.pause();
  let snapshot;
  try {snapshot = JSON.parse(await dump(original));}
  finally {original.resume();}
  expect(await original).toMatchObject({ok: true, returnValue: [[7, "undefined"], 3]});
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(await run(source, {snapshot, bindings: {foreignEval: owner.returnValue,
      mark: declareHostOperation(() => {throw new Error("Completed mark repeated");}, "re-issue")
    }})).toMatchObject({ok: true, returnValue: [[7, "undefined"], 3]});
  }
});

it.each([
  {name: "function", setup: "globalThis.read=()=>n", expression: "read()", expected: 7},
  {name: "class", setup: "globalThis.Reader=class{read(){return n}}", expression: "new Reader().read()", expected: 7},
  {name: "template", setup: 'globalThis.read=()=>((s)=>s)`value`;globalThis.first=read()', expression: "read()===first", expected: true},
  {name: "RegExp constructor", setup: 'globalThis.read=()=>new RegExp("abc","i").test("ABC")', expression: "read()", expected: true},
  {name: "RegExp compile", setup: 'globalThis.regex=/abc/;globalThis.read=()=>{regex.compile("def");return regex.test("def")}', expression: "read()", expected: true},
  {name: "bound call", setup: 'globalThis.read=(function(){return n}).bind(null)', expression: "read.call(null)", expected: 7},
  {name: "encoded bytes prototype", setup: 'globalThis.read=()=>Object.getPrototypeOf(new TextEncoder().encode("hi"))===Uint8Array.prototype', expression: "read()", expected: true},
  {name: "grouped map prototype", setup: 'globalThis.read=()=>Object.getPrototypeOf(Map.groupBy([1],x=>x))===Map.prototype', expression: "read()", expected: true},
  {name: "new function prototype", setup: 'globalThis.read=()=>Object.getPrototypeOf(()=>{})===Function.prototype', expression: "read()", expected: true},
  {name: "typed array buffer prototype", setup: 'globalThis.read=()=>Object.getPrototypeOf(new Uint8Array(1).buffer)===ArrayBuffer.prototype', expression: "read()", expected: true},
])("retains the foreign global $name source", async ({setup, expression, expected}) => {
  const owner = await run(`globalThis.n=7;${setup};return eval;`);
  const source = `mark();return foreign(${JSON.stringify(expression)});`;
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const original = run(source, {bindings: {foreign: owner.returnValue,
    mark: declareHostOperation(() => entered(), "re-issue")
  }});
  await Promise.race([ready, original.then(() => {throw new Error("Run completed before mark");})]);
  await original.pause();
  let snapshot;
  try {snapshot = JSON.parse(await dump(original));}
  finally {original.resume();}
  expect(await original).toMatchObject({ok: true, returnValue: expected});
  expect(await run(source, {snapshot, bindings: {foreign: owner.returnValue,
    mark: declareHostOperation(() => {throw new Error("Completed mark repeated");}, "re-issue")
  }})).toMatchObject({ok: true, returnValue: expected});
});

it("retains foreign globals mutated between successive restores", async () => {
  const owner = await run('globalThis.n=7;return eval');
  const source = 'mark(1);const first=foreign("n++");mark(2);return [first,foreign("n")];';
  let entered!: () => void;
  let ready = new Promise<void>(resolve => {entered = resolve;});
  const original = run(source, {bindings: {foreign: owner.returnValue,
    mark: declareHostOperation((n: number) => {if(n===1)entered();}, "re-issue")
  }});
  await ready;
  await original.pause();
  let first;
  try {first=JSON.parse(await dump(original));} finally {original.resume();}
  expect(await original).toMatchObject({ok:true,returnValue:[7,8]});
  ready=new Promise<void>(resolve=>{entered=resolve;});
  const resumed=run(source,{snapshot:first,bindings:{foreign:owner.returnValue,
    mark:declareHostOperation((n:number)=>{expect(n).toBe(2);entered();},"re-issue")
  }});
  await ready;
  await resumed.pause();
  let second;
  try {second=JSON.parse(await dump(resumed));} finally {resumed.resume();}
  expect(await resumed).toMatchObject({ok:true,returnValue:[7,8]});
  expect(await run(source,{snapshot:second,bindings:{foreign:owner.returnValue,
    mark:declareHostOperation(()=>{throw new Error("Completed marks repeated");},"re-issue")
  }})).toMatchObject({ok:true,returnValue:[7,8]});
});

it.each(["run", "interpret"])("restores an uncalled eval from %s with the low-level heap format", async api => {
  const {serialize} = await import("./snapshot/serialize.js");
  const {restore} = await import("./snapshot/restore.js");
  const {isSandboxClosure} = await import("./interp/values.js");
  const budget = new Budget();
  const {interpret} = await import("./interp/interpreter.js");
  const {createBuiltinBindings} = await import("./interp/globals.js");
  const {parseModule} = await import("./parse/parser.js");
  const owner = api === "run" ? await run('globalThis.n=7;globalThis.read=()=>n;return eval')
    : await interpret(parseModule('return eval').body[0], {budget,
      bindings: {...createBuiltinBindings({budget}), n: 7}});
  const caller = await run(`return function(evaluate){return evaluate(${JSON.stringify(api === "run" ? "read()" : "n")})}`);
  const wire=serialize({source:"return 0",currentAstNodeId:1,
    scopeChain:[{id:"root",bindings:{evaluate:owner.returnValue,call:caller.returnValue}}],
    callStack:[],pendingPromises:[],moduleBindings:{}});
  const restored=restore(wire,{source:"return 0"});
  const call=restored.currentScope.lookup("call").value;
  if(!isSandboxClosure(call))throw new Error("Missing restored caller");
  expect(await call.call([restored.currentScope.lookup("evaluate").value],{stack:[],thisValue:undefined})).toBe(7);
});

it.each(["eval", "Function", "(async function(){}).constructor", "(function*(){}).constructor", "(async function*(){}).constructor"])("accounts for globals retained through an escaping %s", async intrinsic => {
  const {measureSandboxData} = await import("./interp/values.js");
  const small=await run(`globalThis.text="x";return ${intrinsic}`);
  const large=await run(`globalThis.text="x".repeat(16384);return ${intrinsic}`);
  expect(measureSandboxData([large.returnValue])-measureSandboxData([small.returnValue])).toBeGreaterThanOrEqual(16383);
});

it("keeps two retained realms and their template caches distinct", async () => {
  const ownerSource = 'globalThis.n=0;globalThis.read=()=>((s)=>s)`value`;globalThis.first=read();return eval';
  const left = await run(ownerSource);
  const right = await run(ownerSource);
  const source = 'mark();return [left("++n"),right("n"),left("read()===first"),right("read()===first"),left("first")===right("first")];';
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered=resolve;});
  const original = run(source, {bindings: {left:left.returnValue,right:right.returnValue,
    mark:declareHostOperation(()=>entered(),"re-issue")}});
  await Promise.race([ready, original.then(()=>{throw new Error("Run completed before mark");})]);
  await original.pause();
  let snapshot;
  try {snapshot=JSON.parse(await dump(original));} finally {original.resume();}
  expect(await original).toMatchObject({ok:true,returnValue:[1,0,true,true,false]});
  expect(await run(source,{snapshot,bindings:{left:left.returnValue,right:right.returnValue,
    mark:declareHostOperation(()=>{throw new Error("Completed mark repeated");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:[1,0,true,true,false]});
});

it.each([
  ['eval', 'foreign("for(let i=0;i<1000;i++);42")'],
  ['Function', 'foreign("Function")("for(let i=0;i<1000;i++);return 42")()'],
  ['AsyncFunction', 'await foreign("(async function(){}).constructor")("for(let i=0;i<1000;i++);return 42")()'],
  ['GeneratorFunction', 'foreign("(function*(){}).constructor")("for(let i=0;i<1000;i++);yield 42")().next().value'],
  ['AsyncGeneratorFunction', '(await foreign("(async function*(){}).constructor")("for(let i=0;i<1000;i++);yield 42")().next()).value'],
  ['stored function', 'foreign("read")()'],
  ['bound function', 'foreign("bound")()'],
  ['Promise executor', 'new (foreign("Promise"))(foreign("executor"))'],
])("charges the calling run for foreign %s before and after recovery", async (_name, expression) => {
  const owner = await run('globalThis.read=()=>{for(let i=0;i<1000;i++);return 42};globalThis.bound=read.bind(null);globalThis.executor=resolve=>resolve(read());return eval');
  const source = `mark();return ${expression};`;
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const original = run(source, {budget: new Budget({maxSteps: 100}), bindings: {
    foreign: owner.returnValue, mark: declareHostOperation(() => entered(), "re-issue")
  }});
  const settled = original.then(value => value, error => error);
  await Promise.race([ready, settled.then(() => {throw new Error("Run completed before mark");})]);
  await original.pause();
  let snapshot;
  try {snapshot = JSON.parse(await dump(original));} finally {original.resume();}
  expect(await settled).toMatchObject({code: "budgetExceeded", budget: "steps", limit: 100});
  await expect(run(source, {snapshot, budget: new Budget({maxSteps: 100}), bindings: {
    foreign: owner.returnValue,
    mark: declareHostOperation(() => {throw new Error("Completed mark repeated");}, "re-issue")
  }})).rejects.toMatchObject({code: "budgetExceeded", budget: "steps", limit: 100});
});

it.each([
  'foreign("(async()=>{try{await 0;return \'ok\'}catch(e){return e.message}})()")',
  'foreign("read")()',
  '(await foreign("generate")().next()).value',
  'foreign("bound")()',
  '(new (foreign("Reader"))()).value',
  '(new (foreign("Fields"))()).value',
  'new (foreign("Promise"))(foreign("executor"))',
])("uses the calling run's cancellation for %s", async expression => {
  const controller = new AbortController();
  const owner = await run(`globalThis.read=async()=>{try{await 0;return "ok"}catch(e){return e.message}};
    globalThis.bound=read.bind(null);
    globalThis.executor=resolve=>resolve(read());
    globalThis.Reader=class{constructor(){this.value=(async()=>{try{await 0;return "ok"}catch(e){return e.message}})()}};
    globalThis.Fields=class{value=(async()=>{try{await 0;return "ok"}catch(e){return e.message}})()};
    globalThis.generate=async function*(){try{await 0;yield "ok"}catch(e){yield e.message}};return eval`, {signal:controller.signal});
  controller.abort(new Error("former run stopped"));
  const source = `mark();return await ${expression};`;
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered=resolve;});
  const original = run(source, {bindings: {foreign:owner.returnValue,
    mark:declareHostOperation(()=>entered(), "re-issue")}});
  await Promise.race([ready, original.then(()=>{throw new Error("Run completed before mark");})]);
  await original.pause();
  let snapshot;
  try {snapshot = JSON.parse(await dump(original));} finally {original.resume();}
  expect(await original).toMatchObject({ok:true,returnValue:"ok"});
  expect(await run(source, {snapshot, bindings: {foreign:owner.returnValue,
    mark:declareHostOperation(()=>{throw new Error("Repeated mark");}, "re-issue")}}))
    .toMatchObject({ok:true,returnValue:"ok"});
});

it("keeps concurrent calls into one foreign realm on their own budgets", async () => {
  const ownerBudget = new Budget();
  const owner = await run('globalThis.read=async wait=>{await wait();let n=0;for(let i=0;i<100;i++)n++;return n};return eval', {budget:ownerBudget});
  const ownerSteps = ownerBudget.stepsUsed;
  const source = 'return await foreign("read")(wait);';
  const finish: Array<() => void> = [];
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered=resolve;});
  const runs = [100,5000].map(maxSteps => run(source, {budget:new Budget({maxSteps}), bindings:{
    foreign:owner.returnValue, wait:declareHostOperation(()=>new Promise<void>(resolve=>{
      finish.push(resolve); if(finish.length===2)entered();
    }),"re-issue")
  }}).then(value=>value,error=>error));
  await Promise.race([ready, ...runs.map(pending => pending.then(result => {throw new Error("Call completed before both waits: " + JSON.stringify(result));}))]);
  for (const resolve of finish) resolve();
  const [limited, unrestricted] = await Promise.all(runs);
  expect(limited).toMatchObject({code:"budgetExceeded",budget:"steps",limit:100});
  expect(unrestricted).toMatchObject({ok:true,returnValue:100});
  expect(ownerBudget.stepsUsed).toBe(ownerSteps);
});

it.each(["other realm", "object frame", "detached root"])("rejects a saved global scope from the %s", async replacement => {
  const left = await run('globalThis.n=1;return eval');
  const right = await run('globalThis.n=2;return eval');
  const source = 'mark();return [left("n"),right("n")];';
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered=resolve;});
  const original = run(source, {bindings: {left:left.returnValue,right:right.returnValue,
    mark:declareHostOperation(()=>entered(),"re-issue")}});
  await ready;
  await original.pause();
  let snapshot;
  try {snapshot=JSON.parse(await dump(original));} finally {original.resume();}
  expect(await original).toMatchObject({ok:true,returnValue:[1,2]});
  type Node = {kind:string; id?:string; realm?:number; globalScope?:{id:number}; parent?:{id:number}};
  const heap = snapshot.heap as Record<string,Node>;
  const globals = Object.values(heap).filter(node => node.kind === "intrinsic" && node.id === '["eval"]' && node.globalScope !== undefined);
  const [first, second] = globals;
  expect(first.realm).not.toBe(second.realm);
  const detachedId = Math.max(...Object.keys(heap).map(Number)) + 1;
  if (replacement === "detached root") snapshot.heap[detachedId] = {kind: "scope-frame", parent: {kind: "undefined"}, importMeta: {kind: "undefined"},
    functionBoundary: false, chargeData: false, bindings: [["n", 0]], cells: [{kind: "const", initialized: true, value: 999}]};
  const scope = replacement === "other realm" ? second.globalScope : replacement === "object frame"
    ? heap[String(first.globalScope!.id)].parent : {kind: "ref", id: detachedId};
  for (const node of Object.values(heap)) {
    if (node.kind === "intrinsic" && node.realm === first.realm && node.globalScope !== undefined)
      node.globalScope = scope;
  }
  await expect(run(source,{snapshot,bindings:{left:left.returnValue,right:right.returnValue,
    mark:declareHostOperation(()=>{throw new Error("Repeated mark");},"re-issue")}}))
    .rejects.toThrow("Invalid intrinsic global scope");
});
