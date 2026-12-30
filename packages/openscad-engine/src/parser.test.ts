import { expect, test } from "vitest";
import { parseScad } from "./parser.js";

test("parses named arguments, nested children, modifiers and declarations", () => {
  const result = parseScad(`
    module bolt(r=2, h=8) { cylinder(r=r, h=h, $fn=32); }
    function double(x) = x * 2;
    size = double(3);
    difference() { !bolt(h=size); #translate([0,0,1]) sphere(1); }
  `);
  expect(result.map(node => node.kind)).toEqual(["module", "function", "assignment", "call"]);
  expect(result[0]).toMatchObject({ name: "bolt", parameters: [{ name: "r" }, { name: "h" }] });
  expect(result[3]).toMatchObject({ name: "difference", children: [{ kind: "block", statements: [
    { kind: "call", name: "bolt", modifiers: ["!"] },
    { kind: "call", name: "translate", modifiers: ["#"], children: [{ name: "sphere" }] }
  ] }] });
});

test("retains precedence, associativity, indexing and function values", () => {
  const result = parseScad("f = function(x) x^2; a = -2^3^2 + f([1,2][0]) * 4; b = a > 2 ? a : 0;");
  expect(result[0]).toMatchObject({ value: { kind: "function", parameters: [{ name: "x" }] } });
  expect(result[1]).toMatchObject({ value: { kind: "binary", operator: "+", left: {
    kind: "unary", operator: "-", operand: { kind: "binary", operator: "^",
      right: { kind: "binary", operator: "^" } }
  }, right: { kind: "binary", operator: "*", left: { kind: "invoke" } } } });
  expect(result[2]).toMatchObject({ value: { kind: "conditional" } });
});

test("does not confuse punctuation strings with grammar tokens", () => {
  expect(parseScad('a=[")", "]", "else", "(", "+"]; b=true ? str("(", 3, ")") : ""; c=assert(true,str("x", ")"));')).toMatchObject([
    { value: { elements: [{ value: ")" }, { value: "]" }, { value: "else" }, { value: "(" }, { value: "+" }] } },
    { value: { kind: "conditional", then: { kind: "invoke", arguments: [{ value: { value: "(" } }, {}, { value: { value: ")" } }] } } },
    { value: { kind: "prefix", name: "assert" } }
  ]);
});

test("parses ranges and nested comprehensions including C-style loops", () => {
  const result = parseScad(`
    a = [for(i=[0:2:10], j=[1,2]) if(i>j) each [i,j] else [0]];
    b = [for(i=0; i<3; i=i+1) let(x=i*2) x];
  `);
  expect(result[0]).toMatchObject({ value: { kind: "vector", elements: [{ kind: "for", bindings: [
    { name: "i", value: { kind: "range", step: { value: 2 } } }, { name: "j" }
  ], body: { kind: "if", then: { kind: "each" }, otherwise: { kind: "vector" } } }] } });
  expect(result[1]).toMatchObject({ value: { elements: [{ kind: "forC", condition: { operator: "<" },
    updates: [{ name: "i" }], body: { kind: "let" } }] } });
});

test("parses include/use paths, comments, Unicode strings and escaped quotes", () => {
  expect(parseScad(String.raw`include <a/b.scad>
use <c d.scad>
// hello
a="café\n\""; /* end */`)).toMatchObject([
    { kind: "include", path: "a/b.scad" }, { kind: "use", path: "c d.scad" },
    { kind: "assignment", value: { kind: "literal", value: 'café\n"' } }
  ]);
});

test("parses if/else, statement loops and expression assertions", () => {
  const result = parseScad('if(true) for(i=[1:3]) cube(i); else sphere(2); a=assert(true,"ok") echo(3) let(x=4) x;');
  expect(result[0]).toMatchObject({ kind: "if", then: { name: "for", children: [{ name: "cube" }] },
    otherwise: { name: "sphere" } });
  expect(result[1]).toMatchObject({ value: { kind: "prefix", name: "assert", body: {
    kind: "prefix", name: "echo", body: { kind: "let" }
  } } });
});

test("reports the file, line and column of malformed source", () => {
  expect(() => parseScad("cube(1);\ntranslate([1,2,]) {", { filename: "part.scad" })).toThrow("part.scad:2:20");
  for (const source of ['a="unterminated', "/* unterminated", "include <missing", "cube(@);", "a=1e+;"])
    expect(() => parseScad(source)).toThrow();
});

test("bounds parsing work and honors the original cancellation reason", () => {
  expect(() => parseScad('a="é";', { maxSourceBytes: 6 })).toThrow("source byte limit");
  expect(() => parseScad("a=1+2+3;", { maxNodes: 3 })).toThrow("syntax node limit");
  expect(() => parseScad("cube(" + "(".repeat(100) + "1" + ")".repeat(100) + ");", { maxDepth: 16 })).toThrow("syntax depth limit");
  const signal = AbortSignal.abort(new Error("stop parsing"));
  expect(() => parseScad("cube(1);", { signal })).toThrow(signal.reason);
  for (const limit of [-1, NaN, Infinity, 0.5]) expect(() => parseScad("", { maxNodes: limit })).toThrow("maxNodes");
});

test("accepts standalone expression assertions and echoes used by SCAD libraries", () => {
  expect(parseScad('x=assert(true); y=echo("hello"); z=let(ok=assert(true)) 3;')).toMatchObject([
    { value: { kind: "prefix", name: "assert" } }, { value: { kind: "prefix", name: "echo" } },
    { value: { kind: "let", bindings: [{ value: { kind: "prefix" } }] } }
  ]);
});

test("distinguishes digit-leading identifiers from decimal and hexadecimal numbers", () => {
  expect(parseScad('2d=true; function 8bit_font()=1; a=[2d,1e2,1e-2,1e2part,0xff,2p54header];')[2]).toMatchObject({
    value: { elements: [ { kind: "identifier", name: "2d" }, { value: 100 }, { value: 0.01 },
      { kind: "identifier", name: "1e2part" }, { value: 255 }, { kind: "identifier", name: "2p54header" } ] }
  });
});

test("uses OpenSCAD bitwise precedence rather than JavaScript precedence", () => {
  expect(parseScad('a=1 | 2 > 3; b=1 << 3 + 1; c=~5;')).toMatchObject([
    { value: { operator: ">", left: { operator: "|" } } },
    { value: { operator: "<<", right: { operator: "+" } } },
    { value: { kind: "unary", operator: "~" } }
  ]);
});

test("normalizes Unicode identifiers and applies the Unicode identifier security profile", () => {
  expect(parseScad('höhe=4; a=ho\u0308he; 寸法=3; Ω=2; b=Ω; $wandstärke=5;')).toMatchObject([
    { name: "höhe" }, { value: { name: "höhe" } }, { name: "寸法" }, { name: "Ω" },
    { value: { name: "Ω" } }, { name: "$wandstärke" }
  ]);
  for (const source of ["µm=1;", "😀=1;", "\u0308x=1;"]) expect(() => parseScad(source)).toThrow();
});

test("accepts nonbreaking spaces and warns about undefined string escapes", () => {
  const warnings: string[] = [];
  const result = parseScad('a\u00a0=\ufeff1; b="\\x41\\u03a9\\U01f638\\u0000\\u0\\q";', {
    onDiagnostic: diagnostic => warnings.push(diagnostic.message)
  });
  expect(result).toMatchObject([{ value: { value: 1 } }, { value: { value: "AΩ😸 u0q" } }]);
  expect(warnings).toEqual(["Undefined escape sequence", "Undefined escape sequence"]);
});
