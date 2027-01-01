import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { regionArea } from "./regions.js";
import { meshVolume } from "./mesh.js";
import { OpenTypeFont } from "./opentype.js";
import fontData from "./fonts.json" with { type: "json" };
import type { Diagnostic } from "./ast.js";

async function text(source:string) {
  const result=await buildGeometry((await evaluateScad(source)).scene);
  if(result?.dimension!==2)throw new Error("Expected text contours");
  return result;
}

test.each(["size", "spacing"])("warns and uses the native text default for nonnumeric %s", async name => {
  const expected = await text('text("12");');
  for (const value of ['"5"', "true", "[3]", "object(a=1)", "function() 2"]) {
    const diagnostics: Diagnostic[] = [];
    const { scene } = await evaluateScad(`text("12",${name}=${value});`, { filename: "/label.scad" });
    expect(await buildGeometry(scene, { onDiagnostic: diagnostic => diagnostics.push(diagnostic) })).toEqual(expected);
    expect(diagnostics).toMatchObject([{ severity: "warning", message: expect.stringContaining(`${name}=`), location: { file: "/label.scad", line: 1 } }]);
    const reason = new Error("reject text warning");
    await expect(buildGeometry(scene, { onDiagnostic: () => { throw reason; } })).rejects.toBe(reason);
  }
  const diagnostics: Diagnostic[] = [];
  const { scene } = await evaluateScad(`text("12",${name}=undef);`);
  expect(await buildGeometry(scene, { onDiagnostic: diagnostic => diagnostics.push(diagnostic) })).toEqual(expected);
  expect(diagnostics).toEqual([]);
});

test.each(["0/0", "1/0", "-1/0"])("retains only finite glyph placements for nonfinite spacing %s", async spacing => {
  // Native OpenSCAD retains the first glyph at the origin; subsequent
  // placements are nonfinite. Center/right alignment makes all placements invalid.
  expect(await text(`text("12",spacing=${spacing});`)).toEqual(await text('text("1");'));
  for (const halign of ["center", "right"]) expect((await text(`text("12",spacing=${spacing},halign="${halign}");`)).contours).toEqual([]);
});

test("builds default-font glyph outlines with counters and finite coordinates", async()=>{
  const result=await text('text("ABO",size=10,font="Liberation Sans");');
  expect(result.contours.length).toBe(7);
  expect(result.contours.flat().every(p=>p.every(Number.isFinite))).toBe(true);
  expect(result.contours.filter(c=>regionArea(c)<0)).toHaveLength(4);
  const xs=result.contours.flat().map(p=>p[0]),ys=result.contours.flat().map(p=>p[1]);
  // Bounds recorded from native OpenSCAD with Liberation Sans 2.00.1.
  expect(Math.max(...xs)).toBeCloseTo(28.6656,3);
  expect(Math.min(...ys)).toBeCloseTo(-0.1356,2);
});

test("centers text horizontally and aligns its cap bounds vertically", async()=>{
  const result=await text('text("ABO",size=10,halign="center",valign="center");');
  const points=result.contours.flat(),ys=points.map(p=>p[1]);
  expect(Math.max(...ys)+Math.min(...ys)).toBeCloseTo(0,8);
});

test.each([
  ['"AB",direction="ttb"', [-4.6048, -24.3259, 4.6042, -1.7367]],
  ['"AB",direction="btt"', [-4.6048, -24.3259, 4.6042, -1.7367]],
  ['"Ag",direction="ttb"', [-4.6048, -24.7191, 4.6042, -1.7367]],
  ['"Ag",direction="btt"', [-4.6048, -24.3259, 4.6042, -1.3501]],
  ['"AB",direction="ttb",halign="left"', [0.0015, -24.3259, 9.2105, -1.7367]],
  ['"AB",direction="ttb",halign="right"', [-9.2145, -24.3259, -0.0055, -1.7367]],
  ['"AB",direction="ttb",valign="center"', [-4.6048, -11.2915, 4.6042, 11.2977]],
  ['"AB",direction="ttb",valign="bottom"', [-4.6048, 1.7429, 4.6042, 24.3321]],
  ['"AB",direction="ttb",valign="top"', [-4.6048, -24.3259, 4.6042, -1.7367]],
  ['"AB",direction="ttb",spacing=2', [-4.6048, -37.3603, 4.6042, -1.7367]],
] as const)("matches recorded vertical text bounds for %s", async (parameters, expected) => {
  const result = await text(`text(${parameters},size=10,font="Liberation Sans");`);
  const xs = result.contours.flat().map(p => p[0]), ys = result.contours.flat().map(p => p[1]);
  const actual = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  actual.forEach((value, index) => expect(value).toBeCloseTo(expected[index]!, 3));
});

test("bounds text geometry and preserves empty strings", async()=>{
  expect((await text('text("");')).contours).toEqual([]);
  const scene=(await evaluateScad('text("MMMMMMMM");')).scene;
  await expect(buildGeometry(scene,{maxVertices:10})).rejects.toThrow("vertex limit");
});

