import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";
import {containingSegment} from "./interp/intl-segmenter.js";

vi.mock("./interp/intl-segmenter.js", async importOriginal => {
  const original = await importOriginal<typeof import("./interp/intl-segmenter.js")>();
  return {...original, containingSegment: vi.fn(original.containingSegment)};
});

it.each(["grapheme", "word", "sentence"].flatMap(granularity =>
  ["containing", "next", "for-of"].map(method => ({granularity, method}))))(
  "retains $granularity segment output during $method admission", async ({granularity, method}) => {
    const query = vi.mocked(containingSegment), effect = vi.fn();
    const read = method === "containing" ? "const first=target.value.containing({valueOf(){offsets++;return 0}});const second=target.value.containing(first.segment.length);"
      : method === "next" ? "const first=target.value.next().value;const second=target.value.next().value;"
      : "let first,second;for(const entry of target.value){if(first===undefined)first=entry;else{second=entry;break;}}";
    const source = `effect();const segments=new Intl.Segmenter('en',{granularity:'${granularity}'}).segment('Hello world. Bye.');
      const iterator=segments[Symbol.iterator]();let reads=0,offsets=0;
      const target={get value(){reads++;return ${method === "containing" ? "segments" : "iterator"}}};
      await 0;${read}return [first,second,reads,offsets,Object.getPrototypeOf(first)===Object.prototype];`;
    try {
      query.mockClear();
      const initial = run(source, {bindings: {effect}}), before = JSON.parse(await dump(initial));
      const expected = await initial;
      expect(expected.ok).toBe(true);
      query.mockClear();
      const task = run(source, {snapshot: before, bindings: {effect}, budget: new Budget({stringLength: 2})});
      await expect(task).rejects.toMatchObject({budget: "stringLength"});
      expect(query).toHaveBeenCalledOnce();
      let snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
      expect(snapshot.execution).toBeDefined();
      query.mockImplementation(() => {throw new Error("Repeated completed segment lookup");});
      for (let cycle = 0; cycle < 2; cycle++) {
        const retry = run(source, {snapshot, bindings: {effect}, budget: new Budget({stringLength: 2})});
        await expect(retry).rejects.toMatchObject({budget: "stringLength"});
        snapshot = JSON.parse(await dump(retry, {onFailure: "checkpoint"}));
        expect(snapshot.execution).toBeDefined();
      }
      expect(query).toHaveBeenCalledOnce();
      query.mockReset();
      for (let fork = 0; fork < 2; fork++)
        expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {effect}}))
          .toMatchObject({ok: true, returnValue: expected.returnValue});
      expect(query).toHaveBeenCalledTimes(2);
      expect(effect).toHaveBeenCalledOnce();
    } finally {query.mockReset();}
  }
);

it.each(["containing", "next"].flatMap(method => ["result", "index", "phase"].map(field => ({method, field}))))(
  "rejects invalid completed $method $field", async ({method, field}) => {
    const source = `const parts=new Intl.Segmenter('en').segment('abc'),it=parts[Symbol.iterator]();await 0;
      return ${method === "containing" ? "parts.containing(0)" : "it.next()"};`;
    const initial = run(source), before = JSON.parse(await dump(initial));
    await initial;
    const task = run(source, {snapshot: before, budget: new Budget({stringLength: 2})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    const frame = Object.values(snapshot.heap as Record<string, any>).find(node =>
      node.kind === "reflection-frame" && node.operation === (method === "containing" ? "Segments.containing" : "SegmentIterator.next"));
    const state = snapshot.heap[frame.state.id].entries;
    if (field === "result") state.result = 1;
    else if (field === "index") state.index = 0;
    else state.phase = "input";
    await expect(run(source, {snapshot})).rejects.toMatchObject({name: "SnapshotValidationError"});
  }
);

it.each(["containing", "next"])("retains %s output inside an indirect String conversion", async method => {
  const query = vi.mocked(containingSegment), effect = vi.fn();
  const expression = method === "containing" ? "parts.containing.call(parts,-0).segment" : "it.next.call(it).value.segment";
  const source = `effect();const parts=new Intl.Segmenter('en',{granularity:'sentence'}).segment('Hello.');
    const it=parts[Symbol.iterator]();let calls=0;await 0;
    const result=String({toString(){calls++;return ${expression}}});
    return [result,calls,${method === "next" ? "it.next().done && it.next().done" : "parts.containing(Infinity) === undefined"}];`;
  try {
    const initial = run(source, {bindings: {effect}}), before = JSON.parse(await dump(initial));
    const expected = await initial;
    expect(expected).toMatchObject({ok: true, returnValue: ["Hello.", 1, true]});
    query.mockClear();
    const task = run(source, {snapshot: before, bindings: {effect}, budget: new Budget({stringLength: 2})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    const original = (await vi.importActual<typeof import("./interp/intl-segmenter.js")>("./interp/intl-segmenter.js")).containingSegment;
    query.mockImplementation((...args) => {
      if (args[1] === 0) throw new Error("Repeated first segment");
      return original(...args);
    });
    for (let fork = 0; fork < 2; fork++)
      expect(await run(source, {snapshot: structuredClone(snapshot), bindings: {effect}})).toMatchObject({ok: true, returnValue: expected.returnValue});
    expect(effect).toHaveBeenCalledOnce();
  } finally {query.mockReset();}
});
