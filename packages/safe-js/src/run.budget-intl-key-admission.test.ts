import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";

it.each([
  {kind: "primitive", input: "key", key: "numberingSystem", calls: 0},
  {kind: "ordinary", input: "{toString(){calls++;return key}}", key: "numberingSystem", calls: 1},
  {kind: "exotic", input: "{[Symbol.toPrimitive](hint){calls++;if(hint!=='string')throw 1;return key}}", key: "calendar", calls: 1},
  {kind: "fallback", input: "{toString(){calls++;return {}},valueOf(){calls++;return key}}", key: "timeZone", calls: 2},
  {kind: "invalid", input: "{toString(){calls++;return key}}", key: "invalid-key", calls: 1},
  {kind: "nested", input: "{toString(){calls++;return key}}", key: "numberingSystem", calls: 1}
])("retains completed $kind supported-values key conversion", async ({kind, input, key, calls}) => {
  const effect = vi.fn(), stringLength = key.length - 1;
  const source = `effect();const key='${key}';let calls=0,reads=0,args=0,outer=0;
    const target={get input(){reads++;return ${input}}};await 0;
    try {const result=${kind === "nested" ? "String({toString(){outer++;return Intl.supportedValuesOf((args++,target.input)).join(',')}})" : "Intl.supportedValuesOf((args++,target.input))"};
    return [result,calls,reads,args,outer]}catch(e){return [e.name,calls,reads,args,outer]}`;
  const initial = run(source, {bindings: {effect}});
  let snapshot = JSON.parse(await dump(initial));
  const expected = await initial;
  expect(expected.ok).toBe(true);
  expect((expected.returnValue as unknown[]).slice(1)).toEqual([calls, 1, 1, kind === "nested" ? 1 : 0]);
  for (let cycle = 0; cycle < 3; cycle++) {
    const task = run(source, {snapshot, bindings: {effect}, budget: new Budget({stringLength})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  for (let fork = 0; fork < 2; fork++)
    expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {effect}}))
      .toMatchObject({ok: true, returnValue: expected.returnValue});
  expect(effect).toHaveBeenCalledOnce();
});

it.each(["text", "index", "output"])("rejects invalid supported-values admission %s", async field => {
  const source = "const key='numberingSystem';await 0;return Intl.supportedValuesOf(key);";
  const initial = run(source), before = JSON.parse(await dump(initial));
  await initial;
  const task = run(source, {snapshot: before, budget: new Budget({stringLength: 14})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const frame = Object.values(snapshot.heap as Record<string, any>).find(node =>
    node.kind === "reflection-frame" && node.operation === "Intl.supportedValuesOf");
  const state = snapshot.heap[frame.state.id].entries;
  expect(state.phase).toBe("admit");
  if (field === "text") delete state.text;
  else if (field === "index") state.index = 1;
  else state.result = 1;
  await expect(run(source, {snapshot})).rejects.toThrow(field === "output" ? "Invalid supported values output" : "Invalid supported values admission");
});
