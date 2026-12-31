import { expect, test } from "vitest";
import { evaluateScad } from "./index.js";
import native from "./search.native.json" with { type: "json" };

// OpenSCAD 2026.11-RC1, recorded without running a native tool in the suite.
test.each(native)("matches native search results: $source", async ({ source, echo, warnings }) => {
  const result = await evaluateScad(source);
  expect(result.echoes.map(entry => entry.text)).toEqual([echo]);
  expect(result.diagnostics.map(entry => entry.message)).toEqual(warnings);
  expect(result.diagnostics.every(entry => entry.location.file === "<input>" && entry.location.line === 1)).toBe(true);
});

test("parses unit suffixes without mistaking missing characters for digits", async () => {
  const result = await evaluateScad(`
    function digit(c)=len(search(c,"0123456789"))>0;
    function number(s,i=0,n=0)=i==len(s)||!digit(s[i])?n:number(s,i+1,n*10+search(s[i],"0123456789")[0]);
    echo(number("25mm"),number("10in"),number("cm"));
  `);
  expect(result.echoes[0]!.text).toBe("ECHO: 25, 10, 0");
  expect(result.diagnostics).toEqual([]);
});

test("bounds unsuccessful table searches and comparison work", async () => {
  await expect(evaluateScad('v=[for(i=[0:999])i];echo(search(v,v,0));', { maxSteps: 20_000 })).rejects.toThrow("step limit");
  await expect(evaluateScad('v=[for(i=[0:199])i];a=concat(v,[0]);b=concat(v,[1]);echo(search([a],[for(i=[0:199])b],0));', { maxSteps: 20_000 })).rejects.toThrow("step limit");
  await expect(evaluateScad('echo(search("aaaaaaaaaa","aaaaaaaaaa",0));', { maxValues: 50 })).rejects.toThrow("value limit");
});

test("cancels a running search with the original reason", async () => {
  const controller = new AbortController(), reason = new Error("stop search");
  const execution = evaluateScad('v=[for(i=[0:999])i];echo(search(v,v,0));', { signal: controller.signal });
  controller.abort(reason);
  await expect(execution).rejects.toBe(reason);
});
