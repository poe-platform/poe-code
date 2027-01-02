import { expect, test } from "vitest";
import { evaluateScad, parseScad } from "./index.js";

test.each([
  ['module m(include=true,use=false){echo(include,use);}m();', 'ECHO: true, false'],
  ['include=2;use=3;echo(include,use);', 'ECHO: 2, 3'],
  ['function include(x)=x+1;echo(include(2));', 'ECHO: 3'],
  ['module use(include=3){echo(include);}use(include=5);', 'ECHO: 5'],
  ['include=2;echo((include)<3);', 'ECHO: true']
] as const)("allows library directive names as identifiers: %s", async (source, echo) => {
  const result = await evaluateScad(source);
  expect(result.echoes.map(value => value.text)).toEqual([echo]);
  expect(result.diagnostics).toEqual([]);
});

test("keeps angle-bracket paths distinct from identifiers in included libraries", async () => {
  const result = await evaluateScad('include=2;include <part.scad>use <functions.scad>echo(include,use,f(use));', {
    readFile: async path => new TextEncoder().encode(path.endsWith("part.scad") ? "use=3;" : "function f(include)=include+1;")
  });
  expect(result.echoes.map(value => value.text)).toEqual(['ECHO: 2, 3, 4']);
  expect(result.diagnostics).toEqual([]);
});

test("still rejects malformed library directives", () => {
  for (const source of ['include "part.scad";', 'use <unfinished', 'include=2;echo(include<3);']) {
    expect(() => parseScad(source)).toThrow();
  }
});

// Recorded with OpenSCAD 2026.11-RC1: use directives are only valid at file scope.
test.each([
  '{ use <part.scad> cube(); }',
  'module m(){ use <part.scad> cube(); } m();',
  'if(true) { use <part.scad> cube(); }',
  'for(i=[0:1]) { use <part.scad> cube(); }',
  'translate([1,0,0]) use <part.scad> cube();'
])("rejects nested use directives: %s", source => {
  expect(() => parseScad(source)).toThrow("use is only allowed at file scope");
});

test.each(['{ include <part.scad> }', 'module m(){ include <part.scad> } m();'])("keeps nested include directives valid: %s", async source => {
  const result = await evaluateScad(source, { readFile: async () => new TextEncoder().encode("cube(2);") });
  expect(result.scene).toHaveLength(1);
  expect(result.diagnostics).toEqual([]);
});
