import { expect, test, vi } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";
import recorded from "./dxf-measure.native.json" with { type: "json" };

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const drawing = (groups: (string | number)[][]): Uint8Array => encode([[0, "SECTION"], [2, "ENTITIES"], ...groups, [0, "ENDSEC"], [0, "EOF"]].flat().join("\n") + "\n");

// Compact results recorded from native OpenSCAD 2026.11-RC1.
test.each(recorded)("reads DXF $name", async row => {
  const readFile = vi.fn(async (path: string) => {
    expect(path).toBe("/models/drawing.dxf");
    return drawing(row.groups);
  });
  const result = await evaluateScad(`echo(${row.call});`, { filename: "/models/model.scad", readFile });
  expect(result.echoes.map(echo => echo.text)).toEqual([row.echo]);
  expect(readFile).toHaveBeenCalledTimes(1);
  expect(result.diagnostics.some(d => d.message.includes("unknown function"))).toBe(false);
});

test("reads a computed filename once and resolves library measurements beside their source", async () => {
  const readFile = vi.fn(async (path: string) => path.endsWith(".scad")
    ? encode('function width(file) = dxf_dim(file=file,name="width");')
    : drawing(recorded[3]!.groups));
  const result = await evaluateScad('use <lib/measure.scad> echo(width(str("draw", "ing.dxf")), width("drawing.dxf"));', { filename: "/models/main.scad", readFile });
  expect(result.echoes[0]!.text).toBe("ECHO: 5, 5");
  expect(readFile.mock.calls.map(([path]) => path)).toEqual(["/models/lib/measure.scad", "/models/lib/drawing.dxf"]);
});

test("does not read measurements in an unused conditional branch", async () => {
  const readFile = vi.fn(async () => drawing(recorded[3]!.groups));
  const result = await evaluateScad('echo(false ? dxf_dim(file="drawing.dxf",name="width") : 7);', { readFile });
  expect(result.echoes[0]!.text).toBe("ECHO: 7");
  expect(readFile).not.toHaveBeenCalled();
});

test("awaits drawing measurements inside module loops, comprehensions and function values", async () => {
  const readFile = vi.fn(async () => drawing(recorded[3]!.groups));
  const result = await evaluateScad(`
    f=function(file) dxf_dim(file=file,name="width");
    echo([for(x=[f("drawing.dxf")]) x*2]);
    for(x=[dxf_dim(file="second.dxf",name="width")]) cube(x);
  `, { readFile });
  expect(result.echoes[0]!.text).toBe("ECHO: [10]");
  const geometry = await buildGeometry(result.scene);
  if (geometry?.dimension !== 3) throw new Error("Expected the measured cube");
  expect(meshVolume(geometry)).toBeCloseTo(125, 10);
  expect(readFile).toHaveBeenCalledTimes(2);
});

test("preserves drawing read errors other than missing files", async () => {
  const reason = Object.assign(new Error("drawing permission denied"), { code: "EACCES" });
  await expect(evaluateScad('echo(dxf_cross(file="drawing.dxf"));', { readFile: async () => { throw reason; } })).rejects.toBe(reason);
  const result = await evaluateScad('echo(dxf_cross(file="drawing.dxf"));', { readFile: async () => { throw Object.assign(new Error("missing"), { code: "ENOENT" }); } });
  expect(result.echoes[0]!.text).toBe("ECHO: undef");
  expect(result.diagnostics[0]!.message).toContain("Can't open DXF");
});

test("bounds DXF bytes, file count, parsed values and evaluation work", async () => {
  const source = 'echo(dxf_dim(file="drawing.dxf",name="width"));';
  const bytes = drawing(recorded[3]!.groups), readFile = async (): Promise<Uint8Array> => bytes;
  await expect(evaluateScad(source, { readFile, maxSourceBytes: encode(source).length + bytes.length - 1 })).rejects.toThrow("source byte limit");
  await expect(evaluateScad(source, { readFile, maxFiles: 1 })).rejects.toThrow("source file limit");
  await expect(evaluateScad(source, { readFile, maxValues: 10 })).rejects.toThrow("value limit");
  await expect(evaluateScad(source, { readFile, maxSteps: 100 })).rejects.toThrow("step limit");
  const included = 'include <a.scad> ' + source;
  await expect(evaluateScad(included, { readFile: async path => path.endsWith(".scad") ? encode("x=1;") : bytes, maxFiles: 2 })).rejects.toThrow("source file limit");
  await expect(evaluateScad(included, { readFile: async path => path.endsWith(".scad") ? encode("x=1;") : bytes, maxSourceBytes: encode(included).length + 4 + bytes.length - 1 })).rejects.toThrow("source byte limit");
});

test("cancels a pending drawing read with the caller's reason", async () => {
  const controller = new AbortController(), reason = new Error("cancel dimension read");
  let entered!: () => void;
  const reading = new Promise<void>(resolve => { entered = resolve; });
  const pending = evaluateScad('echo(dxf_dim(file="drawing.dxf",name="width"));', { signal: controller.signal, readFile: () => { entered(); return new Promise<Uint8Array>(() => {}); } });
  await reading;
  controller.abort(reason);
  await expect(pending).rejects.toBe(reason);
});

test("reports missing drawings without accessing a host filesystem", async () => {
  const result = await evaluateScad('echo(dxf_dim(file="absent.dxf",name="width"),dxf_cross(file="absent.dxf"));');
  expect(result.echoes[0]!.text).toBe("ECHO: undef, undef");
  expect(result.diagnostics).toHaveLength(2);
  expect(result.diagnostics.every(d => !d.message.includes("unknown function"))).toBe(true);
});
