import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";
import {localeMember} from "./interp/intl-locale.js";

vi.mock("./interp/intl-locale.js", async importOriginal => {
  const original = await importOriginal<typeof import("./interp/intl-locale.js")>();
  return {...original, localeMember: vi.fn(original.localeMember)};
});

it.each([
  {method: "getCalendars", budget: "stringLength", limit: 2},
  {method: "getCollations", budget: "stringLength", limit: 2},
  {method: "getHourCycles", budget: "stringLength", limit: 2},
  {method: "getNumberingSystems", budget: "stringLength", limit: 2},
  {method: "getTimeZones", budget: "stringLength", limit: 5},
  {method: "getTextInfo", budget: "stringLength", limit: 2},
  {method: "getWeekInfo", budget: "arrayLength", limit: 1}
] as const)("retains Locale.$method output across repeated admission failures", async ({method, budget, limit}) => {
  const query = vi.mocked(localeMember), effect = vi.fn();
  const source = `effect();const locale=new Intl.Locale('en-GB');let reads=0,args=0;
    const target={get value(){reads++;return locale}};await 0;
    const result=target.value.${method}(args++);
    return [result,reads,args,Object.getPrototypeOf(result)===${method === "getWeekInfo" || method === "getTextInfo" ? "Object" : "Array"}.prototype${method === "getWeekInfo" ? " && Object.getPrototypeOf(result.weekend)===Array.prototype" : ""}];`;
  try {
    const initial = run(source, {bindings: {effect}});
    let snapshot = JSON.parse(await dump(initial));
    const expected = await initial;
    expect(expected.ok).toBe(true);
    expect((expected.returnValue as unknown[]).slice(1)).toEqual([1, 1, true]);
    query.mockClear();
    const task = run(source, {snapshot, bindings: {effect}, budget: new Budget({[budget]: limit})});
    await expect(task).rejects.toMatchObject({budget});
    expect(query).toHaveBeenCalledOnce();
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    query.mockImplementation(() => {throw new Error("Repeated Locale query");});
    if (budget === "arrayLength")
      await expect(run(source, {snapshot, bindings: {effect}, budget: new Budget({arrayLength: limit})}))
        .rejects.toMatchObject({name: "SnapshotValidationError"});
    else for (let cycle = 0; cycle < 2; cycle++) {
      const task = run(source, {snapshot, bindings: {effect}, budget: new Budget({[budget]: limit})});
      await expect(task).rejects.toMatchObject({budget});
      snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    }
    for (let fork = 0; fork < 2; fork++)
      expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {effect}})).toMatchObject({ok: true, returnValue: expected.returnValue});
    expect(query).toHaveBeenCalledOnce();
    expect(effect).toHaveBeenCalledOnce();
  } finally {query.mockReset();}
});

it.each(["getCalendars", "getCollations", "getHourCycles", "getNumberingSystems", "getTimeZones", "getTextInfo", "getWeekInfo"]
  .flatMap(method => ["result", "missing", "phase"].map(field => ({method, field}))))(
  "rejects invalid Locale.$method output $field", async ({method, field}) => {
    const source = `const locale=new Intl.Locale('en-GB');await 0;return locale.${method}();`;
    const initial = run(source), before = JSON.parse(await dump(initial));
    await initial;
    const task = run(source, {snapshot: before, budget: new Budget(method === "getWeekInfo" ? {arrayLength: 1} : {stringLength: 2})});
    await expect(task).rejects.toMatchObject({budget: method === "getWeekInfo" ? "arrayLength" : "stringLength"});
    const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    const frame = Object.values(snapshot.heap as Record<string, any>).find(node =>
      node.kind === "reflection-frame" && node.operation === `Intl.Locale.${method}`);
    const state = snapshot.heap[frame.state.id].entries;
    if (field === "result") state.result = 1;
    else if (field === "missing") delete state.result;
    else frame.phase = "read";
    await expect(run(source, {snapshot})).rejects.toMatchObject({name: "SnapshotValidationError"});
  }
);

it("retains Locale query output inside an indirect call and String conversion", async () => {
  const query = vi.mocked(localeMember), effect = vi.fn();
  const source = `effect();const locale=new Intl.Locale('en');let calls=0,args=0;
    return String({toString(){calls++;return locale.getCalendars.call(locale,args++).join(',')}})+calls+args;`;
  try {
    query.mockClear();
    const task = run(source, {bindings: {effect}, budget: new Budget({stringLength: 2})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    query.mockImplementation(() => {throw new Error("Repeated Locale query");});
    for (let fork = 0; fork < 2; fork++)
      expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {effect}})).toMatchObject({ok: true, returnValue: "gregory11"});
    expect(query).toHaveBeenCalledOnce();
    expect(effect).toHaveBeenCalledOnce();
  } finally {query.mockReset();}
});
