import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";

const cases = [
  {type: "Instant", args: "0n", method: "toZonedDateTimeISO", input: "'UTC'", output: "ZonedDateTime", field: "year", expected: 1970},
  {type: "PlainDateTime", args: "2000,1,1", method: "toZonedDateTime", input: "'UTC'", output: "ZonedDateTime", field: "year", expected: 2000},
  {type: "PlainDate", args: "2000,1,1", method: "toZonedDateTime", input: "'UTC'", output: "ZonedDateTime", field: "year", expected: 2000},
  {type: "PlainDate", args: "2000,1,1", method: "toPlainDateTime", input: "'12:34'", output: "PlainDateTime", field: "hour", expected: 12},
  {type: "PlainDateTime", args: "2000,1,1", method: "round", input: "'hour'", output: "PlainDateTime", field: "hour", expected: 0},
  {type: "ZonedDateTime", args: "0n,'UTC'", method: "round", input: "'hour'", output: "ZonedDateTime", field: "hour", expected: 0},
  {type: "ZonedDateTime", args: "0n,'America/New_York'", method: "getTimeZoneTransition", input: "'next'", output: "ZonedDateTime", field: "hour", expected: 3},
  {type: "PlainYearMonth", args: "2000,1", method: "toPlainDate", input: "{day:1}", output: "PlainDate", field: "day", expected: 1},
  {type: "PlainMonthDay", args: "1,1", method: "toPlainDate", input: "{year:2000}", output: "PlainDate", field: "year", expected: 2000},
  {type: "PlainDate", args: "2000,1,1", method: "toPlainDateTime", input: "{get hour(){delete this.hour;mark();return 12}}", output: "PlainDateTime", field: "hour", expected: 12, getter: true}
];

it.each(cases.flatMap(entry => ["run", "extension", "module"].map(mode => ({...entry, mode}))))(
  "retains $type $method result through memory admission in $mode execution with $input",
  async ({type, args, method, input, output, field, expected, mode, getter}) => {
    const options = mode === "extension" ? {extensions: []} : mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {};
    const source = `let reads=0;const value=new Temporal.${type}(${args});${getter ? "" : "mark();"}
      const result=value.${method}((reads++,${input}));
      ${mode === "module" ? "export const answer=" : "return "}[result.${field},reads,Object.getPrototypeOf(result)===Temporal.${output}.prototype];`;
    let budget = new Budget({dataSize: 1000000}), limit = 0;
    const mark = vi.fn(() => {limit = budget.peakDataSize;});
    const baseline = await run(source, {...options, budget, bindings: {mark}});
    expect(baseline).toMatchObject({ok: true});
    expect(mode === "module" ? baseline.returnValue.answer : baseline.returnValue).toEqual([expected, 1, true]);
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
      expect(mode === "module" ? restored.returnValue.answer : restored.returnValue).toEqual([expected, 1, true]);
    }
    expect(mark).toHaveBeenCalledOnce();
  }
);
