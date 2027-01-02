import { expect, test } from "vitest";
import { decodeScadSource } from "./sources.js";
import { evaluateScad } from "./evaluate.js";

test("decodes legacy nonbreaking whitespace without changing UTF-8 continuation bytes", async () => {
  const source = decodeScadSource(Uint8Array.from([97, 160, 61, 160, 49, 59]));
  expect((await evaluateScad(source + 'echo(a,"à");')).echoes[0]?.text).toBe('ECHO: 1, "à"');
  expect(decodeScadSource(new TextEncoder().encode('"à😀"'))).toBe('"à😀"');
});

test("only searches explicitly supplied paths and preserves non-ENOENT failures", async () => {
  const calls: string[] = [];
  const result = await evaluateScad('include <part.scad> echo(x);', {
    filename:"/model/main.scad", libraryPaths:["/libraries"],
    readFile: async path => {
      calls.push(path);
      if (path === "/libraries/part.scad") return new TextEncoder().encode("x=9;");
      throw Object.assign(new Error("missing"),{code:"ENOENT"});
    }
  });
  expect(calls).toEqual(["/model/part.scad","/libraries/part.scad"]);
  expect(result.echoes[0]?.text).toBe("ECHO: 9");
  const denied = Object.assign(new Error("no read capability"),{code:"EACCES"});
  await expect(evaluateScad('include <part.scad>', {readFile:async()=>{throw denied;}})).rejects.toBe(denied);
});

test("bounds aggregate source bytes, source count and recursive includes", async () => {
  await expect(evaluateScad('include <a.scad>',{maxSourceBytes:20,readFile:async()=>new Uint8Array(10)})).rejects.toThrow("source byte limit");
  await expect(evaluateScad('include <a.scad>',{maxFiles:1,readFile:async()=>new Uint8Array()})).rejects.toThrow("source file limit");
  const recursive = await evaluateScad('include <a.scad>',{filename:"main.scad",readFile:async()=>new TextEncoder().encode('include <main.scad>')});
  expect(recursive.diagnostics[0]?.message).toContain("recursive include");
});

test("cancels a pending source read without waiting for the file provider", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel file loading");
  const result = evaluateScad('include <waiting.scad>', {signal:controller.signal,readFile:()=>new Promise(()=>{})});
  controller.abort(reason);
  await expect(result).rejects.toBe(reason);
});

test("loads mutually used libraries with functions declared after their use statements", async () => {
  const files: Record<string,string> = {
    "/a.scad": "use <b.scad> function a(n)=n==0?10:b(n-1); module ma(){mb();}",
    "/b.scad": "use <a.scad> function b(n)=n==0?20:a(n-1); module mb(){cube(a(2));}"
  };
  const result = await evaluateScad('use <a.scad> echo(a(2)); ma();', {filename:"/main.scad",readFile:async path=>new TextEncoder().encode(files[path])});
  expect(result.echoes[0]?.text).toBe("ECHO: 10");
  expect(result.scene[0]?.parameters.size).toBe(10);
  expect(result.diagnostics).toEqual([]);
});

// Native OpenSCAD expands include files in their caller's syntax scope.
test.each([
  '{include <using.scad>}',
  'module m(){include <using.scad>}m();',
  'include <using.scad>{include <using.scad>}',
  '{include <outer.scad>}',
  'module m(){include <outer.scad>}m();'
])("rejects a use directive introduced by a nested include: %s", async source => {
  const files: Record<string,string> = {
    "/using.scad": "use <lib.scad> part();",
    "/outer.scad": "include <using.scad>",
    "/lib.scad": "module part(){cube(2);}"
  };
  await expect(evaluateScad(source, {filename:"/main.scad",readFile:async path=>new TextEncoder().encode(files[path])}))
    .rejects.toThrow("/using.scad:1:1: use is only allowed at file scope");
});

test("allows file-scope use through include chains and reuses loaded libraries", async () => {
  const files: Record<string,string> = {
    "/outer.scad": "include <using.scad>",
    "/using.scad": "use <lib.scad> part();",
    "/lib.scad": "module part(){cube(2);}"
  };
  const reads: string[] = [];
  const result = await evaluateScad("include <outer.scad> include <using.scad>", {
    filename:"/main.scad",readFile:async path=>{reads.push(path);return new TextEncoder().encode(files[path]);}
  });
  expect(result.scene.map(node=>node.parameters.size)).toEqual([2,2]);
  expect(reads).toEqual(["/outer.scad","/using.scad","/lib.scad"]);
  expect(result.diagnostics).toEqual([]);
});

test("does not reload missing includes when a cached file is also inserted in a module", async () => {
  const reads: string[] = [];
  const result = await evaluateScad("include <shared.scad> module m(){include <shared.scad>}m();", {
    filename:"/main.scad",readFile:async path=>{
      reads.push(path);
      if (path === "/shared.scad") return new TextEncoder().encode("include <missing.scad> cube(2);");
      throw Object.assign(new Error("missing"),{code:"ENOENT"});
    }
  });
  expect(reads).toEqual(["/shared.scad","/missing.scad"]);
  expect(result.diagnostics.map(value=>value.message)).toEqual(["Can't open include file 'missing.scad'"]);
  expect(result.scene.map(node=>node.parameters.size)).toEqual([2,2]);
});
