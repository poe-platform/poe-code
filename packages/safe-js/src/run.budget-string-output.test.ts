import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "primitive call", expression: "String(1e20)", calls: 0},
  {name: "ordinary call", expression: "String({get toString(){reads++;return ()=>{calls++;return 1e20}}})", calls: 1, reads: 1},
  {name: "exotic call", expression: "String({[Symbol.toPrimitive](hint){calls++;if(hint!==\"string\")throw 1;return 1e20}})", calls: 1},
  {name: "primitive construction", expression: "new String(1e20).valueOf()", calls: 0},
  {name: "ordinary construction", expression: "new String({toString(){calls++;return 1e20}}).valueOf()", calls: 1},
  {name: "exotic construction", expression: "new String({[Symbol.toPrimitive](){calls++;return 1e20}}).valueOf()", calls: 1},
  {name: "symbol call", expression: "String(Symbol(\"abcdefghij\"))", calls: 0, expected: "Symbol(abcdefghij)"},
  {name: "nested conversion", expression: "String({toString(){calls++;return String(1e20)}})", calls: 1}
])("retains String $name across repeated string-budget failures", async ({name, expression, calls, reads = 0, expected = "100000000000000000000"}) => {
  const source = `effect();let calls=0,reads=0;const text=${expression};return [text,calls,reads];`;
  const effect = vi.fn();
  let snapshot: RunSnapshot | undefined;
  for (let failure = 0; failure < 2; failure++) {
    const task = run(source, {snapshot, bindings: {effect}, budget: new Budget({stringLength: 10})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    expect(effect).toHaveBeenCalledOnce();
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot!.execution).toBeDefined();
  }
  for (let cycle = 0; cycle < 2; cycle++)
    expect(await run(source, {snapshot, bindings: {effect}})).toMatchObject({ok: true, returnValue: [expected, calls, reads]});
  expect(effect).toHaveBeenCalledOnce();
  if (name === "ordinary call") {
    const heap = snapshot!.heap as Record<string, any>;
    const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === "String.create");
    heap[frame.state.id].entries.value = 42;
    await expect(run(source, {snapshot, bindings: {effect}})).rejects.toThrow("Invalid primitive constructor value");
  }
});

it("reads newTarget.prototype after resuming completed String conversion", async () => {
  const source = `effect();let calls=0,reads=0;const proto={};
    const target=new Proxy(function(){},{get(t,k,r){if(k==="prototype"){reads++;return proto}return Reflect.get(t,k,r)}});
    const box=Reflect.construct(String,[{toString(){calls++;return 1e20}}],target);
    return [String.prototype.valueOf.call(box),calls,reads,Object.getPrototypeOf(box)===proto];`;
  const effect = vi.fn();
  let snapshot: RunSnapshot | undefined;
  for (let failure = 0; failure < 2; failure++) {
    const task = run(source, {snapshot, bindings: {effect}, budget: new Budget({stringLength: 10})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot!.execution).toBeDefined();
  }
  for (let cycle = 0; cycle < 2; cycle++)
    expect(await run(source, {snapshot, bindings: {effect}})).toMatchObject({ok: true, returnValue: ["100000000000000000000", 1, 1, true]});
  expect(effect).toHaveBeenCalledOnce();
});

it("preserves String symbol conversion and construction distinctions", async () => {
  expect(await run(`const symbol=Symbol("x"),result=[String(symbol)];
    for(const convert of [()=>new String(symbol),()=>String(Object(symbol)),()=>String({[Symbol.toPrimitive](){return symbol}})]){
      try{convert();result.push(false)}catch(e){result.push(e instanceof TypeError)}
    }return result;`)).toMatchObject({ok: true, returnValue: ["Symbol(x)", true, true, true]});
});
