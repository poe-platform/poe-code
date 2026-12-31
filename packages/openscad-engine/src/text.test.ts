import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { regionArea } from "./regions.js";
import { meshVolume } from "./mesh.js";
import { TrueTypeFont } from "./truetype.js";
import fontData from "./default-font.json" with { type: "json" };

async function text(source:string) {
  const result=await buildGeometry((await evaluateScad(source)).scene);
  if(result?.dimension!==2)throw new Error("Expected text contours");
  return result;
}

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
  const bytes = Uint8Array.from(atob(fontData.base64), c => c.charCodeAt(0));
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
  expect(() => new TrueTypeFont(bytes)).toThrow("character map");
});

test("loads font use declarations separately from SCAD and selects supplied font metrics", async () => {
  const bytes = Uint8Array.from(atob(fontData.base64), c => c.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  // Make the supplied face visibly distinct by doubling its horizontal advances.
  for (let i = 0; i < view.getUint16(4); i++) {
    const record = 12 + i * 16;
    if (String.fromCharCode(...bytes.subarray(record, record + 4)) !== "hmtx") continue;
    const offset = view.getUint32(record + 8), length = view.getUint32(record + 12);
    for (let j = 0; j < length; j += 4) view.setUint16(offset + j, view.getUint16(offset + j) * 2);
  }
  const paths: string[] = [];
  const evaluated = await evaluateScad('use <fonts/custom.ttf> use <fonts/custom.ttf> text("AA",font="Liberation Sans:style=Regular");', {
    filename: "/models/main.scad", readFile: async path => { paths.push(path); return bytes; }
  });
  expect(paths).toEqual(["/models/fonts/custom.ttf"]);
  expect(evaluated.fonts.get("/models/fonts/custom.ttf")).toBe(bytes);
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
  const original = Uint8Array.from(atob(fontData.base64), c => c.charCodeAt(0)), originalView = new DataView(original.buffer);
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

test("reads vertical advances and top bearings including shared trailing advances", () => {
  const ordinary = new TrueTypeFont(Uint8Array.from(atob(fontData.base64), c => c.charCodeAt(0)));
  const vhea = new Uint8Array(36), vmtx = new Uint8Array(4 + (ordinary.glyphCount - 1) * 2);
  new DataView(vhea.buffer).setUint16(34, 1);
  const metrics = new DataView(vmtx.buffer);
  metrics.setUint16(0, 3000); metrics.setInt16(2, 200);
  for (let glyph = 1; glyph < ordinary.glyphCount; glyph++) metrics.setInt16(4 + (glyph - 1) * 2, 200);
  const font = new TrueTypeFont(withFontTables({ vhea, vmtx }));
  expect(font.verticalMetrics(font.glyphId(65))).toEqual({ advance: 3000, originY: 1609, minX: 4, maxX: 1362 });
  expect(font.verticalMetrics(font.glyphId(103))).toEqual({ advance: 3000, originY: 1299, minX: 86, maxX: 1007 });
  expect(() => new TrueTypeFont(withFontTables({ vhea, vmtx: vmtx.subarray(0, 4) }))).toThrow("vmtx");
  new DataView(vhea.buffer).setUint16(34, ordinary.glyphCount + 1);
  expect(() => new TrueTypeFont(withFontTables({ vhea, vmtx }))).toThrow("vertical font metric count");
});

test("falls back to horizontal font ascent and descent without typographic metrics", () => {
  const font = new TrueTypeFont(withFontTables({ "OS/2": new Uint8Array(0) }));
  expect(font.verticalMetrics(font.glyphId(65))).toEqual({ advance: 2288, originY: 1848, minX: 4, maxX: 1362 });
});
