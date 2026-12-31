import { expect, test } from "vitest";
import { evaluateScad, exportAst, parseScad, type Statement } from "./index.js";

const sources = [
  "; {a=1;a=2; module p(x=3){cube(x);} p(a);}",
  "function f(x=1)=x>0?x^2:-x;module p(h=5){local=h+2;translate([0,0,local])cube([2,3,h]);}for(i=[1:2])color(\"red\")p(i);",
  "if(a)if(b)cube();else sphere();else cylinder();if(a){if(b)cube();}else sphere();",
  "!translate([1,2,3])%cube();#sphere();*cube();%{cube();sphere();}",
  "include <dir/library.scad> use <fonts/custom.ttf> import(\"mesh.stl\");",
  "a=0.12345678901234567;b=1e-100;c=1e100;d=-0;echo(a,b,c,d);",
  String.raw`echo("a\n\t\r\"\\\u0001é😀",true,false,undef);`,
  "f=function(x=2)x+1; echo((function(x)x+1)(4),(let(x=3)[x,x+1])[1],(true?[1]:[2])[0]);",
  "a=[for(i=[1:3])if(i>1)each[i,i]else i];b=[for(i=0;i<3;i=i+1)let(x=i*2)x];echo(a,b);",
  "echo(assert(true)let(x=2)echo(x)x+1,echo(3),[if(false)1],object(a=3).a);",
  "echo((1+2)*3,1-(2-3),(2^3)^2,-(2+3),!(1&&0),~1,4>>1,2<<1,1|2,1&2,5%2);",
  "é=3;1st=4;$fn=12;echo(é,1st,$fn);"
];

function withoutLocations(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value, (key, item: unknown) => key === "location" ? undefined : item));
}

test.each(sources)("preserves parsed syntax when exporting %s", async source => {
  const ast = parseScad(source);
  expect(withoutLocations(parseScad(await exportAst(ast)))).toEqual(withoutLocations(ast));
});

test.each(sources.filter(source => !source.includes("include")))("preserves evaluation when exporting %s", async source => {
  const original = await evaluateScad(source);
  const exported = await evaluateScad(await exportAst(parseScad(source)));
  expect(withoutLocations(exported.scene)).toEqual(withoutLocations(original.scene));
  expect(withoutLocations(exported.echoes)).toEqual(withoutLocations(original.echoes));
});

test("exports syntax without evaluating assertions, recursion, or assets", async () => {
  const source = "function forever()=forever();assert(false)import(\"missing.stl\");echo(forever());";
  expect(await exportAst(parseScad(source))).toContain("forever()");
});

test("accounts for UTF-8 bytes and operations", async () => {
  const ast = parseScad('echo("😀é");'), output = await exportAst(ast), bytes = new TextEncoder().encode(output).length;
  expect(await exportAst(ast, { maxOutputBytes: bytes })).toBe(output);
  await expect(exportAst(ast, { maxOutputBytes: bytes - 1 })).rejects.toThrow("output byte limit");
  await expect(exportAst(ast, { maxOperations: 1 })).rejects.toThrow("operation limit");
  expect(await exportAst([], { maxOutputBytes: 0 })).toBe("");
});

test.each([NaN, Infinity, -1, 0.5])("rejects invalid limits %s", async limit => {
  await expect(exportAst([], { maxOutputBytes: limit })).rejects.toThrow("maxOutputBytes");
  await expect(exportAst([], { maxOperations: limit })).rejects.toThrow("maxOperations");
});

test("cancels large exports and preserves the abort reason", async () => {
  const controller = new AbortController(), reason = new Error("stop AST export");
  const ast = parseScad("cube();");
  const pending = exportAst(Array.from({ length: 20000 }, () => ast[0]!), { signal: controller.signal });
  const timer = setTimeout(() => controller.abort(reason), 0);
  try { await expect(pending).rejects.toBe(reason); } finally { clearTimeout(timer); }
  await expect(exportAst([], { signal: controller.signal })).rejects.toBe(reason);
});

test("bounds cyclic syntax graphs", async () => {
  const ast = parseScad("union()cube();");
  if (ast[0]?.kind !== "call") throw new Error("Expected call");
  ast[0].children = ast;
  await expect(exportAst(ast)).rejects.toThrow("nesting limit");
});

test("rejects malformed AST tokens instead of injecting source", async () => {
  const location = parseScad("cube();")[0]!.location;
  const invalid: Statement[] = [
    { kind: "call", name: "cube();sphere", arguments: [], children: [], modifiers: [], location },
    { kind: "include", path: "x> cube(); include <y", location },
    { kind: "call", name: "cube", arguments: [], children: [], modifiers: [";"], location },
    { kind: "assignment", name: "a", value: { kind: "binary", operator: ");echo(", left: { kind: "literal", value: 1, location }, right: { kind: "literal", value: 2, location }, location }, location }
  ];
  for (const statement of invalid) await expect(exportAst([statement])).rejects.toThrow("Invalid AST");
});

test.each(["\0", "\ud800", "\udfff"])("rejects unrepresentable string character %j", async value => {
  const location = parseScad("cube();")[0]!.location;
  await expect(exportAst([{ kind: "assignment", name: "a", value: { kind: "literal", value, location }, location }])).rejects.toThrow("cannot represent string character");
});
