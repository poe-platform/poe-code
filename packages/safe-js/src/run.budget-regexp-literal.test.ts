import {expect, it} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([1, 2])("resumes RegExp literal compilation with %i step slices", async steps => {
  const source = 'let calls=0;await 0;calls++;const regex=/a/g;return [regex.source,regex.flags,calls]';
  const initial = run(source);
  let snapshot: RunSnapshot = JSON.parse(await dump(initial)), result;
  const expected = await initial;
  const checkpoints = new Set<string>();
  for (let slice = 0; slice < 80; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: steps})});
    try {result = await task; break;}
    catch (error) {expect(error).toMatchObject({budget: "steps"});}
    const saved = await dump(task, {onFailure: "checkpoint"});
    snapshot = JSON.parse(saved);
    expect(snapshot.execution).toBeDefined();
    expect(checkpoints.has(saved), "checkpoint must advance").toBe(false);
    checkpoints.add(saved);
  }
  expect(result).toMatchObject({ok: true, returnValue: expected.ok ? expected.returnValue : undefined});
});

it("restores literal compilation independently and rejects invalid parser progress", async () => {
  const source = 'let calls=0;await 0;calls++;return /[ab]+/u';
  const initial = run(source);
  let snapshot: RunSnapshot = JSON.parse(await dump(initial));
  const expected = await initial;
  for (let slice = 0; slice < 30; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: 3})});
    await expect(task).rejects.toMatchObject({budget: "steps"});
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    const heap = snapshot.heap as Record<string, any>;
    const expression = Object.values(heap).flatMap(node => Object.values(node.expressionStates ?? {}))
      .find((state: any) => state.kind === "regex-literal") as any;
    if (expression === undefined || heap[heap[expression.parser.id].entries.progress.id].entries.work === 0) continue;
    for (let restore = 0; restore < 2; restore++)
      expect(await run(source, {snapshot: structuredClone(snapshot)})).toMatchObject({ok: true, returnValue: expected.ok ? expected.returnValue : undefined});
    const {restore} = await import("./restore.js");
    heap[expression.parser.id].entries.position = -1;
    expect(() => restore(snapshot, {source})).toThrow();
    return;
  }
  throw new Error("No literal compiler checkpoint");
});

it("requires an untouched parser while literal preflight is suspended", async () => {
  const source = 'await 0;return /ab/g';
  const initial = run(source);
  let snapshot: RunSnapshot = JSON.parse(await dump(initial)); await initial;
  for (let slice = 0; slice < 10; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: 1})});
    await expect(task).rejects.toMatchObject({budget: "steps"});
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    const heap = snapshot.heap as Record<string, any>;
    const expression = Object.values(heap).flatMap(node => Object.values(node.expressionStates ?? {}))
      .find((state: any) => state.kind === "regex-literal" && state.index < 6) as any;
    if (expression === undefined) continue;
    const {restore} = await import("./restore.js");
    for (const change of ["position", "flags", "allocations", "depth", "work", "frame"]) {
      const changed = structuredClone(snapshot), nodes = changed.heap as Record<string, any>;
      const parser = nodes[expression.parser.id].entries;
      if (change === "position") parser.position = 1;
      else if (change === "flags") nodes[parser.flags.id].entries.ignoreCase = true;
      else if (change === "frame") nodes[nodes[parser.frames.id].items[0].id].entries.step = 1;
      else nodes[parser.progress.id].entries[change] = 1;
      expect(() => restore(changed, {source}), change).toThrow();
    }
    return;
  }
  throw new Error("No literal preflight checkpoint");
});
