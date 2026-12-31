import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";

it.each(["Symbol", "Symbol.for"].flatMap(method => [
  {input: "1e20", calls: 0},
  {input: "{toString(){calls++;return 1e20}}", calls: 1},
  {input: "{[Symbol.toPrimitive](hint){if(hint!=='string')throw 1;calls++;return 1e20}}", calls: 1},
  {input: "{toString(){calls++;return (1e20).toString()}}", calls: 1}
].map(value => ({method, ...value}))))("retains $method input conversion for $input", async ({method, input, calls}) => {
  const source = `effect();let calls=0,reads=0,args=0;const old=Symbol.for('old');
    const target={get value(){reads++;return ${input}}};const s=${method}(target.value,args++);
    return [s.description,reads,calls,args,Symbol.keyFor(s),Symbol.for('old')===old,s===Symbol.for(s.description)];`;
  const effect = vi.fn();
  const task = run(source, {bindings: {effect}, budget: new Budget({stringLength: 10})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  for (let cycle = 0; cycle < 2; cycle++)
    expect(await run(source, {snapshot: JSON.parse(JSON.stringify(snapshot)), bindings: {effect}}))
      .toMatchObject({ok: true, returnValue: ["100000000000000000000", 1, calls, 1,
        method === "Symbol.for" ? "100000000000000000000" : undefined, true, method === "Symbol.for"]});
  expect(effect).toHaveBeenCalledOnce();
});

it("retains Symbol.for's default key conversion", async () => {
  const source = "effect();const s=Symbol.for();return [s.description,Symbol.keyFor(s)]";
  const effect = vi.fn();
  const task = run(source, {bindings: {effect}, budget: new Budget({stringLength: 3})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  expect(await run(source, {snapshot, bindings: {effect}})).toMatchObject({ok: true, returnValue: ["undefined", "undefined"]});
  expect(effect).toHaveBeenCalledOnce();
});

it("preserves absent descriptions and Symbol conversion errors", async () => {
  expect(await run(`let calls=0;const result=[Symbol().description,Symbol(undefined).description,Symbol('').description];
    for(const fn of [()=>Symbol(Symbol()),()=>Symbol.for(Symbol()),()=>new Symbol({toString(){calls++;return 'x'}})]){
      try{fn()}catch(e){result.push(e instanceof TypeError)}
    }return [...result,calls];`)).toMatchObject({ok: true, returnValue: [undefined, undefined, "", true, true, true, 0]});
});

it.each(["Symbol", "Symbol.for"])("restores %s while its coercion hook is suspended", async method => {
  const source = `let calls=0;const s=${method}({toString(){calls++;mark();return 'key'}});return [s.description,calls]`;
  const entered = Promise.withResolvers<void>();
  const original = run(source, {bindings: {mark: () => entered.resolve()}});
  try {
    await entered.promise;
    await original.pause();
    const snapshot = JSON.parse(await dump(original));
    const mark = vi.fn();
    expect(await run(source, {snapshot, bindings: {mark}})).toMatchObject({ok: true, returnValue: ["key", 1]});
    expect(mark).not.toHaveBeenCalled();
  } finally {
    original.resume();
    expect(await original).toMatchObject({ok: true, returnValue: ["key", 1]});
  }
});

it.each(["Symbol", "Symbol.for"].flatMap(method => ["text", "missing", "phase", "key"].map(field => ({method, field}))))(
  "rejects invalid $method input $field state", async ({method, field}) => {
    const source = `return ${method}(1e20).description`;
    const task = run(source, {budget: new Budget({stringLength: 10})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    const frame = Object.values(snapshot.heap as Record<string, any>).find(node =>
      node.kind === "reflection-frame" && node.operation === (method === "Symbol" ? "Symbol.create" : method));
    const state = snapshot.heap[frame.state.id].entries;
    if (field === "text") state.text = 1;
    else if (field === "missing") delete state.text;
    else if (field === "phase") frame.phase = "read";
    else frame.key = "unexpected";
    await expect(run(source, {snapshot})).rejects.toThrow("Invalid Symbol input conversion");
  }
);
