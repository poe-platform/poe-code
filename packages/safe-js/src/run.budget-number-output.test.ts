import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {method: "toString", value: "1e20", argument: 10, expected: "100000000000000000000"},
  {method: "toFixed", value: "1", argument: 20, expected: "1.00000000000000000000"},
  {method: "toExponential", value: "1", argument: 20, expected: "1.00000000000000000000e+0"},
  {method: "toPrecision", value: "1", argument: 20, expected: "1.0000000000000000000"}
])("retains Number.$method output and completed argument conversions after string budget failures", async ({method, value, argument, expected}) => {
  const source = `effect();let reads=0,conversions=0;
    const argument={get valueOf(){reads++;return ()=>{conversions++;return ${argument};}}};
    const text=(${value}).${method}(argument);return [text,reads,conversions];`;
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
    expect(await run(source, {snapshot, bindings: {effect}})).toMatchObject({ok: true, returnValue: [expected, 1, 1]});
  expect(effect).toHaveBeenCalledOnce();
  const heap = snapshot!.heap as Record<string, any>;
  const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === `Number.${method}`);
  heap[frame.state.id].entries.result = 1;
  await expect(run(source, {snapshot, bindings: {effect}})).rejects.toThrow("Invalid Number formatting conversion");
});

it.each(["(1e20).toString()", "JSON.stringify({},[new Number(1e20)])"])("resumes %s after primitive Number output admission fails", async expression => {
  const source = `effect();return ${expression};`, effect = vi.fn();
  const task = run(source, {bindings: {effect}, budget: new Budget({stringLength: 10})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  expect(await run(source, {snapshot, bindings: {effect}})).toMatchObject({
    ok: true, returnValue: expression.startsWith("JSON") ? "{}" : "100000000000000000000"
  });
  expect(effect).toHaveBeenCalledOnce();
});
