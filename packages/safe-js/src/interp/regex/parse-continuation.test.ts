import {expect, it} from "vitest";
import {Budget} from "../budget.js";
import {CompileScope} from "./compile-guard.js";
import {createRegexParseState, parseRegex, type RegexParseState, type RegexPattern} from "./parse.js";

import {encodeReplayData, decodeReplayData} from "../../snapshot/replay-data.js";
import type {SandboxValue} from "../values.js";

const checkpoint = (state: RegexParseState): RegexParseState =>
  decodeReplayData(JSON.parse(JSON.stringify(encodeReplayData(state as unknown as SandboxValue)))) as unknown as RegexParseState;

const patterns = [
  ["", ""], ["a+", "g"], ["^(ab|c[0-9]+?)(?:x{2,4})?\\d\\D\\w\\W\\s\\S\\b\\B\\x41\\u0042.$", "gims"],
  ["(?<x>a)|(?<x>b)\\k<x>", "u"], ["\\2(a)(b)", ""], ["[\\d-a]\\123\\8\\c_", ""],
  ["(?im-s:(?<=a)(?!b).)", ""], ["[[a-z]&&[^aeiou]]", "v"], ["[\\q{ab|c}--[d]]", "v"],
  ["\\p{Script=Greek}\\P{ASCII}\\u{1f600}\\uD83D\\uDE00", "u"],
  ["(?<\\u0061>.)\\k<a>", "u"], ["(?<\\u{10400}>a)\\k<\\u{10400}>", "u"],
  ["a{2,}b{4}c{bad}\\xZ\\uZ", ""], ["[^]", ""], ["[\\q{|ab|😀}]", "v"],
  ["a{9007199254740993}b{0,9007199254740992}?c{9007199254740993,}", "u"],
  [`a{${"9".repeat(310)}}`, "v"], ["a{0009007199254740993,9007199254740994}", ""]
];

it.each(patterns)("resumes parsing %s with flags %s without repeating charged work", (source, flags) => {
  const normalBudget = new Budget(), lease = normalBudget.acquireCompileOwner(false), scope = new CompileScope(lease.owner);
  let expected: RegexPattern;
  try { expected = parseRegex(source, flags, scope); } finally { scope.dispose(); lease.release(); }
  let state = createRegexParseState(), actual: RegexPattern | undefined, steps = 0;
  for (let slice = 0; slice < 4000; slice++) {
    const budget = new Budget({maxSteps: 1}), operation = budget.acquireCompileOwner(false), compilation = new CompileScope(operation.owner);
    try { actual = parseRegex(source, flags, compilation, 0, state); steps += budget.stepsUsed; break; }
    catch (error) { expect(error).toMatchObject({budget: "steps"}); steps += budget.stepsUsed - 1; }
    finally { compilation.dispose(); operation.release(); }
    const saved = checkpoint(state);
    if (slice % 17 === 0) expect(parseRegex(source, flags, undefined, 0, checkpoint(saved))).toEqual(expected);
    state = checkpoint(saved);
  }
  expect(actual).toEqual(expected);
  expect(steps).toBe(normalBudget.stepsUsed);
});

it.each([
  ["(", ""], ["[a-", ""], ["a{3,2}", ""], ["*a", ""], ["a", "gg"], ["a", "uv"],
  ["\\k<x>", "u"], ["(?<x>a)(?<x>b)", "u"], ["[a--b&&c]", "v"], ["[^\\q{ab}]", "v"],
  ["\\u{110000}", "u"], ["(?<1>a)", "u"], ["(?i-i:a)", ""], ["\\p{NoSuchProperty}", "u"],
  ["a{9007199254740993,9007199254740992}", "u"], ["a{9007199254740993,x}", "u"]
])("retains syntax errors while parsing %s with flags %s", (source, flags) => {
  let expected: unknown;
  try { parseRegex(source, flags); } catch (error) { expected = error; }
  expect(expected).toBeInstanceOf(SyntaxError);
  let state = createRegexParseState(), actual: unknown;
  for (let slice = 0; slice < 1000; slice++) {
    const budget = new Budget({maxSteps: 1}), operation = budget.acquireCompileOwner(false), scope = new CompileScope(operation.owner);
    try { parseRegex(source, flags, scope, 0, state); throw new Error("Unexpected successful parse"); }
    catch (error) { if (error instanceof SyntaxError) { actual = error; break; } expect(error).toMatchObject({budget: "steps"}); }
    finally { scope.dispose(); operation.release(); }
    state = checkpoint(state);
  }
  expect(actual).toEqual(expected);
});

it('enforces a tighter compile allocation limit when resuming the final charge',()=>{
 let state=createRegexParseState();
 for(let slice=0;slice<100;slice++){
  const budget=new Budget({maxSteps:1}),lease=budget.acquireCompileOwner(false),scope=new CompileScope(lease.owner);
  try{parseRegex('abc','',scope,0,state);}catch(error){expect(error).toMatchObject({budget:'steps'});}
  finally{scope.dispose();lease.release();}
  if(state.frames.length===1&&state.frames[0].kind==="pattern"&&state.frames[0].step===4)break;
  state=checkpoint(state);
 }
 expect(state.frames).toHaveLength(1);expect(state.progress.work).toBeGreaterThan(0);
 const budget=new Budget({regexCompileAllocations:state.progress.allocations-1}),lease=budget.acquireCompileOwner(false),scope=new CompileScope(lease.owner);
 try{expect(()=>parseRegex('abc','',scope,0,checkpoint(state))).toThrow(expect.objectContaining({budget:'dataSize'}));}
 finally{scope.dispose();lease.release();}
 expect(budget.currentDataSize).toBe(0);
});
