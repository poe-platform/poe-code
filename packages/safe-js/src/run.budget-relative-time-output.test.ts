import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";
import {formatRelativeTime} from "./interp/intl-relativetimeformat.js";

vi.mock("./interp/intl-relativetimeformat.js", async importOriginal => {
  const original = await importOriginal<typeof import("./interp/intl-relativetimeformat.js")>();
  return {...original, formatRelativeTime: vi.fn(original.formatRelativeTime)};
});

it.each([
  {method: "format", amount: 2, unit: "quarter", numeric: "always", expected: "in 2 quarters"},
  {method: "format", amount: 2, unit: "quarter", numeric: "always", expected: "in 2 quarters", nested: true},
  {method: "format", amount: -1, unit: "day", numeric: "auto", expected: "yesterday"},
  {method: "formatToParts", amount: 2, unit: "quarter", numeric: "always", expected: [
    {type: "literal", value: "in "}, {type: "integer", value: "2", unit: "quarter"}, {type: "literal", value: " quarters"}
  ]},
  {method: "formatToParts", amount: -1, unit: "day", numeric: "auto", expected: [{type: "literal", value: "yesterday"}]}
])("retains RelativeTimeFormat.$method output ($unit, $numeric, nested=$nested)", async ({method, amount, unit, numeric, expected, nested}) => {
  const formatter = vi.mocked(formatRelativeTime);
  formatter.mockClear();
  const invocation = `f.${method}({valueOf(){numbers++;return ${amount}}},target.unit,args++)`;
  const source = `effect();const f=new Intl.RelativeTimeFormat('en',{numeric:'${numeric}'});let numbers=0,units=0,reads=0,args=0,outer=0;
    const target={get unit(){reads++;return {toString(){units++;return '${unit}'}}}};
    const result=${nested ? `String({toString(){outer++;return ${invocation}}})` : invocation};
    return [result,numbers,units,reads,args,outer,${method === "format" ? "true" : "Object.getPrototypeOf(result)===Array.prototype && result.every(p=>Object.getPrototypeOf(p)===Object.prototype)"}];`;
  const effect = vi.fn();
  try {
    const task = run(source, {bindings: {effect}, budget: new Budget({stringLength: 8})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    expect(formatter).toHaveBeenCalledOnce();
    expect(formatter.mock.results[0].value).toEqual(expected);
    let snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    formatter.mockImplementation(() => {throw new Error("Repeated native formatting");});
    for (let cycle = 0; cycle < 2; cycle++) {
      const task = run(source, {snapshot, bindings: {effect}, budget: new Budget({stringLength: 8})});
      await expect(task).rejects.toMatchObject({budget: "stringLength"});
      snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    }
    for (let fork = 0; fork < 2; fork++)
      expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {effect}}))
        .toMatchObject({ok: true, returnValue: [expected, 1, 1, 1, 1, nested ? 1 : 0, true]});
    expect(formatter).toHaveBeenCalledOnce();
    expect(effect).toHaveBeenCalledOnce();
  } finally {formatter.mockReset();}
});

it.each(["format", "formatToParts"].flatMap(method => ["result", "phase", "index", "unit", "value"].map(field => ({method, field}))))(
  "rejects invalid RelativeTimeFormat.$method output $field", async ({method, field}) => {
    vi.mocked(formatRelativeTime).mockReset();
    const source = `return new Intl.RelativeTimeFormat('en').${method}(2,'quarter');`;
    const task = run(source, {budget: new Budget({stringLength: 8})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    const frame = Object.values(snapshot.heap as Record<string, any>).find(node =>
      node.kind === "reflection-frame" && node.operation === `Intl.RelativeTimeFormat.${method}`);
    const state = snapshot.heap[frame.state.id].entries;
    if (field === "result") state.result = 1;
    else if (field === "phase") {state.phase = "admit";state.index = 0;}
    else if (field === "index") state.index = 0;
    else delete state[field];
    await expect(run(source, {snapshot})).rejects.toThrow();
  }
);
