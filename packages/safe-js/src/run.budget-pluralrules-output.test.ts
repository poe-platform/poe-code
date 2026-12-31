import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";
import {selectPlural} from "./interp/intl-pluralrules.js";

vi.mock("./interp/intl-pluralrules.js", async importOriginal => {
  const original = await importOriginal<typeof import("./interp/intl-pluralrules.js")>();
  return {...original, selectPlural: vi.fn(original.selectPlural)};
});

it.each(["select", "selectRange"].flatMap(method => ["result", "category", "index", "values", "current"].map(field => ({method, field}))))(
  "rejects invalid PluralRules.$method output $field", async ({method, field}) => {
    vi.mocked(selectPlural).mockReset();
    const source = `return new Intl.PluralRules('en').${method}(1,2);`;
    const task = run(source, {budget: new Budget({stringLength: 2})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    const frame = Object.values(snapshot.heap as Record<string, any>).find(node =>
      node.kind === "reflection-frame" && node.operation === `Intl.PluralRules.${method}`);
    const state = snapshot.heap[frame.state.id].entries;
    if (field === "result") state.result = 1;
    else if (field === "category") state.result = "invalid";
    else if (field === "index") state.index = 0;
    else if (field === "values") snapshot.heap[state.values.id].items.pop();
    else state.current = state.values;
    await expect(run(source, {snapshot})).rejects.toThrow();
  }
);

it.each([
  {method: "select", first: "1", expected: "one", nested: false},
  {method: "select", first: "2n", expected: "other", nested: false},
  {method: "selectRange", first: "'1'", expected: "other", nested: false},
  {method: "selectRange", first: "1", expected: "other", nested: true}
])("retains PluralRules.$method output for $first (nested=$nested)", async ({method, first, expected, nested}) => {
  const selector = vi.mocked(selectPlural);
  selector.mockClear();
  const range = method === "selectRange";
  const invocation = `rules.${method}(target.first${range ? ",target.second" : ""},args++)`;
  const source = `effect();const rules=new Intl.PluralRules('en');let reads=0,calls=0,args=0,outer=0;
    const target={get first(){reads++;return {valueOf(){calls++;return ${first}}}},get second(){reads++;return {valueOf(){calls++;return 2}}}};
    const result=${nested ? `String({toString(){outer++;return ${invocation}}})` : invocation};
    return [result,reads,calls,args,outer];`;
  const effect = vi.fn();
  try {
    const task = run(source, {bindings: {effect}, budget: new Budget({stringLength: 2})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    expect(selector).toHaveBeenCalledOnce();
    expect(selector.mock.results[0].value).toBe(expected);
    let snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    selector.mockImplementation(() => {throw new Error("Repeated plural selection");});
    for (let cycle = 0; cycle < 2; cycle++) {
      const task = run(source, {snapshot, bindings: {effect}, budget: new Budget({stringLength: 2})});
      await expect(task).rejects.toMatchObject({budget: "stringLength"});
      snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    }
    for (let fork = 0; fork < 2; fork++)
      expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {effect}}))
        .toMatchObject({ok: true, returnValue: [expected, range ? 2 : 1, range ? 2 : 1, 1, nested ? 1 : 0]});
    expect(selector).toHaveBeenCalledOnce();
    expect(effect).toHaveBeenCalledOnce();
  } finally {selector.mockReset();}
});
