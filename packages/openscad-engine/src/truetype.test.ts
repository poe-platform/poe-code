import { expect, test } from "vitest";
import { buildGeometry, evaluateScad } from "./index.js";
import { cross, meshBounds, meshVolume, subtract } from "./mesh.js";
import fixtures from "./truetype-fixtures.json" with { type: "json" };
import reference from "./truetype.native.json" with { type: "json" };
import { OpenTypeFont } from "./opentype.js";
import { hintedGlyph, verticalGlyphMetrics } from "./truetype.js";

const fonts = new Map(fixtures.map(font => [font.name, Uint8Array.from(atob(font.base64), c => c.charCodeAt(0))]));
const readFile = async (path: string): Promise<Uint8Array> => fonts.get(path.split("/").at(-1)!)!;

test("uses the byte-qualified native reference fonts", async () => {
  for (const font of fixtures) {
    const digest = await crypto.subtle.digest("SHA-256", fonts.get(font.name)!);
    expect(Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("")).toBe(font.sha256);
  }
  expect(fixtures[0]!.sha256).toBe("ae7b7855e115a5966d8b1b3f80f254ccc117ec86f9965e202ee2940453837280");
});

test.each(reference.geometry)("matches released native outlines: $name", async row => {
  const evaluation = await evaluateScad(row.source, { readFile });
  expect(evaluation.diagnostics).toEqual([]);
  const mesh = await buildGeometry(evaluation.scene, { fonts: evaluation.fonts });
  if (mesh?.dimension !== 3) throw new Error("Expected extruded text");
  const bounds = meshBounds(mesh);
  for (const edge of ["min", "max"] as const) for (const axis of [0, 1, 2]) {
    expect(Math.abs(bounds[edge][axis]! - row.bounds[edge][axis]!)).toBeLessThan(2e-5 * Math.max(1, Math.abs(row.bounds[edge][axis]!)));
  }
  // Retain the reference corpus's 2e-5 tolerance for six-significant-digit OFF.
  expect(Math.abs(Math.abs(meshVolume(mesh)) - row.volume) / row.volume).toBeLessThan(2e-5);
  let area = 0;
  const edges = new Map<string, number[]>();
  for (const face of mesh.faces) {
    const a = mesh.vertices[face.vertices[0]!]!;
    for (let i = 1; i + 1 < face.vertices.length; i++) {
      area += Math.hypot(...cross(subtract(mesh.vertices[face.vertices[i]!]!, a), subtract(mesh.vertices[face.vertices[i + 1]!]!, a))) / 2;
    }
    for (let i = 0; i < face.vertices.length; i++) {
      const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
      const key = `${Math.min(a, b)},${Math.max(a, b)}`, directions = edges.get(key) ?? [];
      directions.push(a < b ? 1 : -1); edges.set(key, directions);
    }
  }
  expect(Math.abs(area - row.area) / row.area).toBeLessThan(2e-5);
  for (const directions of edges.values()) expect(directions.sort()).toEqual([-1, 1]);
});

test.each(reference.metrics)("matches released native ink metrics and advances: $name", async row => {
  const source = row.source.replace("echo([m.position,m.size,m.offset,m.advance,m.ascent,m.descent]);", "cube([m.position,m.size,m.offset,m.advance,m.ascent,m.descent]);");
  const evaluation = await evaluateScad(source, { readFile });
  expect(evaluation.diagnostics).toEqual([]);
  const actual = (evaluation.scene[0]!.parameters.size as (number | number[])[]).flat();
  // Existing mark-anchor placement can differ by one shaping-grid unit (0.0001).
  // Keep the corpus's absolute metric tolerance; hinted bounds are exact below.
  row.expected.flat().forEach((value, index) => expect(Math.abs(actual[index]! - value)).toBeLessThan(0.0003));
});

test.each(reference.hintedBounds)("preserves exact FreeType grid coordinates for $text", row => {
  const bytes = fonts.get("DejaVuSans.ttf")!, font = new OpenTypeFont(bytes);
  const result = hintedGlyph(bytes, font.glyphId(row.text.codePointAt(0)!), () => false, () => {});
  expect(result.bounds).toEqual(row.raw.map(value => Math.round(value * 10000)));
});

test("combines loaded vertical bearings after scaling on the native integer grid", () => {
  const bytes = fonts.get("DejaVuSans-Bold.ttf")!, font = new OpenTypeFont(bytes);
  // Native FT/HarfBuzz: 51202 + 26855, not the stored glyf header's yMax=756.
  expect(verticalGlyphMetrics(bytes, font.glyphId(0x645), () => false)).toEqual({
    advance: 138889, originX: 50896, originY: 78057,
  });
});

test("interrupts looping TrueType instructions and recovers for the next font", () => {
  const bytes = fonts.get("DejaVuSans.ttf")!.slice(), view = new DataView(bytes.buffer);
  const font = new OpenTypeFont(bytes), glyph = font.glyphId(79);
  const table = (tag: string): number => {
    for (let i = 0; i < view.getUint16(4); i++) {
      const record = 12 + i * 16;
      if (String.fromCharCode(...bytes.subarray(record, record + 4)) === tag) return view.getUint32(record + 8);
    }
    throw new Error(`Missing table ${tag}`);
  };
  const location = view.getInt16(table("head") + 50) === 1
    ? view.getUint32(table("loca") + glyph * 4) : view.getUint16(table("loca") + glyph * 2) * 2;
  const start = table("glyf") + location;
  const instructions = start + 10 + view.getInt16(start) * 2;
  expect(view.getUint16(instructions)).toBeGreaterThanOrEqual(4);
  // PUSHW -3; JMPR back to the PUSHW, without changing outline storage.
  bytes.set([0xb8, 0xff, 0xfd, 0x1c], instructions + 2);
  let steps = 0;
  const reason = new RangeError("font operation limit");
  expect(() => hintedGlyph(bytes, glyph, () => {
    if (++steps > 8000) throw reason;
    return false;
  }, () => {})).toThrow(reason);
  const original = fonts.get("DejaVuSans.ttf")!;
  expect(hintedGlyph(original, glyph, () => false, () => {}).bounds).toEqual([7798, -1984, 101515, 103104]);
});

test("charges hinted points to the caller's allocation budget", () => {
  const bytes = fonts.get("DejaVuSans.ttf")!, font = new OpenTypeFont(bytes);
  const reason = new RangeError("font value limit");
  expect(() => hintedGlyph(bytes, font.glyphId(79), () => false, count => {
    expect(count).toBeGreaterThan(0);
    throw reason;
  })).toThrow(reason);
});
