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