test("extrudes curved text and counters to the recorded reference volume", async () => {
  const result = await buildGeometry((await evaluateScad('linear_extrude(2) text("SCAD",size=10,halign="center",valign="center");')).scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result)).toBeCloseTo(232.00247691041017, 3);
});

test("rejects character maps whose declared size exceeds their font table", () => {
  const bytes = Uint8Array.from(atob(fontData[0]!.base64), c => c.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < view.getUint16(4); i++) {
    const record = 12 + i * 16;
    if (String.fromCharCode(...bytes.subarray(record, record + 4)) !== "cmap") continue;
    const cmap = view.getUint32(record + 8);
    for (let j = 0; j < view.getUint16(cmap + 2); j++) {
      const offset = cmap + view.getUint32(cmap + 8 + j * 8);
      if (view.getUint16(offset) === 4) view.setUint16(offset + 2, 65535);
    }
  }
  expect(() => new OpenTypeFont(bytes)).toThrow("character map");
});

test("loads font use declarations separately from SCAD and selects supplied font metrics", async () => {
  const bytes = Uint8Array.from(atob(fontData[0]!.base64), c => c.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  // Make the supplied face visibly distinct by doubling its horizontal advances.
  for (let i = 0; i < view.getUint16(4); i++) {
    const record = 12 + i * 16;
    if (String.fromCharCode(...bytes.subarray(record, record + 4)) !== "hmtx") continue;
    const offset = view.getUint32(record + 8), length = view.getUint32(record + 12);
    for (let j = 0; j < length; j += 4) view.setUint16(offset + j, view.getUint16(offset + j) * 2);
  }
  const paths: string[] = [];
  const evaluated = await evaluateScad('use <fonts/custom.ttf> use <fonts/custom.ttf> text("AA",font="Liberation Sans:style=Regular");echo(textmetrics("AA",font="Liberation Sans:style=Regular").advance);', {
    filename: "/models/main.scad", readFile: async path => { paths.push(path); return bytes; }
  });
  expect(paths).toEqual(["/models/fonts/custom.ttf"]);
  expect(evaluated.fonts.get("/models/fonts/custom.ttf")).toBe(bytes);
  expect(evaluated.echoes[0]!.text).toBe("ECHO: [37.0552, 0]");
  const result = await buildGeometry(evaluated.scene, { fonts: evaluated.fonts });
  if (result?.dimension !== 2) throw new Error("Expected text");
  const ordinary = await text('text("AA");');
  expect(Math.max(...result.contours.flat().map(p => p[0])) - Math.max(...ordinary.contours.flat().map(p => p[0]))).toBeCloseTo(9.2638, 3);
  await expect(buildGeometry(evaluated.scene, { fonts: evaluated.fonts, maxAssetBytes: 10 })).rejects.toThrow("asset byte limit");
});

test("unions overlapping composite glyph outlines and composes canonical accents", async () => {
  for (const spelling of ["Å", "A\u030a"]) {
    const result = await text(`text("${spelling}");`);
    expect(result.contours.reduce((area, contour) => area + regionArea(contour), 0)).toBeCloseTo(32.24903489625, 3);
  }
});

test("lays out separated glyphs without repeatedly intersecting the whole string", async () => {
  const scene = (await evaluateScad(`text("${"M".repeat(40)}");`)).scene;
  const result = await buildGeometry(scene, { maxOperations: 300_000 });
  if (result?.dimension !== 2) throw new Error("Expected text");
  expect(result.contours).toHaveLength(40);
});

function withFontTables(extra: Record<string, Uint8Array>): Uint8Array {
  const original = Uint8Array.from(atob(fontData[0]!.base64), c => c.charCodeAt(0)), originalView = new DataView(original.buffer);
  const tables = new Map<string, Uint8Array>();
  for (let i = 0; i < originalView.getUint16(4); i++) {
    const record = 12 + i * 16, name = String.fromCharCode(...original.subarray(record, record + 4));
    const offset = originalView.getUint32(record + 8), length = originalView.getUint32(record + 12);
    tables.set(name, original.slice(offset, offset + length));
  }
  for (const [name, data] of Object.entries(extra)) tables.set(name, data);
  let offset = 12 + tables.size * 16;
  const bytes = new Uint8Array(offset + [...tables.values()].reduce((total, data) => total + Math.ceil(data.length / 4) * 4, 0));
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x10000); view.setUint16(4, tables.size);
  let record = 12;
  for (const [name, data] of tables) {
    bytes.set(new TextEncoder().encode(name), record);
    view.setUint32(record + 8, offset); view.setUint32(record + 12, data.length);
    bytes.set(data, offset); offset += Math.ceil(data.length / 4) * 4; record += 16;
  }
  return bytes;
}

function verticalMetrics(font: OpenTypeFont, code: number) {
  const iterator = font.verticalMetrics(font.glyphId(code), () => false, () => {});
  let result = iterator.next();
  while (!result.done) result = iterator.next();
  return result.value;
}

