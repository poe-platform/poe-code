import { expect, it } from "vitest";
import { parseEvalScript, parseModule, parseSourceModule, type Expression } from "./parser.js";

const parsers = [
  { name: "ordinary", parse: (source: string) => parseModule(source) },
  { name: "compact module", parse: (source: string) =>
    parseSourceModule(source, "expressions.js", undefined, { compactAst: true }).module },
  { name: "compact script", parse: (source: string) =>
    parseEvalScript(source, {}, undefined, "expressions.js", { compactAst: true }).node }
];

it.each(parsers)("parses deep exponentiation with right associativity: $name", ({ parse }) => {
  const depth = 4096;
  const source = "2 ** ".repeat(depth) + "1;";
  const statement = parse(source).body[0]!;
  if (statement.type !== "ExpressionStatement") throw new Error("Expected expression");
  let expression: Expression = statement.expression;
  for (let index = 0; index < depth; index++) {
    expect(expression.type).toBe("BinaryExpression");
    if (expression.type !== "BinaryExpression") throw new Error("Expected binary expression");
    expect(expression.operator).toBe("**");
    expect(expression.left).toMatchObject({ type: "NumericLiteral", value: 2 });
    expect(expression.span.start.offset).toBe(index * 5);
    expect(expression.span.end.offset).toBe(source.length - 1);
    expression = expression.right;
  }
  expect(expression).toMatchObject({ type: "NumericLiteral", value: 1 });
});

it.each(parsers)("avoids a recursive precedence tower at each nested operand: $name", ({ parse }) => {
  for (const [before, after] of [["[", "]"], ["({x:", "})"], ["f(", ")"], ["(1+", ")"]]) {
    expect(() => parse(before.repeat(512) + "1" + after.repeat(512) + ";")).not.toThrow();
  }
});

it.each(["??", "||", "&&", "|", "^", "&", "==", "in", "+", "**"])(
  "does not interpret a quoted %s as an operator", operator => {
    expect(() => parseEvalScript(`1 '${operator}' 2;`)).toThrow();
  }
);

it.each(parsers)("parses nested constructor arguments without retaining host calls: $name", ({ parse }) => {
  expect(() => parse("new F(".repeat(1024) + "1" + ")".repeat(1024) + ";")).not.toThrow();
});

it.each(parsers)("parses chained yield operands without retaining host calls: $name", ({ parse }) => {
  expect(() => parse("function* f() { " + "yield ".repeat(2048) + "1; }")).not.toThrow();
});

it.each(parsers)("distinguishes private names from operators, including after ASI: $name", ({ parse }) => {
  for (const name of ["in", "instanceof"]) {
    expect(() => parse(`class C { #${name}; m(o) { return 1 #${name} 2; } }`)).toThrow();
    expect(() => parse(`class C { #${name}; m(o) { a\n#${name} in o; } }`)).not.toThrow();
  }
});

it.each(parsers)("restricts destructuring assignment to the equals operator: $name", ({ parse }) => {
  for (const operator of ["+=", "-=", "*=", "/=", "%=", "**=", "<<=", ">>=", ">>>=", "&=", "^=", "|=", "&&=", "||=", "??="]) {
    expect(() => parse(`[a] ${operator} value;`)).toThrow();
    expect(() => parse(`({a} ${operator} value);`)).toThrow();
    expect(() => parse(`[a].x ${operator} value;`)).not.toThrow();
  }
  expect(() => parse("[a] = value; ({a} = value);")).not.toThrow();
});

it.each(parsers)("requires grouping for an update expression in class heritage: $name", ({ parse }) => {
  for (const operator of ["++", "--"]) {
    expect(() => parse(`class C extends B${operator} {}`)).toThrow();
    expect(() => parse(`class C extends (B${operator}) {}`)).not.toThrow();
  }
});
