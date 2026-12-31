import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";
import {formatNumberValue} from "./interp/intl-numberformat.js";

vi.mock("./interp/intl-numberformat.js", async importOriginal => {
  const original = await importOriginal<typeof import("./interp/intl-numberformat.js")>();
  return {...original, formatNumberValue: vi.fn(original.formatNumberValue)};
});

it.each(["format", "formatToParts", "formatRange", "formatRangeToParts"].flatMap(method =>
  ["result", "index", "values", "current"].map(field => ({method, field}))))(
  "rejects invalid NumberFormat.$method output $field", async ({method, field}) => {
    vi.mocked(formatNumberValue).mockReset();
    const range = method.includes("Range");
    const source = `return new Intl.NumberFormat('en').${method}(${range ? "1,2" : "123456789"});`;
    const task = run(source, {budget: new Budget({stringLength: 2})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    const frame = Object.values(snapshot.heap as Record<string, any>).find(node =>
      node.kind === "reflection-frame" && node.operation === `Intl.NumberFormat.${method}`);
    const state = snapshot.heap[frame.state.id].entries;
    if (field === "result") state.result = 1;
    else if (field === "index") state.index = 0;
    else if (field === "values") snapshot.heap[state.values.id].items.pop();
    else state.current = state.values;
    await expect(run(source, {snapshot})).rejects.toThrow();
  }
);

it.each([
  {method: "format", first: 123456789, limit: 6, expected: "123,456,789"},
  {method: "format", first: 123456789, limit: 6, expected: "123,456,789", bound: true},
  {method: "format", first: 123456789, limit: 6, expected: "123,456,789", nested: true},
  {method: "formatToParts", first: 123, limit: 6, expected: [{type: "integer", value: "123"}]},
  {method: "formatRange", first: 1, limit: 2, expected: "1–2"},
  {method: "formatRangeToParts", first: 1, limit: 6, expected: [
    {type: "integer", value: "1", source: "startRange"}, {type: "literal", value: "–", source: "shared"},
    {type: "integer", value: "2", source: "endRange"}
  ]},
  {method: "format", first: 2, limit: 6, portable: true, expected: "2 bytes"},
  {method: "formatToParts", first: 2, limit: 6, portable: true, expected: [
    {type: "integer", value: "2"}, {type: "literal", value: " "}, {type: "unit", value: "bytes"}
  ]}
])("retains NumberFormat.$method output (portable=$portable, bound=$bound, nested=$nested)", async ({method, first, limit, expected, portable, bound, nested}) => {
  const formatter = vi.mocked(formatNumberValue);
  formatter.mockClear();
  const range = method.includes("Range");
  const invocation = `${bound ? "format.call({}," : `f.${method}(`}target.first${range ? ",target.second" : ""},args++)`;
  const source = `effect();const f=new Intl.NumberFormat('en'${portable ? ",{style:'unit',unit:'byte',unitDisplay:'long'}" : ""});let reads=0,calls=0,args=0,outer=0;
    ${bound ? "const format=f.format;" : ""}
    const target={get first(){reads++;return {valueOf(){calls++;return ${first}}}},get second(){reads++;return {valueOf(){calls++;return 2}}}};
    const result=${nested ? `String({toString(){outer++;return ${invocation}}})` : invocation};
    return [result,reads,calls,args,outer,${method.endsWith("ToParts") ? "Object.getPrototypeOf(result)===Array.prototype && result.every(p=>Object.getPrototypeOf(p)===Object.prototype)" : "true"}];`;
  const effect = vi.fn();
  try {
    const task = run(source, {bindings: {effect}, budget: new Budget({stringLength: limit})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    expect(formatter).toHaveBeenCalledOnce();
    expect(formatter.mock.results[0].value).toEqual(expected);
    let snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    formatter.mockImplementation(() => {throw new Error("Repeated number formatting");});
    for (let cycle = 0; cycle < 2; cycle++) {
      const task = run(source, {snapshot, bindings: {effect}, budget: new Budget({stringLength: limit})});
      await expect(task).rejects.toMatchObject({budget: "stringLength"});
      snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    }
    for (let fork = 0; fork < 2; fork++)
      expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {effect}}))
        .toMatchObject({ok: true, returnValue: [expected, range ? 2 : 1, range ? 2 : 1, 1, nested ? 1 : 0, true]});
    expect(formatter).toHaveBeenCalledOnce();
    expect(effect).toHaveBeenCalledOnce();
  } finally {formatter.mockReset();}
});