test("reads vertical advances and top bearings including shared trailing advances", () => {
  const ordinary = new OpenTypeFont(Uint8Array.from(atob(fontData[0]!.base64), c => c.charCodeAt(0)));
  const vhea = new Uint8Array(36), vmtx = new Uint8Array(4 + (ordinary.glyphCount - 1) * 2);
  new DataView(vhea.buffer).setUint16(34, 1);
  const metrics = new DataView(vmtx.buffer);
  metrics.setUint16(0, 3000); metrics.setInt16(2, 200);
  for (let glyph = 1; glyph < ordinary.glyphCount; glyph++) metrics.setInt16(4 + (glyph - 1) * 2, 200);
  const font = new OpenTypeFont(withFontTables({ vhea, vmtx }));
  // Recorded FreeType 2.13.2 unhinted 26.6 metrics; bearings scale separately.
  expect(verticalMetrics(font, 65)).toEqual({ advance: 203451, originX: 46319, originY: 109117 });
  expect(verticalMetrics(font, 103)).toEqual({ advance: 203451, originX: 38621, originY: 88094 });
  expect(() => new OpenTypeFont(withFontTables({ vhea, vmtx: vmtx.subarray(0, 4) }))).toThrow("vmtx");
  new DataView(vhea.buffer).setUint16(34, ordinary.glyphCount + 1);
  expect(() => new OpenTypeFont(withFontTables({ vhea, vmtx }))).toThrow("vertical font metric count");
});

test("falls back to horizontal font ascent and descent without typographic metrics", () => {
  const font = new OpenTypeFont(withFontTables({ "OS/2": new Uint8Array(0) }));
  expect(verticalMetrics(font, 65)).toEqual({ advance: 155165, originX: 46319, originY: 125326 });
});

test.each([
  ['"Ag"', [0.0256, -2.8864], [16.067, 12.4416], [0, 0], [16.9881, 0]],
  ['"Ag",direction="rtl"', [0.5824, -2.8864], [16.3835, 12.4416], [0, 0], [16.9881, 0]],
  ['"Ag",direction="ttb"', [-4.6063, -24.7235], [9.216, 22.9872], [0, 0], [0, -26.0688]],
  ['"Ag",direction="btt"', [-4.6063, -24.3259], [9.216, 22.9792], [0, 0], [0, -26.0688]],
  ['"Ag",valign="center"', [0.0256, -6.2208], [16.067, 12.4416], [0, -3.3344], [16.9881, 0]],
  ['"Ag",valign="bottom"', [0.0256, 0], [16.067, 12.4416], [0, 2.8864], [16.9881, 0]],
  ['"AV"', [0.0256, 0], [17.4106, 9.5552], [0, 0], [17.4968, 0]],
  ['"A "', [0.0256, 0], [9.216, 9.5552], [0, 0], [12.3563, 0]],
  ['" "', [0, 0], [0, 0], [0, 0], [3.8588, 0]],
  ['""', [0, 0], [0, 0], [0, 0], [0, 0]],
  ['"_",valign="center",halign="center"', [-4.07335, -0.4448], [8.096, 0.8896], [-3.86215, 2.32], [7.7243, 0]],
  ['"-",valign="bottom",halign="center"', [-1.69815, 0], [3.3984, 1.0944], [-2.31255, -3.1424], [4.6251, 0]],
  ['" ",valign="center",halign="center"', [0, 0], [0, 0], [0, 0], [3.8588, 0]],
  ['"A",size=-1', [-0.00256, 0], [-0.9216, -0.95552], [0, 0], [-0.92638, 0]],
] as const)("exposes recorded native text metrics for %s", async (parameters, position, size, offset, advance) => {
  const result = await evaluateScad(`m=textmetrics(${parameters});cube([m.position,m.size,m.offset,m.advance]);`);
  expect(result.diagnostics).toEqual([]);
  const actual = result.scene[0]!.parameters.size as number[][];
  [position, size, offset, advance].forEach((vector, i) => vector.forEach((value, j) => expect(actual[i]![j]).toBeCloseTo(value, 3)));
});

test("exposes font metrics through function literals", async () => {
  const result = await evaluateScad('f=function(size)fontmetrics(size=size);m=f(size=10);cube([m.nominal.ascent,m.nominal.descent,m.max.ascent,m.max.descent,m.interline]);echo(m.font.family,m.font.style,is_undef(textmetrics));');
  expect(result.diagnostics).toEqual([]);
  const actual = result.scene[0]!.parameters.size as number[];
  [12.5733, -2.9433, 13.6109, -4.2114, 15.9709].forEach((value, i) => expect(actual[i]).toBeCloseTo(value, 3));
  expect(result.echoes[0]!.text).toBe('ECHO: "Liberation Sans", "Regular", true');
});

test("bounds text metric evaluation and yields for cancellation", async () => {
  const source = `echo(textmetrics("${"M".repeat(8192)}"));`;
  await expect(evaluateScad(source, { maxValues: 100 })).rejects.toThrow("value limit");
  await expect(evaluateScad(source, { maxSteps: 100 })).rejects.toThrow("step limit");
  const controller = new AbortController(), reason = new Error("stop measuring text");
  const running = evaluateScad(source, { signal: controller.signal });
  setTimeout(() => controller.abort(reason), 0);
  await expect(running).rejects.toBe(reason);
});
