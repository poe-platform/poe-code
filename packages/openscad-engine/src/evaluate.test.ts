import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";

test("uses native assignment ordering and lexical function scope", async () => {
  const result = await evaluateScad(`
    a=1; b=a; a=2;
    function f(x=a)=x+a;
    module local() { a=7; echo(f()); }
    echo(a,b); local(); echo(f(x=3));
  `);
  expect(result.echoes.map(echo => echo.text)).toEqual(["ECHO: 2, 2", "ECHO: 4", "ECHO: 5"]);
  expect(result.diagnostics).toHaveLength(1);
});

test("does not create a variable scope for a bare block and evaluates initializers in order", async () => {
  const result = await evaluateScad('a=1; {a=4;} b=c; c=2; echo(a,b,c); if(true) {a=a+1;echo(a);} echo(a);');
  expect(result.echoes.map(echo => echo.text)).toEqual(["ECHO: 4, undef, 2", "ECHO: 5", "ECHO: 4"]);
});

test("uses call context for special variables and definition context for parameter defaults", async () => {
  const result = await evaluateScad(`
    $a=1; a=10;
    function f(a=1,b=a+1)=[a,b,$a];
    module local() {$a=3; echo(f(a=4));}
    local(); echo(f());
  `);
  expect(result.echoes.map(echo => echo.text)).toEqual(["ECHO: [4, 11, 3]", "ECHO: [1, 11, 1]"]);
});

test("evaluates functions, closures, short-circuiting and recursive calls", async () => {
  const result = await evaluateScad(`
    function sum(n)=n<=0 ? 0 : n+sum(n-1);
    function outer(x)=function(y) x+y;
    f=outer(2);
    echo(sum(10),f(3),false && assert(false),true || assert(false));
  `);
  expect(result.echoes.map(echo => echo.text)).toEqual(["ECHO: 55, 5, false, true"]);
});

test("evaluates comprehensions, each, ranges and sequential C-loop updates", async () => {
  const result = await evaluateScad(`
    echo([for(i=[0:2],j=[1,2]) if(i>0) each [i,j]]);
    echo([for(a=0,b=1;a<3;a=a+1,b=b+a) [a,b]]);
    echo([for(x="ab") x], [for(x=undef) x], [each 2]);
  `);
  expect(result.echoes.map(echo => echo.text)).toEqual([
    "ECHO: [1, 1, 1, 2, 2, 1, 2, 2]", "ECHO: [[0, 1], [1, 2], [2, 4]]",
    'ECHO: ["a", "b"], [], [2]'
  ]);
});

test("implements vector/matrix arithmetic and OpenSCAD truth and ordering", async () => {
  const result = await evaluateScad(`
    echo([1,2]+[3], [1,2]*[3,4], [[1,2],[3,4]]*[2,3], 2/[1,2]);
    echo([1]<[1,2], [] ? 1:2, 0/0 ? 1:2, -2^2, 2^3^2);
  `);
  expect(result.echoes.map(echo => echo.text)).toEqual(["ECHO: [4], 11, [8, 18], [2, 1]", "ECHO: true, 2, 1, -4, 512"]);
});

test("evaluates standard numeric, string and list functions", async () => {
  const result = await evaluateScad(`
    echo(sin(30), cos(60), atan2(1,1), sqrt(9), pow(2,3), log(100));
    echo(len("😸a"), ord("😸"), chr(128568), str("n=",3), concat([1,2],3,[4]));
    echo(norm([3,4]), cross([1,0,0],[0,1,0]), min([3,1,2]), max(3,1,2));
  `);
  expect(result.echoes.map(echo => echo.text)).toEqual([
    "ECHO: 0.5, 0.5, 45, 3, 8, 2", 'ECHO: 2, 128568, "😸", "n=3", [1, 2, 3, 4]',
    "ECHO: 5, [0, 0, 1], 1, 3"
  ]);
});

test("expands modules and children into a reusable evaluated geometry scene", async () => {
  const result = await evaluateScad(`
    module pair(distance=2) { for(x=[-distance,distance]) translate([x,0,0]) children(); }
    pair(3) cube([1,2,3],center=true);
  `);
  expect(result.scene).toMatchObject([
    { operation: "translate", parameters: { v: [-3,0,0] }, children: [{ operation: "cube", parameters: { size: [1,2,3], center: true } }] },
    { operation: "translate", parameters: { v: [3,0,0] }, children: [{ operation: "cube", parameters: { size: [1,2,3], center: true } }] }
  ]);
});

