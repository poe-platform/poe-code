import {expect, it, vi} from "vitest";
import {Budget, createRealm, dump, run} from "./index.js";

const factories = [
  {name: "PlainTime", input: "'03:00'", field: "hour", expected: 3},
  {name: "PlainDate", input: "'2000-01-02'", field: "year", expected: 2000},
  {name: "PlainMonthDay", input: "'01-02'", field: "day", expected: 2},
  {name: "PlainYearMonth", input: "'2000-01'", field: "year", expected: 2000},
  {name: "PlainDateTime", input: "'2000-01-02T03:00'", field: "hour", expected: 3},
  {name: "Duration", input: "'P1Y'", field: "years", expected: 1}
];

it.each(factories.flatMap(entry => ["run", "extension", "module"].map(mode => ({...entry, mode}))))(
  "retains $name factory results during result admission in $mode", async ({name, input, field, expected, mode}) => {
    const options = mode === "extension" ? {extensions: []} : mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {};
    const source = `const input=${input};mark();const result=Temporal.${name}.from(input);
      ${mode === "module" ? "export const answer=" : "return "}[result.${field},Object.getPrototypeOf(result)===Temporal.${name}.prototype];`;
    let budget = new Budget({dataSize: 1000000}), limit = 0;
    const mark = vi.fn(() => {limit = budget.peakDataSize + 64;});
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
    const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === `Temporal.${name}.from`);
    expect(frame).toBeDefined();
    expect(heap[frame.state.id].entries.phase).toBe("done");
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
  "retains $name factory results in a persistent realm (classic=$classicScripts)", async ({name, input, field, expected, classicScripts}) => {
    const source = `var input=${input};mark();var result=Temporal.${name}.from(input);`;
    const read = `${classicScripts ? "" : "return "}[result.${field},Object.getPrototypeOf(result)===Temporal.${name}.prototype];`;
    let budget = new Budget({dataSize: 1000000}), limit = 0;
    const mark = vi.fn(() => {limit = budget.peakDataSize + 64;});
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
