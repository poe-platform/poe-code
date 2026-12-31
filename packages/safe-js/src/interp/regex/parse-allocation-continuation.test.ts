import {expect, it} from "vitest";
import {Budget} from "../budget.js";
import {CompileScope} from "./compile-guard.js";
import {createRegexParseState, parseRegex} from "./parse.js";

it.each([
  ["a|bc", ""], ["(ab)+?", ""], ["(?<x>a)|(?<x>b)\\k<x>", "u"],
  ["(?im-s:(?<=a)(?!b).)", ""], ["[\\d-a]\\123\\8\\c_", ""],
  ["[[a-z]&&[^aeiou]]", "v"], ["[\\q{ab|c}--[d]]", "v"],
  ["\\p{ASCII}\\P{Script=Greek}\\x41\\uD83D\\uDE00", "u"], ["a{2,4}b{3}c{2,}", ""],
  ["", ""], ["^\\b\\B\\2(a)(b)\\n$", ""], ["(?<\\u{10400}>.)\\k<\\u{10400}>", "u"],
  ["[\\q{|ab|😀}]\\p{Basic_Emoji}", "v"], ["a{9007199254740993,}\\u{1f600}", "u"]
])("preserves grammar and accounting across every allocation of %s (%s)", (source, flags) => {
  const normal = new Budget(), owner = normal.acquireCompileOwner(false), scope = new CompileScope(owner.owner);
  const full = createRegexParseState();
  let expected;
  try {expected = parseRegex(source, flags, scope, 0, full);}
  finally {scope.dispose(); owner.release();}
  for (const name of ["regexCompileAllocations", "dataSize", "arrayLength"] as const) {
    const maximum = name === "regexCompileAllocations" ? full.progress.allocations : name === "dataSize" ? normal.peakDataSize : 4;
    for (let limit = name === "regexCompileAllocations" ? 1 : 0; limit < maximum; limit++) {
      const budget = new Budget({[name]: limit}), lease = budget.acquireCompileOwner(false), compilation = new CompileScope(lease.owner);
      const state = createRegexParseState();
      let failed = false;
      try {parseRegex(source, flags, compilation, 0, state);}
      catch (error) {expect(error).toMatchObject({budget: name === "regexCompileAllocations" ? "dataSize" : name}); failed = true;}
      finally {compilation.dispose(); lease.release();}
      if (!failed) continue;
      for (let cycle = 0; cycle < 2; cycle++) {
        const resumed = structuredClone(state);
        const next = new Budget(), nextLease = next.acquireCompileOwner(false), nextScope = new CompileScope(nextLease.owner);
        try {
          expect(parseRegex(source, flags, nextScope, 0, resumed), `${name}=${limit}`).toEqual(expected);
          expect(resumed.progress.allocations, `${name}=${limit}`).toBe(full.progress.allocations);
          expect(budget.stepsUsed + next.stepsUsed, `${name}=${limit}`).toBe(normal.stepsUsed);
        } finally {nextScope.dispose(); nextLease.release();}
      }
    }
  }
});

it.each([
  ["(?<x>a)(?<x>b)", "u"], ["[a--b&&c]", "v"], ["[^\\q{ab}]", "v"],
  ["\\p{NoSuchProperty}", "u"], ["a{3,2}", "u"], ["(?<1>a)", "u"]
])("preserves syntax errors after allocation recovery of %s (%s)", (source, flags) => {
  let expected: unknown;
  try {parseRegex(source, flags);} catch (error) {expected = error;}
  expect(expected).toBeInstanceOf(SyntaxError);
  for (let limit = 1; limit < 100; limit++) {
    const state = createRegexParseState(), budget = new Budget({regexCompileAllocations: limit});
    const lease = budget.acquireCompileOwner(false), scope = new CompileScope(lease.owner);
    try {parseRegex(source, flags, scope, 0, state);}
    catch (error) {
      if (error instanceof SyntaxError) {expect(error).toEqual(expected); break;}
      expect(error).toMatchObject({budget:"dataSize"});
      expect(() => parseRegex(source, flags, undefined, 0, structuredClone(state))).toThrow(expected as Error);
    } finally {scope.dispose(); lease.release();}
  }
});
