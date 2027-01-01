import {expect, it, vi} from "vitest";
import {Budget, createRealm, dump, run} from "./index.js";

const cases = [
  {name: "PlainTime", input: "'03:00'", change: "{hour:4}", field: "hour", expected: 4},
  {name: "PlainDate", input: "'2000-01-02'", change: "{year:2001}", field: "year", expected: 2001},
  {name: "PlainMonthDay", input: "'01-02'", change: "{day:3}", field: "day", expected: 3},
  {name: "PlainYearMonth", input: "'2000-01'", change: "{year:2001}", field: "year", expected: 2001},
  {name: "PlainDateTime", input: "'2000-01-02T03:00'", change: "{hour:4}", field: "hour", expected: 4},
  {name: "Duration", input: "'P1Y'", change: "{years:2}", field: "years", expected: 2},
  {name: "ZonedDateTime", input: "'1970-01-01T00:00Z[UTC]'", change: "{hour:4}", field: "hour", expected: 4}
];

it.each(cases.flatMap(entry => ["run", "extension", "module"].map(mode => ({...entry, mode}))))(
  "retains $name with results during result admission in $mode", async ({name, input, change, field, expected, mode}) => {
    const options = mode === "extension" ? {extensions: []} : mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {};
    const source = `const value=Temporal.${name}.from(${input}),input=${change};mark();const result=value.with(input);
      ${mode === "module" ? "export const answer=" : "return "}[result.${field},Object.getPrototypeOf(result)===Temporal.${name}.prototype];`;
    let budget = new Budget({dataSize: 1000000}), limit = 0;
    const mark = vi.fn(() => {limit = budget.peakDataSize;});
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
    const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === `Temporal.${name}.with`);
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

it.each(cases.flatMap(entry => [false, true].map(classicScripts => ({...entry, classicScripts}))))(
  "retains $name with results in a persistent realm (classic=$classicScripts)", async ({name, input, change, field, expected, classicScripts}) => {
    const source = `var value=Temporal.${name}.from(${input}),input=${change};mark();var result=value.with(input);`;
    const read = `${classicScripts ? "" : "return "}[result.${field},Object.getPrototypeOf(result)===Temporal.${name}.prototype];`;
    let budget = new Budget({dataSize: 1000000}), limit = 0;
    const mark = vi.fn(() => {limit = budget.peakDataSize + (classicScripts ? 16 : 0);});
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
      const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === `Temporal.${name}.with`);
      expect(frame).toBeDefined();
      expect(heap[frame.state.id].entries.phase).toBe("done");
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
