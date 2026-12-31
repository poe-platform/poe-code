import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";

it.each([
  {input: "1e20", calls: 0},
  {input: "100000000000000000000n", calls: 0},
  {input: "{toString(){calls++;return 1e20}}", calls: 1},
  {input: "{[Symbol.toPrimitive](hint){if(hint!=='string')throw 1;calls++;return 1e20}}", calls: 1},
  {input: "{toString(){calls++;return (1e20).toString()}}", calls: 1}
])("retains DisplayNames input conversion for $input", async ({input, calls}) => {
  const source = `effect();const names=new Intl.DisplayNames('en',{type:'language'});let calls=0,reads=0,args=0;
    const target={get input(){reads++;return ${input}}};
    try{names.of(target.input,args++)}catch(e){return [e.name,reads,calls,args]}`;
  const effect = vi.fn();
  const task = run(source, {bindings: {effect}, budget: new Budget({stringLength: 10})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  let snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(Object.values(snapshot.heap as Record<string, any>).some(node =>
    node.kind === "reflection-frame" && node.operation === "Intl.DisplayNames.of")).toBe(true);
  for (let cycle = 0; cycle < 2; cycle++) {
    const retry = run(source, {snapshot, bindings: {effect}, budget: new Budget({stringLength: 10})});
    await expect(retry).rejects.toMatchObject({budget: "stringLength"});
    snapshot = JSON.parse(await dump(retry, {onFailure: "checkpoint"}));
  }
  for (let cycle = 0; cycle < 2; cycle++)
    expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {effect}}))
      .toMatchObject({ok: true, returnValue: ["RangeError", 1, calls, 1]});
  expect(effect).toHaveBeenCalledOnce();
});

it("retains DisplayNames default input at string admission", async () => {
  const source = "try{return new Intl.DisplayNames('en',{type:'language'}).of()}catch(e){return e.name}";
  const task = run(source, {budget: new Budget({stringLength: 8})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  expect(await run(source, {snapshot})).toMatchObject({ok: true, returnValue: "RangeError"});
});

it.each(["code", "index", "admit", "frame"])("rejects invalid DisplayNames admission %s", async field => {
  const source = "return new Intl.DisplayNames('en',{type:'language'}).of(1e20);";
  const task = run(source, {budget: new Budget({stringLength: 10})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const frame = Object.values(snapshot.heap as Record<string, any>).find(node =>
    node.kind === "reflection-frame" && node.operation === "Intl.DisplayNames.of");
  const state = snapshot.heap[frame.state.id].entries;
  if (field === "code") delete state.code;
  else if (field === "index") state.index = 1;
  else if (field === "admit") state.admit = false;
  else frame.phase = "read";
  await expect(run(source, {snapshot})).rejects.toThrow("DisplayNames");
});
