import { expect, it } from "vitest";
import { parseEvalScript, parseExecutableModule, parseModule, parseSourceModule } from "./parser.js";

const parsers = [
  { name: "diagnostic", parse: (source: string) => parseModule(source) },
  { name: "executable", parse: (source: string) => parseExecutableModule(source) },
  { name: "compact module", parse: (source: string) =>
    parseSourceModule(source, "switch.js", undefined, { compactAst: true }).module },
  { name: "compact script", parse: (source: string) =>
    parseEvalScript(source, {}, undefined, "switch.js", { compactAst: true }).node }
];

it.each(parsers.flatMap(parser => [
  { ...parser, syntax: "default clauses", source: "switch(0){default:".repeat(1024) + "0;" + "}".repeat(1024) },
  { ...parser, syntax: "case clauses", source: "switch(0){case 0:case 1:".repeat(1024) + "0;" + "default:}".repeat(1024) },
  { ...parser, syntax: "mixed statements", source: "switch(0){case 0:try{while(false)if(true){".repeat(1024) + ";" + "}}finally{}}".repeat(1024) }
]))("parses deeply nested switch $syntax: $name", ({ parse, source }) => {
  expect(() => parse(source)).not.toThrow();
});

it.each([
  "switch (0) { default: default: }",
  "switch (0) { case 0 }",
  "switch (0) { 1; }",
  "switch (0) { case 0:",
  "switch (0) { case 0: let x; default: let x; }",
  "switch (0) { case 0: let x; default: var x; }",
  "switch (0) { case 0: continue; }",
  "switch (0) { case 0: function f() { break; } }",
  "switch (0) {} break;",
  "switch (0) { case 0: using r = null; }"
])("preserves switch scope and grammar errors: %s", source => {
  expect(() => parseExecutableModule(source)).toThrow();
});

it.each([
  "switch (0) {}",
  "switch (0) { case 0: default: case 1: break; }",
  "switch (0) { case 0: { let x; } default: { let x; } }",
  "switch (0) { case 0: { using r = null; } }",
  "outer: while (false) { switch (0) { case 0: continue outer; default: break; } }",
  "label: switch (0) { default: break label; }",
  "if (true) switch (0) { default: ; } else switch (1) {}"
])("preserves valid switch scopes and statement boundaries: %s", source => {
  expect(() => parseExecutableModule(source)).not.toThrow();
});
