import {expect, it} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";
import {restore} from "./restore.js";
import {SnapshotValidationError} from "./snapshot/validation.js";

it.each([
  ['"aa".replaceAll("a","x")', "xx"],
  ['"aa".replace("a","$&x")', "axa"],
  ['"aa".replaceAll("", "|")', "|a|a|"],
])("resumes literal replacement %s", async (expression, expected) => {
  const source = `await 0;return ${expression}`;
  const initial = run(source, {budget: new Budget({maxSteps: 10000})});
  let snapshot: RunSnapshot = JSON.parse(await dump(initial)), result;
  expect(await initial).toMatchObject({ok: true, returnValue: expected});
  const seen = new Set<string>();
  for (let slice = 0; slice < 30; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: 1})});
    try {result = await task; break;}
    catch (error) {expect(error).toMatchObject({budget: "steps"});}
    const saved = await dump(task, {onFailure: "checkpoint"});
    expect(seen.has(saved), "checkpoint must advance").toBe(false);
    seen.add(saved); snapshot = JSON.parse(saved);
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok: true, returnValue: expected});
});


it.each(["index", "positions", "length"])("validates the saved literal replacement %s", async key => {
  const source = 'await 0;return "aa".replaceAll("a", "x")';
  const initial = run(source); let snapshot: RunSnapshot = JSON.parse(await dump(initial)); await initial;
  for (let slice = 0; slice < 15; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: 1})});
    await expect(task).rejects.toMatchObject({budget: "steps"});
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    const heap = snapshot.heap as Record<string, any>;
    const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === "String.replaceAll");
    const literal = frame && heap[frame.state.id].entries.literal;
    if (literal === undefined) continue;
    heap[literal.id].entries[key] = key === "index" ? -1 : 1.5;
    expect(() => restore(snapshot, {source})).toThrow(SnapshotValidationError);
    return;
  }
  throw new Error("Missing literal cursor");
});


it("preserves converted inputs and substitution tokens across independent restores", async () => {
  const source = `let calls=[];const receiver={toString(){calls.push("receiver");return "aba"}};
    const search={toString(){calls.push("search");return "a"}};
    const replacement={toString(){calls.push("replacement");return "$$:$&"}};await 0;
    return [String.prototype.replaceAll.call(receiver,search,replacement),calls]`;
  const expected = {ok: true, returnValue: ["$:ab$:a", ["receiver", "search", "replacement"]]};
  const initial = run(source); let snapshot: RunSnapshot = JSON.parse(await dump(initial));
  expect(await initial).toMatchObject(expected);
  for (let slice = 0; slice < 40; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: 2})});
    await expect(task).rejects.toMatchObject({budget: "steps"});
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    const heap = snapshot.heap as Record<string, any>;
    const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === "String.replaceAll");
    if (!frame || !heap[frame.state.id].entries.literal) continue;
    for (let restore = 0; restore < 2; restore++)
      expect(await run(source, {snapshot: structuredClone(snapshot)})).toMatchObject(expected);
    return;
  }
  throw new Error("Missing literal continuation after conversions");
});
