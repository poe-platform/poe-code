import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";
import {formatList} from "./interp/intl-listformat.js";

vi.mock("./interp/intl-listformat.js", async importOriginal => {
  const original = await importOriginal<typeof import("./interp/intl-listformat.js")>();
  return {...original, formatList: vi.fn(original.formatList)};
});

it.each(["format", "formatToParts"].flatMap(method => ["result", "phase", "index", "iterator", "property", "current"].map(field => ({method, field}))))(
  "rejects invalid ListFormat.$method output $field", async ({method, field}) => {
    vi.mocked(formatList).mockReset();
    const source = `return new Intl.ListFormat('en').${method}(['one','two']);`;
    const task = run(source, {budget: new Budget({stringLength: 6})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    const frame = Object.values(snapshot.heap as Record<string, any>).find(node =>
      node.kind === "reflection-frame" && node.operation === `Intl.ListFormat.${method}`);
    const state = snapshot.heap[frame.state.id].entries;
    if (field === "result") state.result = 1;
    else if (field === "phase") state.phase = "acquire";
    else if (field === "index") state.index = 1;
    else state[field] = state.strings;
    await expect(run(source, {snapshot})).rejects.toThrow();
  }
);

it.each([
  {method: "format", nested: false, expected: "one and two"},
  {method: "format", nested: true, expected: "one and two"},
  {method: "formatToParts", nested: false, expected: [
    {type: "element", value: "one"}, {type: "literal", value: " and "}, {type: "element", value: "two"}
  ]}
])("retains ListFormat.$method output without repeating iteration (nested=$nested)", async ({method, nested, expected}) => {
  const formatter = vi.mocked(formatList);
  formatter.mockClear();
  const invocation = `f.${method}(iterable,args++)`;
  const source = `effect();const f=new Intl.ListFormat('en');let gets=0,nexts=0,dones=0,values=0,closes=0,args=0,outer=0;
    const iterable={get [Symbol.iterator](){gets++;return function(){let i=0;return {
      next(){const n=i++;nexts++;return {get done(){dones++;return n===2},get value(){values++;return ['one','two'][n]}}},
      return(){closes++;return {done:true}}
    }}}};
    const result=${nested ? `String({toString(){outer++;return ${invocation}}})` : invocation};
    return [result,gets,nexts,dones,values,closes,args,outer,${method === "format" ? "true" : "Object.getPrototypeOf(result)===Array.prototype && result.every(p=>Object.getPrototypeOf(p)===Object.prototype)"}];`;
  const effect = vi.fn();
  try {
    const task = run(source, {bindings: {effect}, budget: new Budget({stringLength: 6})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    expect(formatter).toHaveBeenCalledOnce();
    expect(formatter.mock.results[0].value).toEqual(expected);
    let snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    formatter.mockImplementation(() => {throw new Error("Repeated native formatting");});
    for (let cycle = 0; cycle < 2; cycle++) {
      const task = run(source, {snapshot, bindings: {effect}, budget: new Budget({stringLength: 6})});
      await expect(task).rejects.toMatchObject({budget: "stringLength"});
      snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    }
    for (let fork = 0; fork < 2; fork++)
      expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {effect}}))
        .toMatchObject({ok: true, returnValue: [expected, 1, 3, 3, 2, 0, 1, nested ? 1 : 0, true]});
    expect(formatter).toHaveBeenCalledOnce();
    expect(effect).toHaveBeenCalledOnce();
  } finally {formatter.mockReset();}
});
