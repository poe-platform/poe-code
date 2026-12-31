import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "joined output", setup: 'const a=new Uint8Array([111,222,111,222]);', expression: 'a.join()', expected: "111,222,111,222", calls: 0},
  {name: "toString output", setup: 'const a=new Uint8Array([111,222,111,222]);', expression: 'a.toString()', expected: "111,222,111,222", calls: 0},
  {name: "numeric output", setup: 'const a=new Float64Array([1e20]);', expression: 'a.join()', expected: "100000000000000000000", calls: 0},
  {name: "BigInt output", setup: 'const a=new BigInt64Array([123456789123456789n]);', expression: 'a.join()', expected: "123456789123456789", calls: 0},
  {name: "ordinary separator", setup: 'const a=new Uint8Array([1,2]);', expression: 'a.join({toString(){calls++;return 1e20}})', expected: "11000000000000000000002", calls: 1},
  {name: "exotic separator", setup: 'const a=new Uint8Array([1,2]);', expression: 'a.join({[Symbol.toPrimitive](){calls++;return 1e20}})', expected: "11000000000000000000002", calls: 1},
  {name: "empty array separator", setup: 'const a=new Uint8Array();', expression: 'a.join({toString(){calls++;return 1e20}})', expected: "", calls: 1},
  {name: "detachment in separator", setup: 'const a=new Uint8Array([1,2]);', expression: 'a.join({toString(){calls++;a.buffer.transfer();return 1e20}})', expected: "100000000000000000000", calls: 1},
  {name: "resize in separator", setup: 'const buffer=new ArrayBuffer(2,{maxByteLength:2});const a=new Uint8Array(buffer);a[0]=1;a[1]=2;', expression: 'a.join({toString(){calls++;buffer.resize(1);return 1e20}})', expected: "1100000000000000000000", calls: 1}
])("retains typed array $name across repeated string-budget failures", async ({name, setup, expression, expected, calls}) => {
  const source = `effect();let calls=0;${setup}const text=${expression};return [text,calls];`;
  const effect = vi.fn();
  let snapshot: RunSnapshot | undefined;
  for (let failure = 0; failure < 2; failure++) {
    const task = run(source, {snapshot, bindings: {effect}, budget: new Budget({stringLength: 10})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    expect(effect).toHaveBeenCalledOnce();
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot!.execution).toBeDefined();
  }
  for (let cycle = 0; cycle < 2; cycle++)
    expect(await run(source, {snapshot, bindings: {effect}})).toMatchObject({ok: true, returnValue: [expected, calls]});
  expect(effect).toHaveBeenCalledOnce();
  if (name === "joined output" || name === "ordinary separator") {
    const heap = snapshot!.heap as Record<string, any>;
    const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === "TypedArray.join");
    heap[frame.state.id].entries[name === "joined output" ? "text" : "separator"] = 42;
    await expect(run(source, {snapshot, bindings: {effect}})).rejects.toThrow("Invalid typed array join cursor");
  }
});

it.each([
  {setup: 'const a=new Uint8Array([1,2]);Object.defineProperty(a,"length",{get(){throw 42}});', separator: '{toString(){calls++;return "-"}}', expected: "1-2"},
  {setup: 'const a=new Uint8Array([1,2]);', separator: '{toString(){calls++;a.buffer.transfer();return "-"}}', expected: "-"}
])("retains typed array length and separator through step slices: $expected", async ({setup, separator, expected}) => {
  const source = `let calls=0;${setup}await 0;return [a.join(${separator}),calls];`;
  const initial = run(source);
  let snapshot: RunSnapshot = JSON.parse(await dump(initial)), result;
  expect(await initial).toMatchObject({ok: true, returnValue: [expected, 1]});
  for (let slice = 0; slice < 100; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: 1})});
    try {result = await task; break;} catch (error) {expect(error).toMatchObject({budget: "steps"});}
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok: true, returnValue: [expected, 1]});
});

it("keeps default separator admission and receiver validation order", async () => {
  expect(await run("return new Uint8Array().join();", {budget: new Budget({stringLength: 0})}))
    .toMatchObject({ok: true, returnValue: ""});
  expect(await run(`let calls=0;const a=new Uint8Array();a.buffer.transfer();
    try {a.join({toString(){calls++;return "-"}})} catch(e) {return [e instanceof TypeError,calls]}`))
    .toMatchObject({ok: true, returnValue: [true,0]});
});
