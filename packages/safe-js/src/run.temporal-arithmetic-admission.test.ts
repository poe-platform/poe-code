import {expect, it, vi} from "vitest";
import {Budget, createRealm, dump, run} from "./index.js";

const cases = [
  {"type": "Instant", "args": "0n", "operation": "add", "expression": "value.add({hours:1})", "field": "epochNanoseconds"},
  {"type": "Instant", "args": "0n", "operation": "subtract", "expression": "value.subtract({hours:1})", "field": "epochNanoseconds"},
  {"type": "Instant", "args": "0n", "operation": "until", "expression": "value.until(value)", "field": "hours"},
  {"type": "Instant", "args": "0n", "operation": "since", "expression": "value.since(value)", "field": "hours"},
  {"type": "Instant", "args": "0n", "operation": "round", "expression": "value.round({smallestUnit:'hour'})", "field": "epochNanoseconds"},
  {"type": "Duration", "args": "0,0,0,1", "operation": "add", "expression": "value.add({days:1})", "field": "days"},
  {"type": "Duration", "args": "0,0,0,1", "operation": "subtract", "expression": "value.subtract({days:1})", "field": "days"},
  {"type": "PlainTime", "args": "12,34", "operation": "add", "expression": "value.add({hours:1})", "field": "hour"},
  {"type": "PlainTime", "args": "12,34", "operation": "subtract", "expression": "value.subtract({hours:1})", "field": "hour"},
  {"type": "PlainTime", "args": "12,34", "operation": "until", "expression": "value.until(value)", "field": "hours"},
  {"type": "PlainTime", "args": "12,34", "operation": "since", "expression": "value.since(value)", "field": "hours"},
  {"type": "PlainTime", "args": "12,34", "operation": "round", "expression": "value.round({smallestUnit:'hour'})", "field": "hour"},
  {"type": "PlainDate", "args": "2000,2,29", "operation": "add", "expression": "value.add({days:1})", "field": "year"},
  {"type": "PlainDate", "args": "2000,2,29", "operation": "subtract", "expression": "value.subtract({days:1})", "field": "year"},
  {"type": "PlainDate", "args": "2000,2,29", "operation": "until", "expression": "value.until(value)", "field": "hours"},
  {"type": "PlainDate", "args": "2000,2,29", "operation": "since", "expression": "value.since(value)", "field": "hours"},
  {"type": "PlainDateTime", "args": "2000,2,29,12,34", "operation": "until", "expression": "value.until(value)", "field": "hours"},
  {"type": "PlainDateTime", "args": "2000,2,29,12,34", "operation": "since", "expression": "value.since(value)", "field": "hours"},
  {"type": "PlainYearMonth", "args": "2000,2", "operation": "add", "expression": "value.add({months:1})", "field": "year"},
  {"type": "PlainYearMonth", "args": "2000,2", "operation": "subtract", "expression": "value.subtract({months:1})", "field": "year"},
  {"type": "PlainYearMonth", "args": "2000,2", "operation": "until", "expression": "value.until(value)", "field": "hours"},
  {"type": "PlainYearMonth", "args": "2000,2", "operation": "since", "expression": "value.since(value)", "field": "hours"},
  {"type": "ZonedDateTime", "args": "0n,'UTC'", "operation": "add", "expression": "value.add({days:1})", "field": "year"},
  {"type": "ZonedDateTime", "args": "0n,'UTC'", "operation": "subtract", "expression": "value.subtract({days:1})", "field": "year"},
  {"type": "ZonedDateTime", "args": "0n,'UTC'", "operation": "until", "expression": "value.until(value)", "field": "hours"},
  {"type": "ZonedDateTime", "args": "0n,'UTC'", "operation": "since", "expression": "value.since(value)", "field": "hours"}
];

it.each(cases.flatMap(entry => ["run", "extension", "module"].map(mode => ({...entry, mode}))))(
  "retains $type $operation arithmetic result through memory admission in $mode execution",
  async ({type, args, operation, expression, field, mode}) => {
    const options = mode === "extension" ? {extensions: []} : mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {};
    const output = operation === "until" || operation === "since" ? "Duration" : type;
    const source = `const value=new Temporal.${type}(${args});mark();const result=${expression};
      ${mode === "module" ? "export const answer=" : "return "}[result.${field},Object.getPrototypeOf(result)===Temporal.${output}.prototype];`;
    let budget = new Budget({dataSize: 1000000}), limit = 0;
    const mark = vi.fn(() => {limit = budget.peakDataSize;});
    const baseline = await run(source, {...options, budget, bindings: {mark}});
    expect(baseline).toMatchObject({ok: true});
    const expected = mode === "module" ? baseline.returnValue.answer : baseline.returnValue;
    expect(expected[1]).toBe(true);
    budget = new Budget({dataSize: limit});
    mark.mockClear();
    const task = run(source, {...options, budget, bindings: {mark}});
    await expect(task).rejects.toMatchObject({budget: "dataSize"});
    expect(mark).toHaveBeenCalledOnce();
    const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution ?? snapshot.moduleGraph).toBeDefined();
    mark.mockImplementation(() => {throw new Error("Repeated completed prefix");});
    for (let fork = 0; fork < 2; fork++) {
      const restored = await run(source, {...options, snapshot: structuredClone(snapshot), bindings: {mark}});
      expect(restored).toMatchObject({ok: true});
      expect(mode === "module" ? restored.returnValue.answer : restored.returnValue).toEqual(expected);
    }
    expect(mark).toHaveBeenCalledOnce();
  }
);

it.each(cases.flatMap(entry => [false, true].map(classicScripts => ({...entry, classicScripts}))))(
  "retains $type $operation arithmetic result in a persistent realm (classicScripts: $classicScripts)",
  async ({type, args, operation, expression, field, classicScripts}) => {
    const output = operation === "until" || operation === "since" ? "Duration" : type;
    const source = `const value=new Temporal.${type}(${args});mark();globalThis.answer=${expression};`;
    const read = `${classicScripts ? "" : "return "}[answer.${field},Object.getPrototypeOf(answer)===Temporal.${output}.prototype];`;
    let budget = new Budget({dataSize: 1000000}), limit = 0;
    const mark = vi.fn(() => {limit = budget.peakDataSize;});
    let realm = createRealm({classicScripts, budget, bindings: {mark}});
    try {
      expect(await realm.evaluate(source)).toMatchObject({ok: true});
      const baseline = await realm.evaluate(read);
      expect(baseline).toMatchObject({ok: true});
      expect(baseline.returnValue[1]).toBe(true);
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
        expect(await realm.evaluate(read)).toMatchObject({ok: true, returnValue: baseline.returnValue});
        await realm.close();
      }
      expect(mark).toHaveBeenCalledOnce();
    } finally {await realm.close();}
  }
);
