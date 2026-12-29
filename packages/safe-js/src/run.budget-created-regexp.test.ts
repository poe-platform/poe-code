import {expect, it} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";
import {restore} from "./restore.js";
import {SnapshotValidationError} from "./snapshot/validation.js";

it.each([
  ["match", 'return "a".match("a")[0]', "a"],
  ["search", 'return "a".search("a")', 0],
  ["matchAll", 'return Array.from("a".matchAll("a"),m=>m[0])', ["a"]],
])("resumes String.%s pattern compilation", async (_name, body, expected) => {
  const source = `await 0;${body}`;
  const initial = run(source, {budget: new Budget({maxSteps: 10000})});
  let snapshot: RunSnapshot = JSON.parse(await dump(initial)), result;
  expect(await initial).toMatchObject({ok: true, returnValue: expected});
  const checkpoints = new Set<string>();
  for (let slice = 0; slice < 80; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: 2})});
    try {result = await task; break;}
    catch (error) {expect(error).toMatchObject({budget: "steps"});}
    const saved = await dump(task, {onFailure: "checkpoint"});
    expect(checkpoints.has(saved), "checkpoint must advance").toBe(false);
    checkpoints.add(saved); snapshot = JSON.parse(saved);
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok: true, returnValue: expected});
});


it("validates the saved compiler for a string pattern", async () => {
  const source = 'await 0;return "a".match("a")[0]';
  const initial = run(source);
  let snapshot: RunSnapshot = JSON.parse(await dump(initial)); await initial;
  for (let slice = 0; slice < 10; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: 2})});
    await expect(task).rejects.toMatchObject({budget: "steps"});
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    const heap = snapshot.heap as Record<string, any>;
    const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === "String.match");
    const created = frame && heap[frame.state.id].entries.created;
    const parser = created && heap[created.id].entries.parser;
    if (parser === undefined) continue;
    heap[parser.id].entries.position = -1;
    expect(() => restore(snapshot, {source})).toThrow(SnapshotValidationError);
    return;
  }
  throw new Error("Missing parser checkpoint");
});


it.each(["[ab]", "["])("does not repeat coercion when independently restoring compilation of %s", async pattern => {
  const source = `let conversions=0;const pattern={toString(){conversions++;return ${JSON.stringify(pattern)}}};await 0;
    try{return ["a".match(pattern)[0],conversions]}catch(error){return [error.name,conversions]}`;
  const expected = {ok: true, returnValue: [pattern === "[" ? "SyntaxError" : "a", 1]};
  const initial = run(source, {budget: new Budget({maxSteps: 10000})});
  let snapshot: RunSnapshot = JSON.parse(await dump(initial));
  expect(await initial).toMatchObject(expected);
  for (let slice = 0; slice < 40; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: 2})});
    await expect(task).rejects.toMatchObject({budget: "steps"});
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    const heap = snapshot.heap as Record<string, any>;
    const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === "String.match");
    const created = frame && heap[frame.state.id].entries.created;
    if (created === undefined || heap[created.id].entries.phase !== "compile") continue;
    for (let restore = 0; restore < 2; restore++)
      expect(await run(source, {snapshot: structuredClone(snapshot), budget: new Budget({maxSteps: 10000})})).toMatchObject(expected);
    return;
  }
  throw new Error("Missing compiler suspension after coercion");
});
