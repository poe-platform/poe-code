import runtime from "./truetype-wasm.json" with { type: "json" };
import type { FontPoint } from "./opentype.js";

interface Hinter {
  memory: WebAssembly.Memory;
  _initialize(): void;
  prepare(length: number): number;
  open_font(length: number): number;
  load_glyph(glyph: number): number;
  outline(): number;
}

let module: WebAssembly.Module | undefined;
let hinter: Hinter | undefined;
let currentFont: Uint8Array | undefined;
let step: () => boolean;

/** OpenSCAD 2021.01/2026.11-RC1 use 100000 at 100 dpi and FT_LOAD_DEFAULT.
 * Keep FreeType's 26.6 coordinates until the existing 1/100000 text scale.
 * One instance owns at most 64 MiB and one font; it has no host I/O imports.
 */
export function hintedGlyph(bytes: Uint8Array, glyph: number, tick: () => boolean, allocate: (count: number) => void): { contours: FontPoint[][]; bounds: [number, number, number, number] | undefined } {
  step = tick;
  try {
    if (!hinter) {
      module ??= new WebAssembly.Module(Uint8Array.from(atob(runtime.base64), c => c.charCodeAt(0)));
      hinter = new WebAssembly.Instance(module, { env: { step: () => { step(); } } }).exports as unknown as Hinter;
      hinter._initialize();
    }
    if (currentFont !== bytes) {
      const pointer = hinter.prepare(bytes.length);
      if (!pointer) throw new RangeError("TrueType font memory limit exceeded");
      new Uint8Array(hinter.memory.buffer, pointer, bytes.length).set(bytes);
      const error = hinter.open_font(bytes.length);
      if (error) throw new TypeError(`invalid TrueType font (${error})`);
      currentFont = bytes;
    }
    const error = hinter.load_glyph(glyph);
    if (error) throw new TypeError(`invalid TrueType glyph (${error})`);
    const result = new Int32Array(hinter.memory.buffer, hinter.outline(), 9);
    const count = result[0]!, contourCount = result[1]!;
    allocate(count);
    const points = new Int32Array(hinter.memory.buffer, result[2]!, count * 2);
    const tags = new Uint8Array(hinter.memory.buffer, result[3]!, count);
    const ends = new Int16Array(hinter.memory.buffer, result[4]!, contourCount);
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
