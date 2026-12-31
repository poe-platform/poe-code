import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";
import {displayName} from "./interp/intl-displaynames.js";

vi.mock("./interp/intl-displaynames.js", async importOriginal => {
  const original = await importOriginal<typeof import("./interp/intl-displaynames.js")>();
  return {...original, displayName: vi.fn(original.displayName)};
});

it.each([
  {type: "language", code: "en-US", limit: 10, expected: "American English", nested: false},
  {type: "region", code: "US", limit: 10, expected: "United States", nested: false},
  {type: "region", code: "US", limit: 10, expected: "United States", nested: true},
  {type: "currency", code: "USD", limit: 8, expected: "US Dollar", nested: false}
])("retains DisplayNames $type output without repeating native formatting (nested=$nested)", async ({type, code, limit, expected, nested}) => {
  const formatter = vi.mocked(displayName);
  formatter.mockClear();
  const source = `effect();const names=new Intl.DisplayNames('en',{type:'${type}'});let calls=0,reads=0,args=0,outer=0;
    const target={get code(){reads++;return {toString(){calls++;return '${code}'}}}};
    return [${nested ? "String({toString(){outer++;return names.of(target.code,args++)}})" : "names.of(target.code,args++)"},reads,calls,args,outer];`;
  const effect = vi.fn();
  try {
    const task = run(source, {bindings: {effect}, budget: new Budget({stringLength: limit})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    expect(formatter).toHaveBeenCalledOnce();
    expect(formatter.mock.results[0].value).toBe(expected);
    let snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    formatter.mockImplementation(() => {throw new Error("Repeated native formatting");});
    for (let cycle = 0; cycle < 2; cycle++) {
      const task = run(source, {snapshot, bindings: {effect}, budget: new Budget({stringLength: limit})});
      await expect(task).rejects.toMatchObject({budget: "stringLength"});
      snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    }
    for (let fork = 0; fork < 2; fork++)
      expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {effect}}))
        .toMatchObject({ok: true, returnValue: [expected, 1, 1, 1, nested ? 1 : 0]});
    expect(formatter).toHaveBeenCalledOnce();
    expect(effect).toHaveBeenCalledOnce();
  } finally {formatter.mockReset();}
});

it.each(["result", "code", "index", "admit"])("rejects invalid DisplayNames output %s", async field => {
  const formatter = vi.mocked(displayName);
  formatter.mockReset();
  const source = "return new Intl.DisplayNames('en',{type:'language'}).of('en-US');";
  const task = run(source, {budget: new Budget({stringLength: 10})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const frame = Object.values(snapshot.heap as Record<string, any>).find(node =>
    node.kind === "reflection-frame" && node.operation === "Intl.DisplayNames.of");
  const state = snapshot.heap[frame.state.id].entries;
  if (field === "result") state.result = 1;
  else if (field === "code") delete state.code;
  else if (field === "index") state.index = 0;
  else state.admit = true;
  await expect(run(source, {snapshot})).rejects.toThrow("DisplayNames");
});
