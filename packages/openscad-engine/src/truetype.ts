import runtime from "./truetype-wasm.json" with { type: "json" };
import type { FontPoint } from "./opentype.js";

interface Hinter {
  memory: WebAssembly.Memory;
  _initialize(): void;
  prepare(length: number): number;
  open_font(length: number, instance: number): number;
  load_glyph(glyph: number, flags: number): number;
  vertical_metrics(): number;
  glyph_advance(): number;
  outline(): number;
}

let module: WebAssembly.Module | undefined;
let hinter: Hinter | undefined;
let currentFont: Uint8Array | undefined;
let currentInstance = 0;
let step: () => boolean;

function loadGlyph(bytes: Uint8Array, glyph: number, flags: number, tick: () => boolean, instance: number): Hinter {
  step = tick;
  try {
    if (!hinter) {
      module ??= new WebAssembly.Module(Uint8Array.from(atob(runtime.base64), c => c.charCodeAt(0)));
      hinter = new WebAssembly.Instance(module, { env: { step: () => { step(); } } }).exports as unknown as Hinter;
      hinter._initialize();
    }
    if (currentFont !== bytes || currentInstance !== instance) {
      const pointer = hinter.prepare(bytes.length);
      if (!pointer) throw new RangeError("TrueType font memory limit exceeded");
      new Uint8Array(hinter.memory.buffer, pointer, bytes.length).set(bytes);
      const error = hinter.open_font(bytes.length, instance);
      if (error) throw new TypeError(`invalid TrueType font (${error})`);
      currentFont = bytes;
      currentInstance = instance;
    }
    const error = hinter.load_glyph(glyph, flags);
    if (error) throw new TypeError(`invalid TrueType glyph (${error})`);
    return hinter;
  } catch (error) {
    hinter = undefined; currentFont = undefined;
    throw error;
  }
}

/** Unhinted 26.6 metrics on the same grid as HarfBuzz's FT font backend. */
export function verticalGlyphMetrics(bytes: Uint8Array, glyph: number, tick: () => boolean, instance = 0): { advance: number; originX: number; originY: number } {
  const font = loadGlyph(bytes, glyph, 2 /* FT_LOAD_NO_HINTING */, tick, instance);
  const metrics = new Int32Array(font.memory.buffer, font.vertical_metrics(), 3);
  return { advance: metrics[0]!, originX: metrics[1]!, originY: metrics[2]! };
}

/** Named variable-font instances apply HVAR/gvar to the unhinted advance. */
export function glyphAdvance(bytes: Uint8Array, glyph: number, tick: () => boolean, instance: number): number {
  const font = loadGlyph(bytes, glyph, 2 /* FT_LOAD_NO_HINTING */, tick, instance);
  return font.glyph_advance();
}

/** OpenSCAD 2021.01/2026.11-RC1 use 100000 at 100 dpi and FT_LOAD_DEFAULT.
 * Keep FreeType's 26.6 coordinates until the existing 1/100000 text scale.
 * One instance owns at most 64 MiB and one font; it has no host I/O imports.
 */
export function hintedGlyph(bytes: Uint8Array, glyph: number, tick: () => boolean, allocate: (count: number) => void, instance = 0): { contours: FontPoint[][]; bounds: [number, number, number, number] | undefined } {
  try {
    const font = loadGlyph(bytes, glyph, 0 /* FT_LOAD_DEFAULT */, tick, instance);
    const result = new Int32Array(font.memory.buffer, font.outline(), 9);
    const count = result[0]!, contourCount = result[1]!;
    allocate(count);
    const points = new Int32Array(font.memory.buffer, result[2]!, count * 2);
    const tags = new Uint8Array(font.memory.buffer, result[3]!, count);
    const ends = new Int16Array(font.memory.buffer, result[4]!, contourCount);
    const contours: FontPoint[][] = [];
    let start = 0;
    for (const end of ends) {
      const contour: FontPoint[] = [];
      for (let i = start; i <= end; i++) {
        tick();
        contour.push({ x: points[i * 2]!, y: points[i * 2 + 1]!, on: (tags[i]! & 1) !== 0 });
      }
      contours.push(contour); start = end + 1;
    }
    return { contours, bounds: count ? [result[5]!, result[6]!, result[7]!, result[8]!] : undefined };
  } catch (error) {
    // Budget exceptions can interrupt C allocation or interpreter state.
    // Discard the instance so the next caller always starts with a clean heap.
    hinter = undefined; currentFont = undefined;
    throw error;
  }
}
