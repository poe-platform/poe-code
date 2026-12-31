import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "joined output", expression: '[{toString(){calls++;return 111111111}},{toString(){calls++;return 222222222}}].join()', expected: "111111111,222222222", calls: 2},
  {name: "Array.toString output", expression: '[111111111,222222222].toString()', expected: "111111111,222222222", calls: 0},
  {name: "ordinary element", expression: 'Array.prototype.join.call({length:1,get 0(){reads++;return {toString(){calls++;return 1e20}}}})', expected: "100000000000000000000", calls: 1},
  {name: "exotic element", expression: '[{[Symbol.toPrimitive](){calls++;return 1e20}}].join()', expected: "100000000000000000000", calls: 1},
  {name: "ordinary separator", expression: '[1,2].join({toString(){calls++;return 1e20}})', expected: "11000000000000000000002", calls: 1},
  {name: "exotic separator", expression: '[1,2].join({[Symbol.toPrimitive](){calls++;return 1e20}})', expected: "11000000000000000000002", calls: 1},
  {name: "empty array separator", expression: '[].join({toString(){calls++;return 1e20}})', expected: "", calls: 1},
  {name: "cycle before output", expression: '(a.push(a,111111111,222222222),a.join())', expected: ",111111111,222222222", calls: 0}
])("retains $name across repeated string-budget failures", async ({name, expression, expected, calls}) => {
  const source = `effect();let calls=0,reads=0;const a=[];const text=${expression};return [text,calls,reads];`;
  const effect = vi.fn();
  let snapshot: RunSnapshot | undefined;
  for (let failure = 0; failure < 2; failure++) {
    const task = run(source, {snapshot, bindings: {effect}, budget: new Budget({stringLength: 10})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    expect(effect).toHaveBeenCalledOnce();
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot!.execution).toBeDefined();
  }
  for (let cycle = 0; cycle < 2; cycle++)
    expect(await run(source, {snapshot, bindings: {effect}})).toMatchObject({ok: true, returnValue: [expected, calls, name === "ordinary element" ? 1 : 0]});
  expect(effect).toHaveBeenCalledOnce();
  if (name === "ordinary element") {
    const frame = Object.values(snapshot!.heap as Record<string, any>).find(node =>
      node.kind === "native-string-frame" && node.phase === "value-admit");
    frame.value = 42;
    await expect(run(source, {snapshot, bindings: {effect}})).rejects.toThrow("Invalid saved Array join text");
  }
});

it("does not allocate a default separator for an empty array", async () => {
  expect(await run("return [].join();", {budget: new Budget({stringLength: 0})}))
    .toMatchObject({ok: true, returnValue: ""});
});
