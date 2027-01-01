import {expect, it, vi} from "vitest";
import {Budget, createRealm, dump, run} from "./index.js";

it.each([
  {name: "PlainDateTime", first: 2000, rest: ",1,2,3", field: "hour", expected: 3},
  {name: "Duration", first: 1, rest: "", field: "years", expected: 1}
])("retains Temporal.$name construction across memory admission failure", async ({name, first, rest, field, expected}) => {
  const source = `let count=0;const arg={valueOf(){count++;mark();return ${first}}};
    const result=new Temporal.${name}(arg${rest});
    return [result.${field},count,Object.getPrototypeOf(result)===Temporal.${name}.prototype];`;
  let budget = new Budget({dataSize: 1000000}), limit = 0;
  const mark = vi.fn(() => {limit = budget.peakDataSize;});
  expect(await run(source, {budget, bindings: {mark}})).toMatchObject({ok: true, returnValue: [expected, 1, true]});
  budget = new Budget({dataSize: limit});
  mark.mockClear();
  const task = run(source, {budget, bindings: {mark}});
  await expect(task).rejects.toMatchObject({budget: "dataSize"});
  expect(mark).toHaveBeenCalledOnce();
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  const heap = snapshot.heap as Record<string, any>;
  const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === `Temporal.${name}.create`);
  expect(frame).toBeDefined();
  expect(heap[frame.state.id].entries.phase).toBe("install");
  mark.mockImplementation(() => {throw new Error("Repeated completed constructor conversion");});
  for (let fork = 0; fork < 2; fork++)
    expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {mark}}))
      .toMatchObject({ok: true, returnValue: [expected, 1, true]});
  expect(mark).toHaveBeenCalledOnce();
});

const constructors = [
  {name: "Instant", args: "0n", field: "epochNanoseconds", expected: 0n},
  {name: "PlainTime", args: "3", field: "hour", expected: 3},
  {name: "PlainDate", args: "2000,1,2", field: "year", expected: 2000},
  {name: "PlainMonthDay", args: "1,2", field: "day", expected: 2},
  {name: "PlainYearMonth", args: "2000,1", field: "year", expected: 2000},
  {name: "ZonedDateTime", args: "0n,'UTC'", field: "epochNanoseconds", expected: 0n}
];

it.each(constructors.flatMap(entry => ["run", "extension", "module"].map(mode => ({...entry, mode}))))(
  "retains constructed $name during result admission in $mode", async ({name, args, field, expected, mode}) => {
    const options = mode === "extension" ? {extensions: []} : mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {};
    const source = `const args=[${args}];mark();const result=new Temporal.${name}(...args);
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
    const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === `Temporal.${name}.create`);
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

it.each(constructors.flatMap(entry => [false, true].map(classicScripts => ({...entry, classicScripts}))))(
  "retains constructed $name in a persistent realm (classic=$classicScripts)", async ({name, args, field, expected, classicScripts}) => {
    const source = `var args=[${args}];mark();var result=new Temporal.${name}(...args);`;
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
