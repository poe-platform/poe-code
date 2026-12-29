import {compilationSyntax} from "./dynamic-compilation.js";
import {expect, it, vi} from "vitest";
import * as tokenizer from "./tokenizer.js";
import {Budget} from "../interp/budget.js";
import {parseDynamicFunction, parseEvalScript, type DynamicCompilationProgress} from "./parser.js";

it.each(["eval", "Function"])("preserves %s syntax nesting limits with deferred RegExp compilation", kind => {
  const budget = new Budget({maxCallDepth: 1});
  const operation = budget.acquireCompileOwner(false);
  try {
    const source = "/x/; if (true) if (true) 0;";
    expect(() => kind === "eval" ? parseEvalScript(source, {}, operation.owner)
      : parseDynamicFunction("normal", "", source, operation.owner)).toThrow("If statement nesting limit exceeded");
  } finally {operation.release();}
});

it.each(["/abc/gi", "`x${/a/u}${`y${/b/g}`}`", "/a/; /b/; function f(){return /c/}"])("retains every paid compiler step: %s", source => {
  const scans = vi.spyOn(tokenizer.Lexer.prototype, "readRegexToken");
  const reference = new Budget();
  const initial = reference.acquireCompileOwner(false);
  try {parseEvalScript(source, {}, initial.owner);} finally {initial.release();}
  const expectedScans = scans.mock.calls.length;
  expect(expectedScans).toBeGreaterThan(0);
  scans.mockClear();
  const progress: DynamicCompilationProgress = {index: 0};
  let completed = false, total = 0;
  for (let slice = 0; slice < reference.stepsUsed + 1; slice++) {
    const budget = new Budget({maxSteps: 1});
    const operation = budget.acquireCompileOwner(false);
    try {parseEvalScript(source, {}, operation.owner, undefined, {progress}); completed = true;}
    catch (error) {expect(error).toMatchObject({budget: "steps"});}
    finally {total += Math.min(budget.stepsUsed, 1); operation.release();}
    if (completed) break;
  }
  expect(completed).toBe(true);
  expect(total).toBe(reference.stepsUsed);
  expect(scans).toHaveBeenCalledTimes(expectedScans);
  scans.mockRestore();
});

it.each([
  {source: "/abc/gi", steps: [87, 193], peak: [56, 63]},
  {source: "`x${/a/u}${`y${/b/g}`}`", steps: [119, 241], peak: [39, 47]},
  {source: "/a/; /b/; function f(){return /c/}", steps: [157, 306], peak: [39, 48]}
])("preserves compiler work and peak scratch charges: $source", ({source, steps, peak}) => {
  // Recorded compiler costs; template substitutions scan each RegExp once.
  for (const [index, kind] of ["eval", "Function"].entries()) {
    const budget = new Budget();
    const operation = budget.acquireCompileOwner(false);
    try {
      if (kind === "eval") parseEvalScript(source, {}, operation.owner);
      else parseDynamicFunction("normal", "", source, operation.owner);
    } finally {operation.release();}
    expect(budget.stepsUsed).toBe(steps[index]);
    expect(budget.peakDataSize).toBe(peak[index]);
    expect(budget.currentDataSize).toBe(0);
  }
});

it.each(["eval", "Function"])("preserves %s early RegExp errors before later syntax errors", kind => {
  const source = "/(/; let = ;";
  const compile = (owner?: Parameters<typeof parseEvalScript>[2], progress?: DynamicCompilationProgress) =>
    kind === "eval" ? parseEvalScript(source, {}, owner, undefined, {progress})
      : parseDynamicFunction("normal", "", source, owner, progress);
  let expected: unknown;
  try {compile();} catch (error) {expected = error;}
  expect(expected).toBeInstanceOf(SyntaxError);
  expect(String(expected)).toContain("group");
  const progress: DynamicCompilationProgress = {index: 0};
  let actual: unknown;
  for (let slice = 0; slice < 150; slice++) {
    const budget = new Budget({maxSteps: 1});
    const operation = budget.acquireCompileOwner(false);
    try {compile(operation.owner, progress);}
    catch (error) {if (error instanceof SyntaxError) {actual = error; break;} expect(error).toMatchObject({budget: "steps"});}
    finally {operation.release();}
  }
  expect(String(actual)).toBe(String(expected));
});

it("pays scanner allocation work before checking its live data charge", () => {
  const budget = new Budget({maxSteps: 14, dataSize: 6});
  const operation = budget.acquireCompileOwner(false);
  try {
    expect(() => parseEvalScript("/abc/gi", {}, operation.owner))
      .toThrow(expect.objectContaining({budget: "steps"}));
  } finally {operation.release();}
});

it("keeps lexical compiler state bounded by literals rather than pattern characters", () => {
  const counts: number[] = [];
  for (const size of [20, 20_000]) {
    const source = `/${"a".repeat(size)}/`;
    const progress: DynamicCompilationProgress = {index: 0};
    const budget = new Budget({maxSteps: source.length});
    const operation = budget.acquireCompileOwner(false);
    try {expect(() => parseEvalScript(source, {}, operation.owner, undefined, {progress})).toThrow();}
    finally {operation.release();}
    counts.push(compilationSyntax.get(progress)!.tasks.reduce((n, task) => n + task.operations.length, 0));
  }
  expect(counts[1]).toBe(counts[0]);
});

it.each(["success", "syntax error"])("releases retained syntax after %s", outcome => {
  const progress: DynamicCompilationProgress = {index: 0};
  try {parseEvalScript(outcome === "success" ? "/a/" : "/(/", {}, undefined, undefined, {progress});}
  catch (error) {expect(error).toBeInstanceOf(SyntaxError);}
  expect(compilationSyntax.has(progress)).toBe(false);
});

it.each(["source", "context"])("binds pending eval syntax to its actual %s", change => {
  const source = "/abc/gi";
  const progress: DynamicCompilationProgress = {index: 0};
  const budget = new Budget({maxSteps: source.length});
  const operation = budget.acquireCompileOwner(false);
  try {expect(() => parseEvalScript(source, {}, operation.owner, undefined, {progress})).toThrow();}
  finally {operation.release();}
  expect(() => parseEvalScript(change === "source" ? "/xyz/gi" : source, change === "context" ? {strict: true} : {}, undefined, undefined, {progress}))
    .toThrow("Pending eval syntax does not match its source and context");
});
