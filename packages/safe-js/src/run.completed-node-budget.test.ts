import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";

it("retains the completed callee lookup when data reconciliation fails", async () => {
  let effects = 0;
  let escapes = 0;
  const bindings = {effect: () => {effects++; return "done";}, escaped: () => {escapes++;}};
  const source = "effect();try{return Array.from({length:300},(_,index)=>index).length}catch(error){escaped()}";
  const execution = run(source, {bindings, budget: new Budget({dataSize:150})});
  await expect(execution).rejects.toMatchObject({code:"budgetExceeded", budget:"dataSize"});
  const snapshot = JSON.parse(await dump(execution, {onFailure:"checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  expect(effects).toBe(0);
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(await run(source, {snapshot, bindings, budget: new Budget({dataSize:10000})}))
      .toMatchObject({ok:true, returnValue:300});
  }
  expect(effects).toBe(2);
  expect(escapes).toBe(0);
});

it("retains the finished array and earlier object initializer mutations", async () => {
  const source = "let n=0;return {value:++n,items:[1,2,3,4,5,6,7,8,9,10]}";
  const execution = run(source, {budget:new Budget({dataSize:800})});
  await expect(execution).rejects.toMatchObject({code:"budgetExceeded", budget:"dataSize"});
  const snapshot = JSON.parse(await dump(execution, {onFailure:"checkpoint"}));
  expect(Object.values(snapshot.heap).some((node: any) => node.completedNode?.result.hasValue === true)).toBe(true);
  expect(await run(source, {snapshot, budget:new Budget({dataSize:100000})}))
    .toMatchObject({ok:true, returnValue:{value:1,items:[1,2,3,4,5,6,7,8,9,10]}});
});

// Inject an accounting failure at the node boundary after the marked effect.
// Offsets select different completion kinds; the assertions below verify which
// result was saved as well as its behavior after restoration.
async function checkpointAfter(source: string, offset: number, previous?: object) {
  let armed = previous !== undefined;
  let calls = 0;
  const original = Budget.prototype.reconcileCompileData;
  const check = vi.spyOn(Budget.prototype, "reconcileCompileData").mockImplementation(function(usage, ...args) {
    if (armed && new Error().stack?.includes("reconcileDataBudget") && offset-- === 0) {
      armed = false;
      return original.call(this, 1e9, ...args);
    }
    return original.call(this, usage, ...args);
  });
  const execution = run(source, {snapshot:previous, bindings:{mark: () => {calls++; armed = true;}}, budget:new Budget({dataSize:100000})});
  try {
    await expect(execution).rejects.toMatchObject({code:"budgetExceeded", budget:"dataSize"});
  } finally {check.mockRestore();}
  expect(calls).toBe(previous === undefined ? 1 : 0);
  const snapshot = JSON.parse(await dump(execution, {onFailure:"checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  const generator = Object.values(snapshot.heap).find((node: any) => node.completedNode !== undefined) as any;
  expect(generator).toBeDefined();
  return {snapshot, generator};
}

it.each([
  {name:"with receiver", offset:5, result:{kind:"normal"}, reference:{kind:"object", name:"f", withEnvironment:true},
    source:`return Function('mark', 'let hits=0;const o={get f(){hits++;mark();return function(){return [this===o,hits]}}};with(o){return f()}')(mark)`, expected:[true,1]},
  {name:"optional chain", offset:5, result:{kind:"normal", optionalChainShortCircuited:true},
    source:`let n=0;const o={get x(){mark();return null}};return [o.x?.missing(++n).other,n]`, expected:[undefined,0]},
  {name:"throw", offset:3, result:{kind:"throw", hasValue:true, value:1},
    source:`let n=0;try{throw (mark(),++n)}catch(e){return [e,n]}`, expected:[1,1]},
  {name:"branded throw", offset:3, result:{kind:"throw", hasValue:true},
    source:`const reason=new TypeError('boom');try{throw (mark(),reason)}catch(e){return [e===reason,e instanceof TypeError,e.message]}`, expected:[true,true,"boom"]},
  {name:"async function return", offset:2, result:{kind:"return", hasValue:true},
    source:`async function f(){mark();return 7}return await f()`, expected:7},
  {name:"generator return", offset:2, result:{kind:"return", hasValue:true},
    source:`function* f(){mark();return 7}return f().next().value`, expected:7},
  {name:"async generator return", offset:3, result:{kind:"return", hasValue:true},
    source:`async function* f(){mark();return 7}return (await f().next()).value`, expected:7},
  {name:"return", offset:7, result:{kind:"return", hasValue:true},
    source:`let n=0;try{throw (mark(),++n)}catch(e){return [e,n]}`, expected:[1,1]},
  {name:"tail call", offset:3, result:{kind:"return", hasValue:false, tailCall:{args:[3]}},
    source:`function target(v){return v}function f(){mark();return target(3)}return f()`, expected:3},
  {name:"lexical callee reference", offset:2, result:{kind:"normal"}, reference:{kind:"binding", name:"target"},
    source:`function target(v){return v}function f(){mark();return target(3)}return f()`, expected:3},
  {name:"labelled break", offset:5, result:{kind:"break", label:"outer"},
    source:`let n=0;outer:{mark();n++;break outer;n++}return n`, expected:1},
  {name:"continue", offset:4, result:{kind:"continue"},
    source:`let n=0;for(let i=0;i<1;i++){mark();n++;continue}return n`, expected:1},
  {name:"execution root", offset:8, result:{kind:"return", value:1},
    source:`let n=0;outer:{mark();n++;break outer;n++}return n`, expected:1}
])("restores a completed $name without repeating its effects", async ({source, offset, result, reference, expected}) => {
  let {snapshot, generator} = await checkpointAfter(source, offset);
  expect(generator.completedNode.result).toMatchObject(result);
  if (reference !== undefined) expect(generator.completedNode.reference).toMatchObject(reference);
  ({snapshot, generator} = await checkpointAfter(source, 0, snapshot));
  expect(generator.completedNode.result).toMatchObject(result);
  if (reference !== undefined) expect(generator.completedNode.reference).toMatchObject(reference);
  const mark = vi.fn(() => {throw new Error("Completed effect repeated");});
  for (let cycle = 0; cycle < 2; cycle++)
    expect(await run(source, {snapshot, bindings:{mark}, budget:new Budget({dataSize:100000})}))
      .toMatchObject({ok:true, returnValue:expected});
  expect(mark).not.toHaveBeenCalled();
});

it("rejects inconsistent completed result metadata", async () => {
  const source = "function target(v){return v}function f(){mark();return target(3)}return f()";
  const {snapshot, generator} = await checkpointAfter(source, 3);
  const id = Object.entries(snapshot.heap).find(([, node]) => node === generator)![0];
  for (const corrupt of [
    (frame: any) => {frame.completedNode.result.kind = "unknown";},
    (frame: any) => {frame.completedNode.result.tailCall.nodeId = frame.astNodeId;},
    (frame: any) => {frame.completedNode.result.tailCall.callee = 1;},
    (frame: any) => {frame.completedNode.reference = {kind:"unresolvable", name:"target"};},
    (frame: any) => {delete frame.syncFrame;}
  ]) {
    const changed = structuredClone(snapshot);
    corrupt(changed.heap[id]);
    await expect(run(source, {snapshot:changed, bindings:{mark: () => undefined}})).rejects.toThrow();
  }
});
