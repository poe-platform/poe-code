import { expect, test, vi } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

// Recorded with OpenSCAD 2026.11-RC1's JSON import expression.
test.each([
  ['{"a":7,"b":[true,null,"x"]}', '{ a : 7, b : [true, undef, "x"] }'],
  ['[1,"x",null]', '[1, "x", undef]'],
  ['42', '42'], ['false', 'false'], ['null', 'undef'],
  ['{"z":1,"a":2,"10":3,"2":4}', '{ "10" : 3, "2" : 4, a : 2, z : 1 }'],
  ['{"π":"😀"}', '{ "π" : "😀" }'], ['\ufeff[1,2]', '[1, 2]']
])("imports JSON values %s", async (json, expected) => {
  const result = await evaluateScad('echo(import("data.json"));', { readFile: async () => new TextEncoder().encode(json) });
  expect(result.echoes.map(echo => echo.text)).toEqual([`ECHO: ${expected}`]);
  expect(result.diagnostics).toEqual([]);
});

test.each(['import("sizes.JSON")', 'import(file="sizes.bin",type="json")', 'import("sizes.json",type=3)', 'import("sizes.json",type="")'])("uses imported dimensions in geometry: %s", async expression => {
  const result = await evaluateScad(`cube(${expression}.size);`, { readFile: async () => new TextEncoder().encode('{"size":[2,3,4]}') });
  const mesh = await buildGeometry(result.scene);
  if (mesh?.dimension !== 3) throw new Error("Expected imported dimensions to produce a solid");
  expect(meshVolume(mesh)).toBe(24);
  expect(result.diagnostics).toEqual([]);
});

test.each([
  ['-0', 'inf'], ['-0.0', '-inf'], ['-0e0', '-inf'],
  ['1e-999', 'inf'], ['-1e-999', '-inf'], ['1e-0', '1']
])("preserves native JSON numeric signs: %s", async (json, expected) => {
  const result = await evaluateScad('echo(1/import("data.json"));', { readFile: async () => new TextEncoder().encode(json) });
  expect(result.echoes[0]?.text).toBe(`ECHO: ${expected}`);
  expect(result.diagnostics).toEqual([]);
});

test("normalizes nested integer zeros without changing JSON strings", async () => {
  const json = String.raw`{"zeros":[-0, -0.0, -0e0],"-0":"escaped \": -0, \\","value": -0 }`;
  const result = await evaluateScad('v=import("data.json");echo([for(x=v.zeros) 1/x],1/v.value,v["-0"]);', {
    readFile: async () => new TextEncoder().encode(json)
  });
  expect(result.echoes[0]?.text).toBe('ECHO: [inf, -inf, -inf], inf, "escaped ": -0, \\"');
  expect(result.diagnostics).toEqual([]);
});

test.each(['import()', 'import(3)', 'import("data.csv")', 'import("data.json",type="JSON")'])("diagnoses unsupported import types without reading: %s", async expression => {
  const readFile = vi.fn(async () => new Uint8Array());
  const result = await evaluateScad(`echo(${expression});`, { readFile });
  expect(result.echoes[0]?.text).toBe("ECHO: undef");
  expect(result.diagnostics).toHaveLength(1);
  expect(result.diagnostics[0]?.message).toMatch(/file extension|file type/);
  expect(readFile).not.toHaveBeenCalled();
});

test.each(['{broken', '', '-01', '--0', '[-0 -0]', '1e-0-0', '1e400', '{"large":1e400}', '"\\ud800"', '{"\\ud800":1}'])("rejects malformed JSON values: %s", async json => {
  const result = await evaluateScad('echo(import("data.json"));', { readFile: async () => new TextEncoder().encode(json) });
  expect(result.echoes[0]?.text).toBe("ECHO: undef");
  expect(result.diagnostics[0]?.message).toContain("Failed to parse file 'data.json'");
});

test("resolves imported data beside the library and reuses its file read", async () => {
  const reads: string[] = [];
  const result = await evaluateScad('use <lib/model.scad> echo(dimensions(),dimensions());', {
    filename: "/project/main.scad",
    readFile: async path => {
      reads.push(path);
      if (path === "/project/lib/model.scad") return new TextEncoder().encode('function dimensions()=import("data.json").size;');
      if (path === "/project/lib/data.json") return new TextEncoder().encode('{"size":[2,3,4]}');
      throw Object.assign(new Error("missing"), { code: "ENOENT" });
    }
  });
  expect(result.echoes[0]?.text).toBe("ECHO: [2, 3, 4], [2, 3, 4]");
  expect(reads).toEqual(["/project/lib/model.scad", "/project/lib/data.json"]);
});

test("reports missing data but propagates filesystem capability failures", async () => {
  const missing = await evaluateScad('echo(import("absent.json"));');
  expect(missing.diagnostics[0]?.message).toBe("Could not read file 'absent.json'");
  const denied = new Error("read capability denied");
  await expect(evaluateScad('echo(import("absent.json"));', { readFile: async () => { throw denied; } })).rejects.toBe(denied);
});

test("accounts for imported bytes, values, keys, steps and file count", async () => {
  const readFile = async () => new TextEncoder().encode('{"long-key":"' + 'x'.repeat(100) + '","rows":[1,2,3]}');
  for (const options of [{ maxSourceBytes: 60 }, { maxValues: 80 }, { maxSteps: 50 }, { maxFiles: 1 }]) {
    await expect(evaluateScad('echo(import("data.json"));', { ...options, readFile })).rejects.toThrow(/limit exceeded/);
  }
});

test("imports deeply nested JSON without using the call stack", async () => {
  const result = await evaluateScad('echo(len(import("data.json")));', {
    readFile: async () => new TextEncoder().encode('['.repeat(10_000) + '1' + ']'.repeat(10_000))
  });
  expect(result.echoes[0]?.text).toBe("ECHO: 1");
});

test("preserves cancellation while reading imported data", async () => {
  const controller = new AbortController(), reason = new Error("stop JSON import");
  await expect(evaluateScad('echo(import("data.json"));', {
    signal: controller.signal,
    readFile: async () => { controller.abort(reason); return new Uint8Array(); }
  })).rejects.toBe(reason);
});
test("does not read JSON in an unused conditional branch", async () => {
  const readFile = vi.fn(async () => new Uint8Array());
  const result = await evaluateScad('echo(false ? import("unused.json") : 7);', { readFile });
  expect(result.echoes[0]?.text).toBe("ECHO: 7");
  expect(readFile).not.toHaveBeenCalled();
});

test("rejects invalid UTF-8 and accounts for object key storage", async () => {
  const invalid = await evaluateScad('echo(import("invalid.json"));', { readFile: async () => new Uint8Array([34, 255, 34]) });
  expect(invalid.diagnostics[0]?.message).toContain("Failed to parse file");
  const json = JSON.stringify({ ['x'.repeat(200)]: 1 });
  await expect(evaluateScad('echo(import("large-key.json"));', { maxValues: 100, readFile: async () => new TextEncoder().encode(json) })).rejects.toThrow("value limit exceeded");
});

test("keeps JSON prototype names as ordinary model properties", async () => {
  const result = await evaluateScad('v=import("data.json");echo(v.__proto__,v.constructor,v.prototype);', {
    readFile: async () => new TextEncoder().encode('{"__proto__":1,"constructor":2,"prototype":3}')
  });
  expect(result.echoes[0]?.text).toBe("ECHO: 1, 2, 3");
});
