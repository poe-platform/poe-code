import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";
import {formatDateTimeValue} from "./interp/intl-datetimeformat.js";

vi.mock("./interp/intl-datetimeformat.js", async importOriginal => {
  const original = await importOriginal<typeof import("./interp/intl-datetimeformat.js")>();
  return {...original, formatDateTimeValue: vi.fn(original.formatDateTimeValue)};
});

it.each(["format", "formatToParts", "formatRange", "formatRangeToParts"].flatMap(method =>
  ["result", "index", "values", "phase"].map(field => ({method, field}))))(
  "rejects invalid DateTimeFormat.$method output $field", async ({method, field}) => {
    vi.mocked(formatDateTimeValue).mockReset();
    const source = `return new Intl.DateTimeFormat('en',{timeZone:'UTC'}).${method}(0,86400000);`;
    const task = run(source, {budget: new Budget({stringLength: 6})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    const frame = Object.values(snapshot.heap as Record<string, any>).find(node =>
      node.kind === "reflection-frame" && node.operation === `Intl.DateTimeFormat.${method}`);
    const state = snapshot.heap[frame.state.id].entries;
    if (field === "result") state.result = 1;
    else if (field === "index") state.index = 0;
    else if (field === "values") snapshot.heap[state.values.id].items.pop();
    else frame.phase = "read";
    await expect(run(source, {snapshot})).rejects.toThrow();
  }
);

const dateParts = [
  {type: "month", value: "1"}, {type: "literal", value: "/"}, {type: "day", value: "1"},
  {type: "literal", value: "/"}, {type: "year", value: "1970"}
];

it.each([
  {method: "format", expected: "1/1/1970"},
  {method: "format", expected: "1/1/1970", bound: true},
  {method: "format", expected: "1/1/1970", nested: true},
  {method: "format", expected: "1/1/1970", implicit: true},
  {method: "format", expected: "1/1/1970", temporal: true},
  {method: "formatToParts", expected: dateParts},
  {method: "formatToParts", expected: dateParts, implicit: true},
  {method: "formatToParts", expected: dateParts, temporal: true},
  {method: "formatRange", expected: "1/1/1970 – 1/2/1970"},
  {method: "formatRangeToParts", expected: [
    {type: "month", value: "1", source: "startRange"}, {type: "literal", value: "/", source: "startRange"},
    {type: "day", value: "1", source: "startRange"}, {type: "literal", value: "/", source: "startRange"},
    {type: "year", value: "1970", source: "startRange"}, {type: "literal", value: " – ", source: "shared"},
    {type: "month", value: "1", source: "endRange"}, {type: "literal", value: "/", source: "endRange"},
    {type: "day", value: "2", source: "endRange"}, {type: "literal", value: "/", source: "endRange"},
    {type: "year", value: "1970", source: "endRange"}
  ]}
])("retains DateTimeFormat.$method output (bound=$bound, nested=$nested, implicit=$implicit, temporal=$temporal)", async ({method, expected, bound, nested, implicit, temporal}) => {
  const formatter = vi.mocked(formatDateTimeValue);
  formatter.mockClear();
  const range = method.includes("Range");
  const invocation = `${bound ? "format.call({}," : `f.${method}(`}${implicit ? "undefined" : "target.first"}${range ? ",target.second" : ""},args++)`;
  const source = `effect();const f=new Intl.DateTimeFormat('en',{timeZone:'UTC'});let reads=0,calls=0,args=0,outer=0;
    ${bound ? "const format=f.format;" : ""}
    const target={get first(){reads++;return ${temporal ? "new Temporal.PlainDate(1970,1,1)" : "{valueOf(){calls++;return 0}}"}},get second(){reads++;return {valueOf(){calls++;return 86400000}}}};
    const result=${nested ? `String({toString(){outer++;return ${invocation}}})` : invocation};
    return [result,reads,calls,args,outer,${method.endsWith("ToParts") ? "Object.getPrototypeOf(result)===Array.prototype && result.every(p=>Object.getPrototypeOf(p)===Object.prototype)" : "true"}];`;
  const effect = vi.fn(), now = vi.fn(() => 0), clock = {now, snapshot: () => undefined};
  try {
    const task = run(source, {bindings: {effect}, clock, budget: new Budget({stringLength: 6})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    expect(formatter).toHaveBeenCalledOnce();
    expect(formatter.mock.results[0].value).toEqual(expected);
    let snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    formatter.mockImplementation(() => {throw new Error("Repeated date-time formatting");});
    now.mockImplementation(() => {throw new Error("Repeated clock read");});
    for (let cycle = 0; cycle < 2; cycle++) {
      const task = run(source, {snapshot, bindings: {effect}, clock, budget: new Budget({stringLength: 6})});
      await expect(task).rejects.toMatchObject({budget: "stringLength"});
      snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    }
    for (let fork = 0; fork < 2; fork++)
      expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {effect}, clock}))
        .toMatchObject({ok: true, returnValue: [expected, implicit ? 0 : range ? 2 : 1, implicit || temporal ? 0 : range ? 2 : 1, 1, nested ? 1 : 0, true]});
    expect(formatter).toHaveBeenCalledOnce();
    expect(now).toHaveBeenCalledTimes(implicit ? 1 : 0);
    expect(effect).toHaveBeenCalledOnce();
  } finally {formatter.mockReset();}
});
