import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each(["Map", "Set"])("continues %s.forEach across fresh budget slices", async kind => {
  const source = `
    const collection = new ${kind}(${kind === "Map" ? "[[1,1],[2,2],[3,3]]" : "[1,2,3]"});
    let sum = 0;
    collection.forEach(value => { effect(value); for (let i=0;i<12;i++) sum += value; });
    return sum;
  `;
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
  expect(result).toMatchObject({ok: true, returnValue: 72});
  expect(effect.mock.calls).toEqual([[1], [2], [3]]);
});

it.each(["Map", "Set"])("captures %s.forEach inside a callback without repeating its prefix", async kind => {
  const source = `
    const collection = new ${kind}(${kind === "Map" ? "[[1,1],[2,2]]" : "[1,2]"});
    let sum=0;
    collection.forEach(value => { mark(value); sum+=value; });
    return sum;
  `;
  const entered = Promise.withResolvers<void>();
  const original = run(source, {bindings: {mark: () => entered.resolve()}});
  try {
    await entered.promise;
    await original.pause();
    const snapshot = JSON.parse(await dump(original));
    for(let cycle=0;cycle<2;cycle++) {
      const mark = vi.fn();
      expect(await run(source, {snapshot, bindings: {mark}})).toMatchObject({ok: true, returnValue: 3});
      expect(mark.mock.calls).toEqual([[2]]);
    }
  } finally {
    original.resume();
    expect(await original).toMatchObject({ok: true, returnValue: 3});
  }
});

it.each(["Map", "Set"])("preserves %s.forEach mutations and nested cursors across a callback checkpoint", async kind => {
  const source = `
    const collection = new ${kind}(${kind === "Map" ? "[[1,1],[2,2],[3,3]]" : "[1,2,3]"});
    const receiver = {log: []};
    collection.forEach(function(value, key, self) {
      this.log.push([value,key,self===collection]);
      if(value===1) {
        collection.delete(2);
        collection.forEach(inner => {
          if(inner===3) { collection.clear(); mark(); ${kind === "Map" ? "collection.set(4,40)" : "collection.add(4)"}; }
        });
      }
    }, receiver);
    return receiver.log;
  `;
  const entered = Promise.withResolvers<void>();
  const original = run(source, {bindings: {mark: () => entered.resolve()}});
  const expected = [[1,1,true], [kind === "Map" ? 40 : 4,4,true]];
  try {
    await entered.promise;
    await original.pause();
    const snapshot = JSON.parse(await dump(original));
    for(let cycle=0;cycle<2;cycle++) {
      const mark = vi.fn();
      expect(await run(source, {snapshot, bindings: {mark}})).toMatchObject({ok: true, returnValue: expected});
      expect(mark).not.toHaveBeenCalled();
    }
  } finally {
    original.resume();
    expect(await original).toMatchObject({ok: true, returnValue: expected});
  }
});

it.each(["Map", "Set"])("continues %s cursor initialization in small budget slices", async kind => {
  const source = `const collection = new ${kind}(${kind === "Map" ? "[[0,0],[1,1],[2,2],[3,3],[4,4],[5,5]]" : "[0,1,2,3,4,5]"});
    collection.forEach(value => effect(value)); return collection.size;`;
  const effect = vi.fn();
  let snapshot: RunSnapshot | undefined;
  let result;
  for (let slice=0;slice<60;slice++) {
    const execution = run(source, {snapshot, bindings: {effect}, budget: new Budget({maxSteps: 10})});
    try {result=await execution; break;}
    catch (error) {expect(error).toMatchObject({code: "budgetExceeded", budget: "steps"});}
    snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok: true, returnValue: 6});
  expect(effect.mock.calls).toEqual([[0],[1],[2],[3],[4],[5]]);
});

it.each(["Map", "Set"])("preserves thrown identity after restoring a %s callback", async kind => {
  const source = `const collection = new ${kind}(${kind === "Map" ? "[[1,1],[2,2]]" : "[1,2]"});
    const sentinel = {};
    let caught = false;
    try {collection.forEach(value => { mark(value); throw sentinel; });}
    catch (error) {caught = error === sentinel;}
    return [caught, collection.size];`;
  const entered = Promise.withResolvers<void>();
  const original = run(source, {bindings: {mark: () => entered.resolve()}});
  try {
    await entered.promise;
    await original.pause();
    const snapshot = JSON.parse(await dump(original));
    const mark = vi.fn();
    expect(await run(source, {snapshot, bindings: {mark}})).toMatchObject({ok: true, returnValue: [true,2]});
    expect(mark).not.toHaveBeenCalled();
  } finally {original.resume(); await original;}
});

it.each(["Map", "Set"].flatMap(kind => ["delete", "clear"].map(mutation => ({kind, mutation}))))(
  "continues $kind.$mutation inside callbacks across small budget slices", async ({kind, mutation}) => {
    const map = kind === "Map";
    const source = `const collection = new ${kind}(${map ? '[["a",1],["b",2],["c",3]]' : '["a","b","c"]'});
      const log=[];
      collection.forEach((value,key) => {
        log.push([key,value]);
        if(key==="a") {
          collection.${mutation}(${mutation === "delete" ? '"b"' : ""});
          ${map ? `collection.set("${mutation === "delete" ? "b" : "d"}",20)` : `collection.add("${mutation === "delete" ? "b" : "d"}")`};
        }
      }); return log;`;
    let snapshot: RunSnapshot | undefined;
    let result;
    for (let slice=0;slice<80;slice++) {
      const execution = run(source, {snapshot, budget: new Budget({maxSteps: 9})});
      try {result=await execution; break;}
      catch (error) {expect(error).toMatchObject({code: "budgetExceeded", budget: "steps"});}
      snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
      expect(snapshot?.execution).toBeDefined();
    }
    const expected = mutation === "delete" ? [["a",map ? 1 : "a"],["c",map ? 3 : "c"],["b",map ? 20 : "b"]]
      : [["a",map ? 1 : "a"],["d",map ? 20 : "d"]];
    expect(result).toMatchObject({ok: true, returnValue: expected});
  }
);

it.each(["missing-state", "guest-pending"])("rejects a callback checkpoint with %s", async mutation => {
  const source = "const other=new Set([99]);const m=new Map([[1,10],[2,20]]);m.forEach(v=>mark(v));return [...other];";
  const entered = Promise.withResolvers<void>();
  const original = run(source, {bindings: {mark: () => entered.resolve()}});
  try {
    await entered.promise;
    await original.pause();
    const snapshot = JSON.parse(await dump(original));
    const heap = snapshot.heap as Record<string, Record<string, unknown>>;
    const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === "Map.forEach")!;
    if (mutation === "missing-state") frame.state = {kind: "undefined"};
    else {
      const progress = heap[String((frame.state as {id: number}).id)].entries as Record<string, unknown>;
      const guest = Object.entries(heap).find(([, node]) => node.kind === "set" && Array.isArray(node.values) && node.values.includes(99))!;
      progress.pending = {kind: "ref", id: Number(guest[0])};
    }
    await expect(run(source, {snapshot, bindings: {mark: vi.fn()}})).rejects.toThrow();
  } finally {original.resume(); await original;}
});
