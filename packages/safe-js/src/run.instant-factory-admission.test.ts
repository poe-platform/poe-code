import {expect, it, vi} from "vitest";
import {Budget, createRealm, dump, run} from "./index.js";

const factories = [
  {name: "from", input: "'1970-01-01T00:00Z'", expected: 0n, extra: 128, classicExtra: 128},
  {name: "fromEpochMilliseconds", input: "1", expected: 1000000n, extra: 128, classicExtra: 128},
  {name: "fromEpochNanoseconds", input: "1n", expected: 1n, extra: 128, classicExtra: 128},
  {name: "from", input: "new Temporal.Instant(1n)", expected: 1n, extra: 16, classicExtra: 80}
];

it.each(factories.flatMap(entry => ["run", "extension", "module"].map(mode => ({...entry, mode}))))(
  "retains $name($input) factory results during result admission in $mode", async ({name, input, expected, extra, mode}) => {
    const options = mode === "extension" ? {extensions: []} : mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {};
    const source = `const input=${input};mark();const result=Temporal.Instant.${name}(input);
      ${mode === "module" ? "export const answer=" : "return "}[result.epochNanoseconds,Object.getPrototypeOf(result)===Temporal.Instant.prototype];`;
    let budget = new Budget({dataSize: 1000000}), limit = 0;
    const mark = vi.fn(() => {limit = budget.peakDataSize + extra;});
    const baseline = await run(source, {...options, budget, bindings: {mark}});
    expect(baseline).toMatchObject({ok: true});
    expect(mode === "module" ? baseline.returnValue.answer : baseline.returnValue).toEqual([expected, true]);
    budget = new Budget({dataSize: limit});
    mark.mockClear();
    const task = run(source, {...options, budget, bindings: {mark}});
    await expect(task).rejects.toMatchObject({budget: "dataSize"});
    expect(mark).toHaveBeenCalledOnce();
    const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution ?? snapshot.moduleGraph).toBeDefined();
    const heap = snapshot.heap as Record<string, any>;
    const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === `Temporal.Instant.${name}`);
    expect(frame).toBeDefined();
    expect(heap[frame.state.id].entries.phase).toBe("install");
    mark.mockImplementation(() => {throw new Error("Repeated completed prefix");});
    for (let fork = 0; fork < 2; fork++) {
      const restored = await run(source, {...options, snapshot: structuredClone(snapshot), bindings: {mark}});
      expect(restored).toMatchObject({ok: true});
      expect(mode === "module" ? restored.returnValue.answer : restored.returnValue).toEqual([expected, true]);
    }
    expect(mark).toHaveBeenCalledOnce();
  }
);

it.each(factories.flatMap(entry => [false, true].map(classicScripts => ({...entry, classicScripts}))))(
  "retains $name($input) factory results in a persistent realm (classic=$classicScripts)", async ({name, input, expected, extra, classicExtra, classicScripts}) => {
    const source = `var input=${input};mark();var result=Temporal.Instant.${name}(input);`;
    const read = `${classicScripts ? "" : "return "}[result.epochNanoseconds,Object.getPrototypeOf(result)===Temporal.Instant.prototype];`;
    let budget = new Budget({dataSize: 1000000}), limit = 0;
    const mark = vi.fn(() => {limit = budget.peakDataSize + (classicScripts ? classicExtra : extra);});
    let realm = createRealm({classicScripts, budget, bindings: {mark}});
    try {
      expect(await realm.evaluate(source)).toMatchObject({ok: true});
      expect(await realm.evaluate(read)).toMatchObject({ok: true, returnValue: [expected, true]});
      await realm.close();
      budget = new Budget({dataSize: limit});
      mark.mockClear();
      realm = createRealm({classicScripts, budget, bindings: {mark}});
      await expect(realm.evaluate(source)).rejects.toMatchObject({budget: "dataSize"});
      expect(mark).toHaveBeenCalledOnce();
      const snapshot = JSON.parse(await dump(realm, {onFailure: "checkpoint"}));
      expect(snapshot.execution).toBeDefined();
      const heap = snapshot.heap as Record<string, any>;
      const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === `Temporal.Instant.${name}`);
      expect(frame).toBeDefined();
      expect(heap[frame.state.id].entries.phase).toBe("install");
      await realm.close();
      mark.mockImplementation(() => {throw new Error("Repeated completed prefix");});
      for (let fork = 0; fork < 2; fork++) {
        realm = createRealm({snapshot: structuredClone(snapshot), bindings: {mark}});
        expect(await realm.evaluate(read)).toMatchObject({ok: true, returnValue: [expected, true]});
        await realm.close();
      }
      expect(mark).toHaveBeenCalledOnce();
    } finally {await realm.close();}
  }
);
