import { expect, it } from "vitest";
import { parseEvalScript, parseModule, parseSourceModule, type Statement } from "./parser.js";

const parsers = [
  { name: "ordinary", parse: (source: string) => parseModule(source).body[0]! },
  { name: "compact module", parse: (source: string) =>
    parseSourceModule(source, "blocks.js", undefined, { compactAst: true }).module.body[0]! },
  { name: "compact script", parse: (source: string) =>
    parseEvalScript(source, {}, undefined, "blocks.js", { compactAst: true }).node.body[0]! }
];

it.each(parsers)("parses deeply nested blocks with exact spans: $name", ({ parse }) => {
  const depth = 2048;
  const source = "{".repeat(depth) + "1;" + "}".repeat(depth);
  let statement: Statement = parse(source);
  for (let index = 0; index < depth; index++) {
    expect(statement.type).toBe("BlockStatement");
    expect(statement.span.start.offset).toBe(index);
    expect(statement.span.end.offset).toBe(source.length - index);
    if (statement.type !== "BlockStatement") throw new Error("Expected block");
    expect(statement.body).toHaveLength(1);
    statement = statement.body[0]!;
  }
  expect(statement).toMatchObject({ type: "ExpressionStatement", expression: { value: 1 } });
});

it.each(parsers)("preserves declarations and siblings in nested blocks: $name", ({ parse }) => {
  expect(() => parse("{ let x; { let x; } { let x; } let y; }")).not.toThrow();
  expect(() => parse("{ let x; { var x; } }")).toThrow();
  expect(() => parse("{ { let x; } let x; let x; }")).toThrow();
  expect(() => parse("{ { 1; } 2;")).toThrow("Unterminated block");
  expect(() => parse("{ if (a) { if (b) c; else d; } else { e; } f; }")).not.toThrow();
});

it("keeps strict directives limited to function and script bodies", () => {
  expect(() => parseEvalScript('{ "use strict"; with ({}) {} }')).not.toThrow();
  expect(() => parseEvalScript('function f() { "use strict"; { with ({}) {} } }')).toThrow();
  expect(() => parseEvalScript('function f(a = 1) { { "use strict"; } }')).not.toThrow();
  expect(() => parseEvalScript('function f(a = 1) { "use strict"; {} }')).toThrow();
});
