import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";

test("applies CLI definitions without source overwrite warnings in model scope", async () => {
  for (const source of ["base=3;size=2;cube(size);", "base=3;cube(size);"]) {
    const result = await evaluateScad(source, { definitions: "size=4;size=base*2;", defines: { size: 1 } });
    expect(result.diagnostics).toEqual([]);
    expect(result.scene[0]?.parameters.size).toBe(6);
  }
  const result = await evaluateScad("size=1;\nsize=2;cube(size);", { definitions: "size=5;" });
  expect(result.scene[0]?.parameters.size).toBe(5);
  expect(result.diagnostics).toMatchObject([{ message: '"size" was assigned on line 1 but was overwritten', location: { line: 2 } }]);
});

test("validates CLI definitions and includes them in parser limits", async () => {
  await expect(evaluateScad("cube();", { definitions: "cube(5);" })).rejects.toThrow("-D requires a variable assignment");
  await expect(evaluateScad("cube();", { definitions: "size=5;", maxSourceBytes: 10 })).rejects.toThrow("source byte limit");
  await expect(evaluateScad("cube();", { definitions: "a=1;b=2;c=3;", maxNodes: 5 })).rejects.toThrow("node limit");
});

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
  expect(result.scene).toMatchObject([{ operation: "union", children: [
    { operation: "translate", parameters: { v: [-3,0,0] }, children: [{ operation: "cube", parameters: { size: [1,2,3], center: true } }] },
    { operation: "translate", parameters: { v: [3,0,0] }, children: [{ operation: "cube", parameters: { size: [1,2,3], center: true } }] }
  ] }]);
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

test("named functions do not hide variables inherited from enclosing scopes", async () => {
  const result = await evaluateScad(`
    module thread(radius=5) {
      function radius(i)=radius;
      echo(radius(0),radius);
    }
    thread();
    value=7;
    module nested() { function value(x)=value+x; echo(value,value(3)); }
    nested();
  `);
  // Recorded with native OpenSCAD 2021 and 2026.
  expect(result.echoes.map(echo => echo.text)).toEqual(["ECHO: 5, 5", "ECHO: 7, 10"]);
  expect(result.diagnostics).toEqual([]);
});

test("declared and builtin function names are not first-class variable values", async () => {
  const result = await evaluateScad(`
    function f(x)=x+1;
    echo(f,is_undef(f),is_function(f));
    alias=f; echo(alias(2));
    echo(sin,is_undef(sin),is_function(sin));
    echo(f(2),sin(30));
  `);
  expect(result.echoes.map(echo => echo.text)).toEqual([
    "ECHO: undef, true, false", "ECHO: undef", "ECHO: undef, true, false", "ECHO: 3, 0.5"
  ]);
  expect(result.diagnostics.filter(diagnostic => diagnostic.message.includes("unknown variable"))).toHaveLength(5);
  expect(result.diagnostics.filter(diagnostic => diagnostic.message.includes("unknown function"))).toHaveLength(1);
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


test("matches native seeded random sequences for integer, fractional and extreme seeds", async () => {
  const cases: [number, number[]][] = [
    [0, [0.592845,0.844266,0.857946]], [1, [0.997185,0.932557,0.128124]],
    [123, [0.712955,0.428471,0.690885]], [1.1, [0.382074,0.901394,0.612646]],
    [1.9, [0.416665,0.191312,0.562465]], [-1, [0.111607,0.562693,0.526321]],
    [-1.1, [0.308476,0.658566,0.0616696]], [4294967296, [0.185082,0.931541,0.947731]],
    [4.1e100, [0.218885,0.781842,0.318787]], [-4.1e100, [0.471017,0.340055,0.714183]],
    [4.1e-100, [0.718367,0.208648,0.883957]], [-4.1e-100, [0.183522,0.969077,0.435369]],
    [5e-324, [0.632398,0.608402,0.98283]]
  ];
  for (const [seed, expected] of cases) {
    const result = await evaluateScad(`echo(rands(0,1,3,${seed}));`);
    const actual = JSON.parse(result.echoes[0]!.text.slice(6)) as number[];
    expect(actual, `seed ${seed}`).toHaveLength(3);
    for (let i = 0; i < 3; i++) expect(actual[i], `seed ${seed}, value ${i}`).toBeCloseTo(expected[i]!, 5);
    expect(result.diagnostics).toEqual([]);
  }
});

test("normalizes random bounds and counts and admits output before allocating it", async () => {
  const result = await evaluateScad('echo(rands(2,1,-2.9,0),rands(3,3,3),rands(0,1,0,0));');
  const values = JSON.parse('[' + result.echoes[0]!.text.slice(6) + ']') as number[][];
  expect(values[0]).toEqual([1.59284,1.84427]);
  expect(values[0]).toHaveLength(2);
  expect(values.slice(1)).toEqual([[3,3,3],[]]);
  await expect(evaluateScad('echo(rands(0,1,10000,0));', {maxValues:100})).rejects.toThrow('value limit exceeded');
  const invalid = await evaluateScad('echo(rands(0,1,"bad",0),rands(0,1,1,"bad"),rands(0,1,1,undef));');
  expect(invalid.echoes[0]!.text).toBe("ECHO: undef, undef, undef");
});

test("continues random sequences across state refreshes and handles nonfinite seeds", async () => {
  const result = await evaluateScad('v=rands(min_value=0,max_value=1,value_count=1000,seed_value=123);echo([for(i=[0,311,312,623,624,999])v[i]]);echo(rands(0,1,1,1/0),rands(0,1,1,-1/0),rands(0,1,1,0/0));');
  expect(result.echoes.map(echo => echo.text)).toEqual([
    'ECHO: [0.712955, 0.246395, 0.0775184, 0.122141, 0.883515, 0.84365]',
    'ECHO: [0.0776717], [0.458262], [0.592845]'
  ]);
});

test("constructs and edits ordered objects with string indexing and structural equality", async () => {
  const result=await evaluateScad('o=object(z=3,a=1,b=undef);echo(o,len(o),[for(k=o)k],has_key(o,"b"),o["a"]);echo(object(o,[["z"],["a",4]],b=2));echo(object(a=[1,2],b=object(x=3))==object(b=object(x=3),a=[1,2]));');
  expect(result.echoes.map(echo=>echo.text)).toEqual([
    'ECHO: { z : 3, a : 1, b : undef }, 3, ["z", "a", "b"], true, 1',
    'ECHO: { a : 4, b : 2 }', 'ECHO: true'
  ]);
});

test("binds opt-in object methods without leaking this to other function calls", async () => {
  const result=await evaluateScad('o=object(a=7,m=function(x,this) x+this.a);f=o.m;p=object(o,a=10);echo(f(2),p.m(2),f(this=object(a=30),x=2));factorial=object(f=function(n,this)n>1?n*this.f(n-1):1).f;echo(factorial(5));c=function(this)this;holder=object(f=function(f2,this)f2());echo(holder.f(c));');
  expect(result.echoes.map(echo=>echo.text)).toEqual(['ECHO: 9, 12, 9','ECHO: 120','ECHO: undef']);
  expect(result.diagnostics).toEqual([]);
});

test("quotes object keys using the native ASCII display rules", async () => {
  const result = await evaluateScad('echo(object(),object([["x y",1],["",2],["1x",3],["é",4],["a-b",5],["$x",6],["abc123",7]]));');
  expect(result.echoes.map(echo => echo.text)).toEqual(['ECHO: { }, { "x y" : 1,  : 2, "1x" : 3, "é" : 4, "a-b" : 5, $x : 6, abc123 : 7 }']);
});
