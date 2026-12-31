import {expect, it, vi} from "vitest";
import {Budget, dump, restore, run} from "./index.js";

const cases = [
  {name: "fulfilled status", expression: "Promise.allSettled([1])", expected: [{status: "fulfilled", value: 1}]},
  {name: "rejected status", expression: "Promise.allSettled([Promise.reject(2)])", expected: [{status: "rejected", reason: 2}]},
  {name: "empty rejection", expression: "Promise.any([])", expected: ["AggregateError", []]},
  {name: "aggregate rejection", expression: "Promise.any([Promise.reject(3)])", expected: ["AggregateError", [3]]}
];
it.each(cases.flatMap(test => [false, true].map(extension => ({...test, extension}))))(
  "resumes $name output admission (extension=$extension)", async ({expression, expected, extension}) => {
    const source = `mark();try {return await ${expression};} catch(error) {return [error.name,error.errors];}`;
    const mark = vi.fn();
    let snapshot;
    for (let cycle = 0; cycle < 2; cycle++) {
      const execution = run(source, {snapshot, budget: new Budget({stringLength: 7}),
        extensions: extension ? [] : undefined, bindings: {mark}});
      await expect(execution).rejects.toMatchObject({code: "budgetExceeded", budget: "stringLength"});
      snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
      expect(snapshot.execution).toBeDefined();
      expect(mark).toHaveBeenCalledOnce();
    }
    expect(await run(source, {snapshot, budget: new Budget({stringLength: 128}),
      extensions: extension ? [] : undefined, bindings: {mark}}))
      .toMatchObject({ok: true, returnValue: expected});
    expect(mark).toHaveBeenCalledOnce();
  }
);

it.each([
  {name: "status", expression: "Promise.allSettled([1])", operation: "Promise.aggregate"},
  {name: "empty error", expression: "Promise.any([])", operation: "Promise.any"},
  {name: "error", expression: "Promise.any([Promise.reject(1)])", operation: "Promise.aggregate"}
])("rejects inconsistent $name admission frames", async ({expression, operation}) => {
  const source = `return await ${expression};`;
  const execution = run(source, {budget: new Budget({stringLength: 7})});
  await expect(execution).rejects.toMatchObject({code: "budgetExceeded"});
  const saved = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
  for (const mutation of ["value", "field", "count", "method", "called"]) {
    const snapshot = structuredClone(saved);
    const nodes = Object.keys(snapshot.heap).map(id => snapshot.heap[id]);
    const frame = nodes.find(node => node.kind === "reflection-frame" && node.operation === operation);
    expect(frame).toBeDefined();
    const progress = snapshot.heap[frame.state.id].entries;
    const aggregate = nodes.find(node => node.kind === "promise-aggregate");
    if (mutation === "value") progress.value = 1;
    else if (mutation === "field") progress.extra = true;
    else if (mutation === "method") aggregate.method = "race";
    else if (mutation === "count") aggregate.remaining = aggregate.remaining === 0 ? 1 : 0;
    else if (operation === "Promise.aggregate") {
      const entry = nodes.find(node => node.kind === "aggregate-entry");
      entry.called = !entry.called;
    } else progress.phase = "finish";
    expect(() => restore(snapshot, {source})).toThrow();
  }
});
