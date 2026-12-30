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
  await expect(evaluateScad('include <a.scad>',{filename:"main.scad",readFile:async()=>new TextEncoder().encode('include <main.scad>')})).rejects.toThrow("cyclic source include");
});

test("cancels a pending source read without waiting for the file provider", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel file loading");
  const result = evaluateScad('include <waiting.scad>', {signal:controller.signal,readFile:()=>new Promise(()=>{})});
  controller.abort(reason);
  await expect(result).rejects.toBe(reason);
});
