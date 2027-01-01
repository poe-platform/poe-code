import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";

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
