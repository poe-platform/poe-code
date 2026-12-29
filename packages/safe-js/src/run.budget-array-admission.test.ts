import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each([
  ['[mark(),2]', [1,2]],
  ['[mark(),,]', [1,undefined]],
  ['[mark(),...[2]]', [1,2]],
])("resumes array admission after retaining completed elements: %s", async (expression, expected) => {
  const source = `await 0;return ${expression}`;
  let calls = 0;
  const bindings = {mark: declareHostOperation(() => ++calls, "re-issue")};
  const initial = run(source, {bindings});
  let snapshot: RunSnapshot = JSON.parse(await dump(initial)); await initial;
  calls = 0;
  for (let failure = 0; failure < 2; failure++) {
    const task = run(source, {snapshot, bindings, budget: new Budget({arrayLength: 1})});
    await expect(task).rejects.toMatchObject({budget: "arrayLength"});
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    expect(calls).toBe(1);
  }
  for (let restore = 0; restore < 2; restore++) {
    expect(await run(source, {snapshot: structuredClone(snapshot), bindings})).toMatchObject({ok: true, returnValue: expected});
    expect(calls).toBe(1);
  }
});

it("preserves pending element identity and resumes through later step checkpoints", async () => {
  const source = 'const item={};await 0;const result=[item,item];return result[0]===result[1]';
  const initial = run(source);
  let snapshot: RunSnapshot = JSON.parse(await dump(initial)); await initial;
  const limited = run(source, {snapshot, budget: new Budget({arrayLength: 1})});
  await expect(limited).rejects.toMatchObject({budget: "arrayLength"});
  snapshot = JSON.parse(await dump(limited, {onFailure: "checkpoint"}));
  let result;
  for (let slice = 0; slice < 30; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: 1})});
    try {result = await task; break;}
    catch (error) {expect(error).toMatchObject({budget: "steps"});}
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok: true, returnValue: true});
});

it("validates pending array admission against its source element", async () => {
  const source = 'await 0;return [1,...[2]]';
  const initial = run(source);
  const before: RunSnapshot = JSON.parse(await dump(initial)); await initial;
  const task = run(source, {snapshot: before, budget: new Budget({arrayLength: 1})});
  await expect(task).rejects.toMatchObject({budget: "arrayLength"});
  const snapshot: RunSnapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const {restore} = await import("./restore.js");
  for (const change of ["index", "current", "phase"]) {
    const changed = structuredClone(snapshot), heap = changed.heap as Record<string, any>;
    const expression = Object.values(heap).flatMap(node => Object.values(node.expressionStates ?? {}))
      .find((state: any) => state.kind === "array" && state.phase === "admit") as any;
    if (change === "index") expression.index = 2;
    else if (change === "current") expression.current = 2;
    else delete expression.phase;
    expect(() => restore(changed, {source}), change).toThrow();
  }
});

it.each(['spread','elision'])('rejects noncanonical saved %s admission values',async kind=>{
  const source=kind==='spread'?'await 0;return [1,...[2]]':'await 0;return [1,,]';
  const initial=run(source);
  const before:RunSnapshot=JSON.parse(await dump(initial));await initial;
  const task=run(source,{snapshot:before,budget:new Budget({arrayLength:1})});
  await expect(task).rejects.toMatchObject({budget:'arrayLength'});
  const snapshot:RunSnapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const {restore}=await import('./restore.js');
  for(const change of kind==='spread'?['missing-kind','extra','undefined']:['extra']){
    const changed=structuredClone(snapshot),heap=changed.heap as Record<string,any>;
    const state=Object.values(heap).flatMap(node=>Object.values(node.expressionStates??{}))
      .find((state:any)=>state.kind==='array'&&state.phase==='admit') as any;
    if(change==='missing-kind')delete state.current.kind;
    else if(change==='extra')state.current.extra=1;
    else state.current.kind='undefined';
    expect(()=>restore(changed,{source}),change).toThrow();
  }
});
