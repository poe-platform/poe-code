import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";

it.each([
  {input: "1e20", calls: 0},
  {input: "100000000000000000000n", calls: 0},
  {input: "{toString(){calls++;return 1e20}}", calls: 1},
  {input: "{[Symbol.toPrimitive](hint){if(hint!=='string')throw 1;calls++;return 1e20}}", calls: 1},
  {input: "{toString(){calls++;return (1e20).toString()}}", calls: 1}
])("retains Segmenter input conversion for $input", async ({input, calls}) => {
  const source = `effect();const segmenter=new Intl.Segmenter('en');let calls=0,reads=0,args=0;
    const target={get input(){reads++;return ${input}}};
    const segments=segmenter.segment(target.input,args++);
    return [segments.containing(0).segment,[...segments].length,reads,calls,args];`;
  const effect = vi.fn();
  const task = run(source, {bindings: {effect}, budget: new Budget({stringLength: 10})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  let snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(Object.values(snapshot.heap as Record<string, any>).some(node =>
    node.kind === "reflection-frame" && node.operation === "Intl.Segmenter.segment")).toBe(true);
  for (let cycle = 0; cycle < 2; cycle++) {
    const retry = run(source, {snapshot, bindings: {effect}, budget: new Budget({stringLength: 10})});
    await expect(retry).rejects.toMatchObject({budget: "stringLength"});
    snapshot = JSON.parse(await dump(retry, {onFailure: "checkpoint"}));
  }
  for (let cycle = 0; cycle < 2; cycle++)
    expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {effect}}))
      .toMatchObject({ok: true, returnValue: ["1", 21, 1, calls, 1]});
  expect(effect).toHaveBeenCalledOnce();
});

it("preserves Segmenter default input at string admission", async () => {
  const source = "return new Intl.Segmenter('en').segment().containing(0).input;";
  const task = run(source, {budget: new Budget({stringLength: 8})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  expect(await run(source, {snapshot})).toMatchObject({ok: true, returnValue: "undefined"});
});

it.each(["text", "index", "phase", "frame"])("rejects invalid Segmenter admission %s", async field => {
  const source = "return new Intl.Segmenter('en').segment(1e20).containing(0).segment;";
  const task = run(source, {budget: new Budget({stringLength: 10})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const frame = Object.values(snapshot.heap as Record<string, any>).find(node =>
    node.kind === "reflection-frame" && node.operation === "Intl.Segmenter.segment");
  const state = snapshot.heap[frame.state.id].entries;
  if (field === "text") state.text = 1;
  else if (field === "index") state.index = 1;
  else if (field === "phase") state.phase = "input";
  else frame.phase = "read";
  await expect(run(source, {snapshot})).rejects.toThrow("Segmenter");
});
