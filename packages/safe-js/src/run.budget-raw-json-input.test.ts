import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";

it.each([
  {input: "1e20", calls: 0},
  {input: "100000000000000000000n", calls: 0},
  {input: "{toString(){calls++;return 1e20}}", calls: 1},
  {input: "{[Symbol.toPrimitive](hint){if(hint!=='string')throw 1;calls++;return 1e20}}", calls: 1},
  {input: "{toString(){calls++;return (1e20).toString()}}", calls: 1}
])("retains JSON.rawJSON input conversion for $input", async ({input, calls}) => {
  const source = `effect();let calls=0,reads=0,args=0;const target={get value(){reads++;return ${input}}};
    const raw=JSON.rawJSON(target.value,args++);
    return [raw.rawJSON,JSON.stringify(raw),JSON.isRawJSON(raw),Object.isFrozen(raw),Object.getPrototypeOf(raw)===null,reads,calls,args];`;
  const effect = vi.fn();
  const task = run(source, {bindings: {effect}, budget: new Budget({stringLength: 10})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  for (let cycle = 0; cycle < 2; cycle++)
    expect(await run(source, {snapshot: JSON.parse(JSON.stringify(snapshot)), bindings: {effect}}))
      .toMatchObject({ok: true, returnValue: ["100000000000000000000", "100000000000000000000", true, true, true, 1, calls, 1]});
  expect(effect).toHaveBeenCalledOnce();
});

it("preserves syntax failure after restoring unadmitted raw JSON input", async () => {
  const source = "effect();try{JSON.rawJSON()}catch(e){return e instanceof SyntaxError}", effect = vi.fn();
  const task = run(source, {bindings: {effect}, budget: new Budget({stringLength: 8})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  expect(await run(source, {snapshot, bindings: {effect}})).toMatchObject({ok: true, returnValue: true});
  expect(effect).toHaveBeenCalledOnce();
});

it("preserves raw JSON Symbol rejection and abrupt coercion", async () => {
  expect(await run(`let calls=0;const reason={},values=[];
    try{JSON.rawJSON(Symbol())}catch(e){values.push(e instanceof TypeError)}
    try{JSON.rawJSON({toString(){calls++;throw reason}})}catch(e){values.push(e===reason)}
    return [...values,calls];`)).toMatchObject({ok: true, returnValue: [true, true, 1]});
});

it.each(["text", "index", "phase", "conversion"])("rejects invalid raw JSON admission %s state", async field => {
  const source = "return JSON.rawJSON(1e20).rawJSON;";
  const task = run(source, {budget: new Budget({stringLength: 10})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const frame = Object.values(snapshot.heap as Record<string, any>).find(node => node.kind === "reflection-frame" && node.operation === "JSON.rawJSON");
  const state = snapshot.heap[frame.state.id].entries;
  if (field === "text") state.text = 1;
  else if (field === "index") state.index = 1;
  else if (field === "phase") state.phase = "text";
  else state.conversion = frame.state;
  await expect(run(source, {snapshot})).rejects.toThrow("raw JSON");
});
