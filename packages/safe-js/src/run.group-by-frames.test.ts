import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each(["Object", "Map"])("continues %s.groupBy callbacks across fresh budget slices", async kind => {
  const source = `let sum = 0;
    const groups = ${kind}.groupBy([1,2,3], value => {
      effect(value); for (let i=0;i<12;i++) sum += value; return value % 2;
    });
    return [sum, ${kind === "Map" ? "groups.get(0), groups.get(1)" : "groups[0], groups[1]"}];`;
  const effect = vi.fn();
  let snapshot: RunSnapshot | undefined;
  let result;
  for (let slice=0;slice<40;slice++) {
    const execution = run(source, {snapshot, bindings: {effect}, budget: new Budget({maxSteps: 35})});
    try {result = await execution; break;}
    catch (error) {expect(error).toMatchObject({code: "budgetExceeded", budget: "steps"});}
    snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok: true, returnValue: [72, [2], [1,3]]});
  expect(effect.mock.calls).toEqual([[1], [2], [3]]);
});

it.each(["Object", "Map"])("captures %s.groupBy inside a callback without repeating completed work", async kind => {
  const source = `const groups = ${kind}.groupBy([1,2], value => {mark(value); return value % 2;});
    return [${kind === "Map" ? "groups.get(0), groups.get(1)" : "groups[0], groups[1]"}];`;
  const entered = Promise.withResolvers<void>();
  const mark = vi.fn(() => entered.resolve());
  const original = run(source, {bindings: {mark}});
  try {
    await entered.promise;
    await original.pause();
    expect(mark.mock.calls).toEqual([[1]]);
    const snapshot = JSON.parse(await dump(original));
    for (let cycle=0;cycle<2;cycle++) {
      const resumedMark = vi.fn();
      expect(await run(source, {snapshot, bindings: {mark: resumedMark}}))
        .toMatchObject({ok: true, returnValue: [[2], [1]]});
      expect(resumedMark.mock.calls).toEqual([[2]]);
    }
  } finally {
    original.resume();
    expect(await original).toMatchObject({ok: true, returnValue: [[2], [1]]});
  }
});

it.each(["Object", "Map"].flatMap(kind => ["iterator-get", "iterator-call", "next-get", "next", "done", "value", "callback", "key", "return-get", "return"].map(stage => ({kind, stage}))))(
  "restores $kind groupBy at $stage with iterator and abrupt-completion identity", async ({kind, stage}) => {
    const closing = stage.startsWith("return");
    const source = `const trace = [], failure = {}, symbol = Symbol('key');
      function hit(label) { trace.push(label); mark(label); }
      const key = { [Symbol.toPrimitive]() { hit('key'); return symbol; } };
      const item = {};
      const iterable = {
        get [Symbol.iterator]() { hit('iterator-get'); return function() {
          hit('iterator-call'); let i = 0;
          return {
            get next() { hit('next-get'); return function() {
              hit('next'); return {
                get done() { hit('done'); return i >= 2; },
                get value() { hit('value'); i++; return item; }
              };
            }; },
            get return() { hit('return-get'); return function() { hit('return'); throw new Error('ignored'); }; }
          };
        }; }
      };
      try {
        const groups = ${kind}.groupBy(iterable, function(value, index) {
          hit('callback'); if (${closing}) throw failure;
          ${kind === "Map" ? "hit('key');" : ""}
          return key;
        });
        const list = ${kind === "Map" ? "groups.get(key)" : "groups[symbol]"};
        return [trace, list.length, list[0] === item, list[0] === list[1],
          ${kind === "Map" ? "Object.getPrototypeOf(groups) === Map.prototype" : "Object.getPrototypeOf(groups) === null"}, Object.getPrototypeOf(list) === Array.prototype];
      } catch (error) { return [trace, error === failure]; }`;
    const events = closing
      ? ["iterator-get", "iterator-call", "next-get", "next", "done", "value", "callback", "return-get", "return"]
      : ["iterator-get", "iterator-call", "next-get", "next", "done", "value", "callback", "key", "next", "done", "value", "callback", "key", "next", "done"];
    const expected = closing ? [events, true] : [events, 2, true, true, true, true];
    const entered = Promise.withResolvers<void>();
    const mark = vi.fn((label: string) => { if (label === stage) entered.resolve(); });
    const original = run(source, {bindings: {mark}});
    try {
      await entered.promise;
      await original.pause();
      const snapshot = JSON.parse(await dump(original));
      const remaining = events.slice(mark.mock.calls.length);
      for (let cycle = 0; cycle < 2; cycle++) {
        const resumedMark = vi.fn();
        expect(await run(source, {snapshot, bindings: {mark: resumedMark}})).toMatchObject({ok: true, returnValue: expected});
        expect(resumedMark.mock.calls.flat()).toEqual(remaining);
      }
    } finally {
      original.resume();
      expect(await original).toMatchObject({ok: true, returnValue: expected});
    }
  }
);

