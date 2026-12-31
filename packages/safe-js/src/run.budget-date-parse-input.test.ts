import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";

it.each([
  {input: "1e20", calls: 0},
  {input: "100000000000000000000n", calls: 0},
  {input: "{toString(){calls++;return 1e20}}", calls: 1},
  {input: "{[Symbol.toPrimitive](hint){if(hint!=='string')throw 1;calls++;return 1e20}}", calls: 1},
  {input: "{toString(){calls++;return (1e20).toString()}}", calls: 1}
])("retains Date.parse input conversion for $input", async ({input, calls}) => {
  const source = `effect();let calls=0,reads=0,args=0;const target={get value(){reads++;return ${input}}};
    const time=Date.parse(target.value,args++);return [Number.isNaN(time),reads,calls,args];`;
  const effect = vi.fn();
  const task = run(source, {bindings: {effect}, budget: new Budget({stringLength: 10})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  for (let cycle = 0; cycle < 2; cycle++)
    expect(await run(source, {snapshot: JSON.parse(JSON.stringify(snapshot)), bindings: {effect}}))
      .toMatchObject({ok: true, returnValue: [true, 1, calls, 1]});
  expect(effect).toHaveBeenCalledOnce();
});

it("retains Date.parse's default undefined input", async () => {
  const source = "effect();return Number.isNaN(Date.parse());", effect = vi.fn();
  const task = run(source, {bindings: {effect}, budget: new Budget({stringLength: 8})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  expect(await run(source, {snapshot, bindings: {effect}})).toMatchObject({ok: true, returnValue: true});
  expect(effect).toHaveBeenCalledOnce();
});

it("preserves valid dates, Symbol rejection and abrupt coercion", async () => {
  expect(await run(`let calls=0;const reason={},values=[Date.parse('1970-01-01')];
    try{Date.parse(Symbol())}catch(e){values.push(e instanceof TypeError)}
    try{Date.parse({toString(){calls++;throw reason}})}catch(e){values.push(e===reason)}
    return [...values,calls];`)).toMatchObject({ok: true, returnValue: [0, true, true, 1]});
});

it.each(["value", "index", "phase", "frame"])("rejects invalid Date.parse admission %s state", async field => {
  const source = "return Date.parse(1e20);";
  const task = run(source, {budget: new Budget({stringLength: 10})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const frame = Object.values(snapshot.heap as Record<string, any>).find(node => node.kind === "reflection-frame" && node.operation === "Date.parse");
  const state = snapshot.heap[frame.state.id].entries;
  if (field === "value") state.value = 1;
  else if (field === "index") state.index = 1;
  else if (field === "phase") state.phase = "convert";
  else frame.phase = "read";
  await expect(run(source, {snapshot})).rejects.toThrow("Invalid Date.parse");
});
