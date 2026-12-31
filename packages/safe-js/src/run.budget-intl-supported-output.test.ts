import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";

const query = vi.hoisted(() => vi.spyOn(Intl, "supportedValuesOf"));

it.each([
  {key: "calendar", budget: "stringLength", limit: 8},
  {key: "collation", budget: "arrayLength", limit: 1},
  {key: "currency", budget: "arrayLength", limit: 1},
  {key: "numberingSystem", budget: "arrayLength", limit: 1},
  {key: "timeZone", budget: "stringLength", limit: 8},
  {key: "unit", budget: "stringLength", limit: 4}
] as const)("retains supported $key output across admission failures", async ({key, budget, limit}) => {
  const effect = vi.fn();
  const source = `effect();let reads=0,calls=0,args=0;const target={get key(){reads++;return {toString(){calls++;return '${key}'}}}};await 0;
    const result=Intl.supportedValuesOf((args++,target.key));return [result,reads,calls,args,Object.getPrototypeOf(result)===Array.prototype];`;
  try {
    query.mockReset();
    const initial = run(source, {bindings: {effect}});
    let snapshot = JSON.parse(await dump(initial));
    const expected = await initial;
    expect(expected.ok).toBe(true);
    expect((expected.returnValue as unknown[]).slice(1)).toEqual([1, 1, 1, true]);
    query.mockClear();
    const task = run(source, {snapshot, bindings: {effect}, budget: new Budget({[budget]: limit})});
    await expect(task).rejects.toMatchObject({budget});
    expect(query).toHaveBeenCalledOnce();
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    query.mockImplementation(() => {throw new Error("Repeated supported-values query");});
    if (budget === "arrayLength")
      await expect(run(source, {snapshot, bindings: {effect}, budget: new Budget({arrayLength: limit})}))
        .rejects.toMatchObject({name: "SnapshotValidationError"});
    else for (let cycle = 0; cycle < 2; cycle++) {
      const task = run(source, {snapshot, bindings: {effect}, budget: new Budget({[budget]: limit})});
      await expect(task).rejects.toMatchObject({budget});
      snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    }
    for (let fork = 0; fork < 2; fork++)
      expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {effect}}))
        .toMatchObject({ok: true, returnValue: expected.returnValue});
    expect(query).toHaveBeenCalledOnce();
    expect(effect).toHaveBeenCalledOnce();
  } finally {query.mockReset();}
});

it.each(["result", "index", "phase", "text", "key"])("rejects invalid supported-values output %s", async field => {
  query.mockReset();
  const source = "return Intl.supportedValuesOf('unit');";
  const task = run(source, {budget: new Budget({stringLength: 4})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const frame = Object.values(snapshot.heap as Record<string, any>).find(node =>
    node.kind === "reflection-frame" && node.operation === "Intl.supportedValuesOf");
  const state = snapshot.heap[frame.state.id].entries;
  if (field === "result") state.result = 1;
  else if (field === "index") state.index = 0;
  else if (field === "phase") state.phase = "convert";
  else if (field === "text") delete state.text;
  else state.text = "nope";
  await expect(run(source, {snapshot})).rejects.toMatchObject({name: "SnapshotValidationError"});
});

it("retains supported-values output through an indirect call inside String conversion", async () => {
  const effect = vi.fn();
  const source = `effect();let calls=0,args=0;await 0;
    const text=String({toString(){calls++;return Intl.supportedValuesOf.call(null,(args++,'unit')).join(',')}});
    return [text,calls,args];`;
  try {
    query.mockReset();
    const initial = run(source, {bindings: {effect}}), before = JSON.parse(await dump(initial)), expected = await initial;
    expect(expected.ok).toBe(true);
    query.mockClear();
    const task = run(source, {snapshot: before, bindings: {effect}, budget: new Budget({stringLength: 4})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    query.mockImplementation(() => {throw new Error("Repeated supported-values query");});
    for (let fork = 0; fork < 2; fork++)
      expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {effect}})).toMatchObject({ok: true, returnValue: expected.returnValue});
    expect(query).toHaveBeenCalledOnce();
    expect(effect).toHaveBeenCalledOnce();
  } finally {query.mockReset();}
});