it.each(["Object", "Map"])("continues nested %s.groupBy calls without replaying either callback", async kind => {
  const source = `const groups = ${kind}.groupBy([1,2], outer => {
    const inner = Object.groupBy([3,4], value => { mark(outer, value); return value % 2; });
    return inner[0][0] + outer;
  }); return ${kind === "Map" ? "[...groups]" : "Object.entries(groups)"};`;
  const entered = Promise.withResolvers<void>();
  const original = run(source, {bindings: {mark: () => entered.resolve()}});
  try {
    await entered.promise;
    await original.pause();
    const snapshot = JSON.parse(await dump(original));
    const mark = vi.fn();
    expect(await run(source, {snapshot, bindings: {mark}})).toMatchObject({ok: true, returnValue: kind === "Map" ? [[5, [1]], [6, [2]]] : [["5", [1]], ["6", [2]]]});
    expect(mark.mock.calls).toEqual([[1,4], [2,3], [2,4]]);
  } finally {original.resume(); await original;}
});

it.each(["Object", "Map"].flatMap(kind => (kind === "Object" ? ["normal", "callback-error", "key-error", "next-error"] : ["normal", "callback-error", "next-error"]).map(outcome => ({kind, outcome}))))(
  "retains $kind groupBy $outcome through iterator, coercion and cleanup budget slices", async ({kind, outcome}) => {
    const source = `const failure = {}, log = [];
      function hit(label) { effect(label); log.push(label); }
      const items = { [Symbol.iterator]() {
        hit('acquire'); let n = 0;
        return { next() { hit('next'); ${outcome === "next-error" ? "throw failure;" : ""}
          return { get done() { hit('done'); return n >= 2; }, get value() { hit('value'); return ++n; } }; },
          get return() { hit('return-get'); return () => { hit('return'); throw 'ignored'; }; }
        };
      } };
      try {
        const grouped = ${kind}.groupBy(items, value => {
          hit('callback'); ${outcome === "callback-error" ? "throw failure;" : ""}
          ${kind === "Map" ? "return value % 2;" : `return { toString() { hit('key'); ${outcome === "key-error" ? "throw failure;" : "return value % 2;"} } };`}
        }); return [log, ${kind === "Map" ? "[...grouped.values()]" : "Object.values(grouped)"}];
      } catch (e) { return [log, e === failure]; }`;
    const effect = vi.fn();
    let snapshot: RunSnapshot | undefined;
    let result;
    for (let slice = 0; slice < 70; slice++) {
      const execution = run(source, {snapshot, bindings: {effect}, budget: new Budget({maxSteps: 18})});
      try { result = await execution; break; }
      catch (error) { expect(error).toMatchObject({code: "budgetExceeded", budget: "steps"}); }
      snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
      expect(snapshot?.execution).toBeDefined();
    }
    const prefix = ["acquire", "next", "done", "value", "callback"];
    const normal = [...prefix, ...(kind === "Object" ? ["key"] : []), "next", "done", "value", "callback", ...(kind === "Object" ? ["key"] : []), "next", "done"];
    const events = outcome === "next-error" ? ["acquire", "next"]
      : outcome === "callback-error" ? [...prefix, "return-get", "return"]
      : outcome === "key-error" && kind === "Object" ? [...prefix, "key", "return-get", "return"] : normal;
    const failed = outcome !== "normal" && !(outcome === "key-error" && kind === "Map");
    expect(result).toMatchObject({ok: true, returnValue: [events, failed ? true : kind === "Map" ? [[1], [2]] : [[2], [1]]]});
    expect(effect.mock.calls.flat()).toEqual(events);
  }
);

it.each(["Object", "Map"])("preserves asynchronous %s.groupBy callback results as grouping keys", async kind => {
  const source = `const groups = ${kind}.groupBy([1,2], async value => {mark(value); await 0; return value;});
    return ${kind === "Map" ? "[[...groups.keys()].map(key => key instanceof Promise), [...groups.values()]]" : "groups['[object Promise]']"};`;
  const expected = kind === "Map" ? [[true,true], [[1],[2]]] : [1,2];
  const entered = Promise.withResolvers<void>();
  const original = run(source, {bindings: {mark: () => entered.resolve()}});
  try {
    await entered.promise;
    await original.pause();
    const snapshot = JSON.parse(await dump(original));
    const mark = vi.fn();
    expect(await run(source, {snapshot, bindings: {mark}})).toMatchObject({ok: true, returnValue: expected});
    expect(mark.mock.calls).toEqual([[2]]);
  } finally {original.resume(); expect(await original).toMatchObject({ok: true, returnValue: expected});}
});
