import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";

const cases = [
  {type: "PlainDate", args: "2000,1,1", method: "withCalendar", input: "'gregory'", field: "calendarId", expected: "gregory"},
  {type: "PlainDateTime", args: "2000,1,1", method: "withCalendar", input: "'gregory'", field: "calendarId", expected: "gregory"},
  {type: "ZonedDateTime", args: "0n,'UTC'", method: "withCalendar", input: "'gregory'", field: "calendarId", expected: "gregory"},
  {type: "ZonedDateTime", args: "0n,'UTC'", method: "withTimeZone", input: "'Europe/Paris'", field: "timeZoneId", expected: "Europe/Paris"},
  {type: "PlainDateTime", args: "2000,1,1", method: "withPlainTime", input: "'12:34'", field: "hour", expected: 12},
  {type: "ZonedDateTime", args: "0n,'UTC'", method: "withPlainTime", input: "'12:34'", field: "hour", expected: 12}
];

it.each(cases)("retains $type $method result across memory admission failure", async ({type, args, method, input, field, expected}) => {
  const source = `let reads=0;const value=new Temporal.${type}(${args});mark();
    const result=value.${method}((reads++,${input}));
    return [result.${field},reads,Object.getPrototypeOf(result)===Temporal.${type}.prototype];`;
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
  const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === `Temporal.${type}.${method}`);
  expect(frame).toBeDefined();
  expect(heap[frame.state.id].entries.phase).toBe("install");
  mark.mockImplementation(() => {throw new Error("Repeated completed prefix");});
  for (let fork = 0; fork < 2; fork++)
    expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {mark}}))
      .toMatchObject({ok: true, returnValue: [expected, 1, true]});
  expect(mark).toHaveBeenCalledOnce();
});

it("retains the completed PlainDateTime.withPlainTime getter before memory admission", async () => {
  const source = `let reads=0;const value=new Temporal.PlainDateTime(2000,1,1);
    return [value.withPlainTime({get hour(){reads++;mark();return 3}}).hour,reads];`;
  let budget = new Budget({dataSize: 1000000}), limit = 0;
  const mark = vi.fn(() => {limit = budget.peakDataSize;});
  expect(await run(source, {budget, bindings: {mark}})).toMatchObject({ok: true, returnValue: [3, 1]});
  budget = new Budget({dataSize: limit});
  mark.mockClear();
  const task = run(source, {budget, bindings: {mark}});
  await expect(task).rejects.toMatchObject({budget: "dataSize"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  mark.mockImplementation(() => {throw new Error("Repeated completed getter");});
  for (let fork = 0; fork < 2; fork++)
    expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {mark}}))
      .toMatchObject({ok: true, returnValue: [3, 1]});
  expect(mark).toHaveBeenCalledOnce();
});

it.each(["extension", "module"])("resumes transformation memory admission through %s execution", async mode => {
  const options = mode === "extension" ? {extensions: []} : {sourceType: "module" as const, filename: "entry"};
  const source = `let reads=0;const value=new Temporal.PlainDateTime(2000,1,1);mark();
    const result=value.withCalendar((reads++,'gregory'));
    ${mode === "module" ? "export const answer=" : "return "}[result.calendarId,reads];`;
  let budget = new Budget({dataSize: 1000000}), limit = 0;
  const mark = vi.fn(() => {limit = budget.peakDataSize;});
  const baseline = await run(source, {...options, budget, bindings: {mark}});
  expect(baseline).toMatchObject({ok: true});
  expect(mode === "module" ? baseline.returnValue.answer : baseline.returnValue).toEqual(["gregory", 1]);
  budget = new Budget({dataSize: limit});
  mark.mockClear();
  const task = run(source, {...options, budget, bindings: {mark}});
  await expect(task).rejects.toMatchObject({budget: "dataSize"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(snapshot.execution ?? snapshot.moduleGraph).toBeDefined();
  mark.mockImplementation(() => {throw new Error("Repeated completed prefix");});
  for (let fork = 0; fork < 2; fork++) {
    const restored = await run(source, {...options, snapshot: structuredClone(snapshot), bindings: {mark}});
    expect(restored).toMatchObject({ok: true});
    expect(mode === "module" ? restored.returnValue.answer : restored.returnValue).toEqual(["gregory", 1]);
  }
  expect(mark).toHaveBeenCalledOnce();
});
