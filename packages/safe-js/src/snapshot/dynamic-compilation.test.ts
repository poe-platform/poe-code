import {serialize, type RuntimeSnapshotValue} from "./serialize.js";
import {validateGuestHeapNode} from "./guest-heap-validation.js";
import {expect, it} from "vitest";
import {Budget} from "../interp/budget.js";
import {parseEvalScript, type DynamicCompilationProgress} from "../parse/parser.js";
import {captureGuestHeapNode} from "./guest-heap.js";

it("captures compiler accounting independently of later execution", () => {
  const source = "/abc/gi";
  const progress: DynamicCompilationProgress = {index: 0};
  const budget = new Budget({maxSteps: source.length + 1});
  const operation = budget.acquireCompileOwner(false);
  try {expect(() => parseEvalScript(source, {}, operation.owner, undefined, {progress})).toThrow();}
  finally {operation.release();}
  const saved = captureGuestHeapNode(progress, value => value);
  expect(saved?.kind).toBe("dynamic-compilation");
  const expected = JSON.stringify(saved);
  parseEvalScript(source, {}, undefined, undefined, {progress});
  expect(JSON.stringify(saved)).toBe(expected);
});

it.each(["/abc/gi", "/(?<x>a|b){2}/u", "`x${/a/u}${`y${/b/g}`}`"])("accepts every saved compiler cursor: %s", source => {
  const progress: DynamicCompilationProgress = {index: 0};
  let completed = false;
  for (let slice = 0; slice < 500; slice++) {
    const budget = new Budget({maxSteps: 1});
    const operation = budget.acquireCompileOwner(false);
    try {parseEvalScript(source, {}, operation.owner, undefined, {progress}); completed = true;}
    catch (error) {expect(error).toMatchObject({budget: "steps"});}
    finally {operation.release();}
    if (completed) break;
    const saved = JSON.parse(JSON.stringify(serialize({source: "0;", currentAstNodeId: 1,
      scopeChain: [{id: "compiler", bindings: {progress: progress as unknown as RuntimeSnapshotValue}}],
      callStack: [], pendingPromises: [], moduleBindings: {}})));
    for (const node of Object.values(saved.heap ?? {}))
      expect(() => validateGuestHeapNode(node, saved.heap), JSON.stringify(progress)).not.toThrow();
  }
  expect(completed).toBe(true);
});

it.each([{regexCompileAllocations: 4}, {dataSize: 6}, {arrayLength: 0}])("retains compiler admission after %j", limits => {
  const source = "/abc/gi";
  const progress: DynamicCompilationProgress = {index: 0};
  const budget = new Budget(limits);
  const operation = budget.acquireCompileOwner(false);
  try {expect(() => parseEvalScript(source, {}, operation.owner, undefined, {progress})).toThrow();}
  finally {operation.release();}
  const saved = JSON.parse(JSON.stringify(serialize({source: "0;", currentAstNodeId: 1,
    scopeChain: [{id: "compiler", bindings: {progress: progress as unknown as RuntimeSnapshotValue}}],
    callStack: [], pendingPromises: [], moduleBindings: {}})));
  for (const node of Object.values(saved.heap ?? {})) expect(() => validateGuestHeapNode(node, saved.heap)).not.toThrow();
  expect(parseEvalScript(source, {}, undefined, undefined, {progress}).node.type).toBe("Module");
});

it("copies source metadata out of the running compiler", () => {
  const source = "/abc/gi", progress: DynamicCompilationProgress = {index: 0};
  const budget = new Budget({maxSteps: source.length}), operation = budget.acquireCompileOwner(false);
  try {expect(() => parseEvalScript(source, {}, operation.owner, undefined, {progress})).toThrow();}
  finally {operation.release();}
  const saved = captureGuestHeapNode(progress, value => value);
  if (saved?.kind !== "dynamic-compilation" || saved.syntax?.kind !== "eval") throw new Error("Missing eval syntax");
  saved.syntax.body = "/xyz/gi";
  saved.syntax.context.strict = true;
  saved.syntax.context.privateNames.push("#x");
  expect(progress.syntax).toMatchObject({body: source, context: {strict: false, privateNames: []}});
  expect(() => parseEvalScript(source, {}, undefined, undefined, {progress})).not.toThrow();
});
