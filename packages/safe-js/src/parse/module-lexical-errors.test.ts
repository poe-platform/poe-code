import {expect, it} from "vitest";
import {parseSourceModule} from "./source-module.js";

it.each([
  {source: "<!-- comment\nexport {};", line: 1, column: 1},
  {source: "--> comment\nexport {};", line: 1, column: 1},
  {source: "/* comment */ --> comment\nexport {};", line: 1, column: 15},
  {source: "export const value=1;\n<!-- comment", line: 2, column: 1},
  {source: 'export const value = "unterminated'},
  {source: "export const value = 1e;"},
  {source: "export const value = 0x;"},
  {source: "export const value = \\uZZZZ;"},
  {source: "export {}; /* unterminated"}
].flatMap(input => [false, true].map(compactAst => ({...input, compactAst}))))(
  "reports module lexical errors as SyntaxError with source details ($source, compact: $compactAst)", ({source, line, column, compactAst}) => {
    let failure: unknown;
    try {parseSourceModule(source, "invalid-module.js", undefined, {compactAst});}
    catch(error) {failure=error;}
    expect(failure).toBeInstanceOf(SyntaxError);
    expect(failure).toMatchObject({filename: "invalid-module.js", line: line ?? expect.any(Number), column: column ?? expect.any(Number)});
  }
);

it.each(([
  ["break missing <!--", "Unknown break label 'missing'."],
  ["function f() { for await <!--", "for await is only valid at top level or inside an async function."]
] as const).flatMap(([source, message]) => [false, true].map(compactAst => ({source, message, compactAst}))))(
  "preserves the first parser error when the next token is invalid ($source, compact: $compactAst)", ({source, message, compactAst}) => {
    let failure: unknown;
    try {parseSourceModule(source, "invalid-module.js", undefined, {compactAst});}
    catch(error) {failure=error;}
    expect(failure).toBeInstanceOf(SyntaxError);
    expect(failure).toMatchObject({filename: "invalid-module.js", message: expect.stringContaining(message)});
  }
);
