import {expect, it, vi} from "vitest";
import {Budget, createRealm, dump, run, type RunSnapshot} from "./index.js";

it.each(["run", "extension", "module"])("retains Date.toTemporalInstant across memory admission in %s", async mode => {
  const options = mode === "extension" ? {extensions: []} : mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {};
  const source = `const date=new Date(-1);mark();const result=date.toTemporalInstant();
    ${mode === "module" ? "export const answer=" : "return "}[result.epochNanoseconds===-1000000n,Object.getPrototypeOf(result)===Temporal.Instant.prototype];`;
  let budget = new Budget({dataSize: 1000000}), limit = 0;
  const mark = vi.fn(() => {limit = budget.peakDataSize;});
  const baseline = await run(source, {...options, budget, bindings: {mark}});
  expect(baseline).toMatchObject({ok: true});
  expect(mode === "module" ? baseline.returnValue.answer : baseline.returnValue).toEqual([true, true]);
  budget = new Budget({dataSize: limit});
  mark.mockClear();
  const task = run(source, {...options, budget, bindings: {mark}});
  await expect(task).rejects.toMatchObject({budget: "dataSize"});
  expect(mark).toHaveBeenCalledOnce();
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(snapshot.execution ?? snapshot.moduleGraph).toBeDefined();
  const heap = snapshot.heap as Record<string, any>;
  const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === "Date.toTemporalInstant");
  expect(frame).toBeDefined();
  expect(heap[heap[frame.state.id].entries.result.id].kind).toBe("guest-temporal-instant");
  mark.mockImplementation(() => {throw new Error("Repeated completed prefix");});
  for (let fork = 0; fork < 2; fork++) {
    const restored = await run(source, {...options, snapshot: structuredClone(snapshot), bindings: {mark}});
    expect(restored).toMatchObject({ok: true});
    expect(mode === "module" ? restored.returnValue.answer : restored.returnValue).toEqual([true, true]);
  }
  expect(mark).toHaveBeenCalledOnce();
  if (mode === "run") {
    for (const change of ["missing result", "wrong result", "lookup depth", "frame phase"]) {
      const invalid = structuredClone(snapshot), records = invalid.heap as Record<string, any>;
      const saved = Object.values(records).find(node => node.kind === "reflection-frame" && node.operation === "Date.toTemporalInstant")!;
      const state = records[saved.state.id].entries;
      if (change === "missing result") delete state.result;
      if (change === "wrong result") state.result = null;
      if (change === "lookup depth") records[state.lookup.id].entries.depth = -1;
      if (change === "frame phase") saved.phase = "read";
      await expect(run(source, {snapshot: invalid, bindings: {mark}}), change).rejects.toMatchObject({name: "SnapshotValidationError"});
    }
  }
});

it("resumes a captured Date conversion method through one-step slices", async () => {
  const source = `const date=new Date(-1),convert=date.toTemporalInstant;
    delete Date.prototype.toTemporalInstant;mark();
    const result=convert.call(date);return [result.epochNanoseconds,Object.getPrototypeOf(result)===Temporal.Instant.prototype];`;
  const mark = vi.fn();
  let snapshot: RunSnapshot | undefined, result;
  for (let slice = 0; slice < 100; slice++) {
    const task = run(source, {snapshot, bindings: {mark}, budget: new Budget({maxSteps: 1})});
    try {result = await task; break;} catch (error) {expect(error).toMatchObject({budget: "steps"});}
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot!.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok: true, returnValue: [-1000000n, true]});
  expect(mark).toHaveBeenCalledOnce();
});

it.each([false, true])("retains Date.toTemporalInstant in a persistent realm (classic=%s)", async classicScripts => {
  const source = "var date=new Date(-1);mark();var result=date.toTemporalInstant();";
  const read = `${classicScripts ? "" : "return "}[result.epochNanoseconds===-1000000n,Object.getPrototypeOf(result)===Temporal.Instant.prototype];`;
  let budget = new Budget({dataSize: 1000000}), limit = 0;
  const mark = vi.fn(() => {limit = budget.peakDataSize;});
  let realm = createRealm({classicScripts, budget, bindings: {mark}});
  try {
    expect(await realm.evaluate(source)).toMatchObject({ok: true});
    expect(await realm.evaluate(read)).toMatchObject({ok: true, returnValue: [true, true]});
    await realm.close();
    budget = new Budget({dataSize: limit});
    mark.mockClear();
    realm = createRealm({classicScripts, budget, bindings: {mark}});
    await expect(realm.evaluate(source)).rejects.toMatchObject({budget: "dataSize"});
    expect(mark).toHaveBeenCalledOnce();
    const snapshot = JSON.parse(await dump(realm, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    await realm.close();
    mark.mockImplementation(() => {throw new Error("Repeated completed prefix");});
    for (let fork = 0; fork < 2; fork++) {
      realm = createRealm({snapshot: structuredClone(snapshot), bindings: {mark}});
      expect(await realm.evaluate(read)).toMatchObject({ok: true, returnValue: [true, true]});
      await realm.close();
    }
    expect(mark).toHaveBeenCalledOnce();
  } finally {await realm.close();}
});