test("rejects assertions and bounded work without hiding cancellation", async () => {
  await expect(evaluateScad('assert(false,"bad model") cube(1);')).rejects.toThrow("bad model");
  await expect(evaluateScad('echo([for(i=[0:10000]) i]);',{maxSteps:100})).rejects.toThrow("evaluation step limit");
  await expect(evaluateScad('function f()=1+f(); echo(f());',{maxCallDepth:10})).rejects.toThrow("call depth limit");
  await expect(evaluateScad('echo([for(i=[0:100]) i]);',{maxValues:10})).rejects.toThrow("value limit");
  const controller = new AbortController();
  const reason = new Error("cancel SCAD");
  const pending = evaluateScad('echo([for(i=[0:100000]) i]);',{signal:controller.signal});
  controller.abort(reason);
  await expect(pending).rejects.toBe(reason);
});

test("iterates ranges lazily so early failures do not allocate the whole range", async () => {
  await expect(evaluateScad('for(i=[0:1000000000000]) assert(i<2,"early stop");', {maxValues:10})).rejects.toThrow("early stop");
});

test("resolves include/use files without importing library variables or running library top-level geometry", async () => {
  const library = new TextEncoder().encode('x=7; function f()=x; module m(){cube(x);} echo("library");');
  const readFile = async (path: string) => {
    expect(path).toBe("/models/lib.scad");
    return library;
  };
  const used = await evaluateScad('x=3; use <lib.scad> echo(f(),x); m();', { filename:"/models/main.scad", readFile });
  expect(used.echoes.map(echo => echo.text)).toEqual(["ECHO: 7, 3"]);
  expect(used.scene).toMatchObject([{operation:"cube",parameters:{size:7}}]);
  const included = await evaluateScad('include <lib.scad> echo(f(),x);', { filename:"/models/main.scad", readFile });
  expect(included.echoes.map(echo => echo.text)).toEqual(['ECHO: "library"', "ECHO: 7, 7"]);
});

test("keeps functions and variables in their respective namespaces", async () => {
  const result = await evaluateScad('function f(x)=x; f=4; echo(f(2),f);');
  expect(result.echoes.map(echo => echo.text)).toEqual(["ECHO: 2, 4"]);
});

test("local function values shadow outer functions and tail calls do not consume call depth", async () => {
  const result = await evaluateScad(`
    function capture()=let(capture=function() 5) capture();
    function even(n)=n==0 ? true : odd(n-1);
    function odd(n)=n==0 ? false : even(n-1);
    echo(capture(),even(200));
  `,{maxCallDepth:4});
  expect(result.echoes[0]?.text).toBe("ECHO: 5, true");
});

test("keeps the first duplicate let binding", async () => {
  const result = await evaluateScad('echo(let(a=2,b=3,a=4,b=5) a*b);');
  expect(result.echoes[0]?.text).toBe("ECHO: 6");
  expect(result.diagnostics).toHaveLength(2);
});

test("preserves native special-angle math, invalid operands and fragment settings", async () => {
  const result = await evaluateScad(`
    echo(sin(30)==0.5,cos(90)==0,tan(45)==1,round(-1.5),log(2,1024));
    echo(cross([1/0,2,3],[4,5,6]), min("a","b"), true<3);
    $fa=45; $fs=5; echo(fragments(r=20),fragments(d=40,$fn=7));
  `);
  expect(result.echoes.map(echo=>echo.text)).toEqual(["ECHO: true, true, true, -2, 10", "ECHO: undef, undef, undef", "ECHO: 8, 7"]);
});

test("search matches whole vector values as well as table columns", async () => {
  const result = await evaluateScad('echo(search([[0,0,1]],[[0,0,1],[1,0,0],[0,1,0]],1,undef),search([[0,0,1]],[[0,0,1],[1,0,0],[0,1,0]]),search([1],[[1,2],[2,1]]));');
  expect(result.echoes[0]?.text).toBe("ECHO: [0], [0], [0]");
});

test("is_undef suppresses an unknown bare variable but retains expression diagnostics", async () => {
  const result = await evaluateScad('echo(is_undef(noexist),is_undef(noexist+1));');
  expect(result.echoes[0]?.text).toBe("ECHO: true, true");
  expect(result.diagnostics.map(d=>d.message)).toEqual(['Ignoring unknown variable "noexist"','undefined operation (undefined + number)']);
});
