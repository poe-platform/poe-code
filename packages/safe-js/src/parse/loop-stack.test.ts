import { expect, it } from "vitest";
import { parseEvalScript, parseExecutableModule, parseModule, parseSourceModule } from "./parser.js";

const parsers = [
  { name: "diagnostic", parse: (source: string) => parseModule(source) },
  { name: "executable", parse: (source: string) => parseExecutableModule(source) },
  { name: "compact module", parse: (source: string) =>
    parseSourceModule(source, "loops.js", undefined, { compactAst: true }).module },
  { name: "compact script", parse: (source: string) =>
    parseEvalScript(source, {}, undefined, "loops.js", { compactAst: true }).node }
];

it.each(parsers.flatMap(parser => [
  { ...parser, syntax: "while", source: "while(false)".repeat(2048) + ";" },
  { ...parser, syntax: "do while", source: "do ".repeat(1024) + ";" + "while(false);".repeat(1024) },
  { ...parser, syntax: "mixed if/block/while", source: "if(true){while(false)".repeat(1024) + ";" + "}".repeat(1024) }
]))("parses deeply nested $syntax statements: $name", ({ parse, source }) => {
  expect(() => parse(source)).not.toThrow();
});

it.each([
  'outer: while(false) { if(true) do { continue outer; } while(false); break outer; }',
  'if(true) do ; while(false); else ;',
  'do if(false) while(false); else do ; while(false); while(false);'
])("preserves loop labels and do-while statement boundaries: %s", source => {
  expect(() => parseExecutableModule(source)).not.toThrow();
});

it.each([
  'while(false) function f() {}',
  'do const x=1; while(false);',
  'while(false) {} break;',
  'do {} while(false); continue;',
  'while(false) { function f() { break; } }',
  'outer: while(false) { function f() { continue outer; } }'
])("preserves loop-body grammar and control-flow boundaries: %s", source => {
  expect(() => parseExecutableModule(source)).toThrow();
});

it("allows Annex B if-clause functions inside sloppy loop bodies only", () => {
  const source = 'while(false) if(true) function f() {}';
  expect(() => parseEvalScript(source)).not.toThrow();
  expect(() => parseEvalScript(source, { strict: true })).toThrow();
});
