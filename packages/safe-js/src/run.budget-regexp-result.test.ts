import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each(['re.exec("a")', '"a".match(re)', '"aa".match(global)'])("retains a completed match when result allocation exceeds its budget: %s", async expression => {
  const source = `const re=/(a)/;const global=/(a)/g;await 0;mark();const result=${expression};return result[1]`;
  let calls = 0;
  const bindings = {mark: declareHostOperation(() => ++calls, "re-issue")};
  const initial = run(source, {bindings});
  let snapshot: RunSnapshot = JSON.parse(await dump(initial));
  expect(await initial).toMatchObject({ok: true, returnValue: "a"});
  calls = 0;
  const limited = run(source, {snapshot, bindings, budget: new Budget({arrayLength: 1})});
  await expect(limited).rejects.toMatchObject({budget: "arrayLength"});
  snapshot = JSON.parse(await dump(limited, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  expect(calls).toBe(1);
  for (let restore = 0; restore < 2; restore++) {
    expect(await run(source, {snapshot: structuredClone(snapshot), bindings})).toMatchObject({ok: true, returnValue: "a"});
    expect(calls).toBe(1);
  }
});

it("does not rematch a long input after increasing the output budget", async () => {
  const source = 'const re=/(a+)/g;const input="a".repeat(100);await 0;const result=re.exec(input);return [result[1].length,re.lastIndex]';
  const initial = run(source);
  let snapshot: RunSnapshot = JSON.parse(await dump(initial));
  expect(await initial).toMatchObject({ok: true, returnValue: [100,100]});
  for (let failure = 0; failure < 2; failure++) {
    const task = run(source, {snapshot, budget: new Budget({arrayLength: 1})});
    await expect(task).rejects.toMatchObject({budget: "arrayLength"});
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(await run(source, {snapshot, budget: new Budget({maxSteps: 40})})).toMatchObject({ok: true, returnValue: [100,100]});
});

it.each(["/(a)(b)?/d", "/(?<x>a)(?<y>b)?/d"])("retains capture and index aliases after result admission: %s", async pattern => {
  const source = `const re=${pattern};await 0;const result=re.exec("a");return [result[1],result[2],result.indices[1],result.indices[2],result.groups?.x,result.indices.groups?.x===result.indices[1]]`;
  const initial = run(source);
  let snapshot: RunSnapshot = JSON.parse(await dump(initial));
  const expected = await initial;
  const task = run(source, {snapshot, budget: new Budget({arrayLength: 2})});
  await expect(task).rejects.toMatchObject({budget: "arrayLength"});
  snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  expect(await run(source, {snapshot})).toMatchObject({ok: true, returnValue: expected.ok ? expected.returnValue : undefined});
});

it("retains unmatched captures while collecting global matches", async () => {
  const source = 'const re=/(a)(b)?/g;await 0;return "aaa".match(re)';
  const initial = run(source);
  let snapshot: RunSnapshot = JSON.parse(await dump(initial));
  await initial;
  const task = run(source, {snapshot, budget: new Budget({arrayLength: 2})});
  await expect(task).rejects.toMatchObject({budget: "arrayLength"});
  snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  expect(await run(source, {snapshot})).toMatchObject({ok: true, returnValue: ["a","a","a"]});
});

it("retains an index pair when its array admission exceeds the result length", async () => {
  const source = 'const re=/a/d;await 0;return re.exec("a").indices[0]';
  const initial = run(source);
  let snapshot: RunSnapshot = JSON.parse(await dump(initial));
  await initial;
  const task = run(source, {snapshot, budget: new Budget({arrayLength: 1})});
  await expect(task).rejects.toMatchObject({budget: "arrayLength"});
  snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  expect(await run(source, {snapshot})).toMatchObject({ok: true, returnValue: [0,1]});
});

it("rejects malformed saved result captures before resuming", async () => {
  const source = 'const re=/(a)/;await 0;return re.exec("a")';
  const initial = run(source);
  const before: RunSnapshot = JSON.parse(await dump(initial)); await initial;
  const task = run(source, {snapshot: before, budget: new Budget({arrayLength: 1})});
  await expect(task).rejects.toMatchObject({budget: "arrayLength"});
  const snapshot: RunSnapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const heap = snapshot.heap as Record<string, any>;
  const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === "RegExp.exec");
  const matcher = heap[heap[frame.state.id].entries.matcher.id].entries;
  heap[matcher.match.id].entries.captures = matcher.active;
  const {restore} = await import("./restore.js");
  expect(() => restore(snapshot, {source})).toThrow();
});

it("checks saved match fields against the pattern flags and group names", async () => {
  const source = 'const re=/(?<x>a)/d;await 0;return re.exec("a")';
  const initial = run(source);
  const before: RunSnapshot = JSON.parse(await dump(initial)); await initial;
  const task = run(source, {snapshot: before, budget: new Budget({arrayLength: 1})});
  await expect(task).rejects.toMatchObject({budget: "arrayLength"});
  const snapshot: RunSnapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const {restore} = await import("./restore.js");
  for (const change of ["indices", "groups", "indicesGroups", "group-name", "whole-match"]) {
    const changed = structuredClone(snapshot), heap = changed.heap as Record<string, any>;
    const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === "RegExp.exec");
    const matcher = heap[heap[frame.state.id].entries.matcher.id].entries;
    const match = heap[matcher.match.id].entries;
    if (change === "group-name") heap[match.groups.id].entries.extra = "a";
    else if (change === "whole-match") heap[match.indices.id].items[0] = {kind: "undefined"};
    else delete match[change];
    expect(() => restore(changed, {source}), change).toThrow();
  }
});
