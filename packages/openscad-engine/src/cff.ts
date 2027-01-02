import encodings from "./cff-encodings.json" with { type: "json" };
import type { GeometryBudget } from "./geometry-budget.js";
import type { FontPoint } from "./opentype.js";

type FontBudget = Pick<GeometryBudget, "step" | "allocate">;
type Matrix = [number, number, number, number, number, number];
interface FontDictionary { subroutines: Uint8Array[]; matrix: Matrix; variationIndex: number }

/** CFF indexes and dictionaries contain offsets relative to their own data
 * blocks. Keep every view inside the supplied font table. */
export class CffFont {
  private readonly view: DataView;
  private readonly programs: Uint8Array[];
  private readonly globals: Uint8Array[];
  private readonly dictionaries: FontDictionary[];
  private readonly selection: Uint16Array;
  private readonly charset: number;
  private readonly cid: boolean;
  private readonly version2: boolean;
  private readonly variations: number[][];

  constructor(private readonly bytes: Uint8Array, glyphCount: number, unitsPerEm: number, private readonly coordinates: readonly number[] = []) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.version2 = bytes[0] === 2;
    const header = this.version2 ? 5 : 4;
    if (bytes.length < header || ![1, 2].includes(bytes[0]!) || bytes[2]! < header) throw new TypeError("font requires a CFF 1 or CFF2 table");
    let dict: Map<number, number[]>;
    if (this.version2) {
      const length = this.view.getUint16(3);
      dict = this.dictionary(this.range(bytes[2]!, length));
      this.globals = this.index(bytes[2]! + length).items;
    } else {
      const names = this.index(bytes[2]!), top = this.index(names.end), strings = this.index(top.end), globals = this.index(strings.end);
      if (names.items.length !== 1 || top.items.length !== 1) throw new TypeError("OpenType CFF requires one font dictionary");
      this.globals = globals.items;
      dict = this.dictionary(top.items[0]!);
    }
    this.variations = this.version2 && dict.has(24) ? this.variationStore(dict.get(24)![0]!) : [];
    this.charset = dict.get(15)?.[0] ?? 0;
    this.cid = dict.has(1230);
    const charStrings = dict.get(17)?.[0];
    if (charStrings === undefined) throw new TypeError("CFF has no charstrings");
    this.programs = this.index(charStrings).items;
    if (this.programs.length !== glyphCount) throw new TypeError("CFF glyph count does not match maxp");
    const matrix = dict.get(1207) ?? [0.001, 0, 0, 0.001, 0, 0];
    if (matrix.length !== 6) throw new TypeError("invalid CFF font matrix");
    const base = matrix.map(value => value * unitsPerEm) as Matrix;
    const fontDictionary = (dict: Map<number, number[]>, matrix: Matrix): FontDictionary => {
      const privateRange = dict.get(18);
      if (!privateRange) return { subroutines: [], matrix, variationIndex: 0 };
      if (privateRange.length !== 2) throw new TypeError("invalid CFF private dictionary range");
      const [length, offset] = privateRange as [number, number];
      const privateDict = this.dictionary(this.range(offset, length), true);
      const subroutines = privateDict.get(19)?.[0];
      return { subroutines: subroutines === undefined ? [] : this.index(offset + subroutines).items, matrix, variationIndex: privateDict.get(22)?.[0] ?? 0 };
    };
    this.selection = new Uint16Array(glyphCount);
    if (dict.has(1230) || this.version2) {
      const arrays = dict.get(1236)?.[0], selection = dict.get(1237)?.[0];
      if (arrays === undefined || selection === undefined && !this.version2) throw new TypeError("CFF requires font dictionaries and selection");
      this.dictionaries = this.index(arrays).items.map(bytes => {
        const child = this.dictionary(bytes), local = child.get(1207);
        if (!local) return fontDictionary(child, base);
        if (local.length !== 6) throw new TypeError("invalid CFF font dictionary matrix");
        const [a, b, c, d, x, y] = local as Matrix, [e, f, g, h, tx, ty] = base;
        return fontDictionary(child, [e * a + g * b, f * a + h * b, e * c + g * d, f * c + h * d, e * x + g * y + tx, f * x + h * y + ty]);
      });
      if (!this.dictionaries.length || this.dictionaries.length > 65536) throw new TypeError("invalid CFF font dictionary count");
      if (selection === undefined) {
        if (this.dictionaries.length !== 1) throw new TypeError("CFF2 requires selection for multiple font dictionaries");
        return;
      }
      const format = this.range(selection, 1)[0];
      if (format === 0) this.selection.set(this.range(selection + 1, glyphCount));
      else if (format === 3 || format === 4 && this.version2) {
        const wide = format === 4, header = wide ? 5 : 3, record = wide ? 6 : 3;
        this.range(selection, header);
        const count = wide ? this.view.getUint32(selection + 1) : this.view.getUint16(selection + 1);
        this.range(selection + header, count * record + (wide ? 4 : 2));
        const glyph = (offset: number): number => wide ? this.view.getUint32(offset) : this.view.getUint16(offset);
        if (!count || glyph(selection + header) !== 0) throw new TypeError("invalid CFF selection ranges");
        for (let i = 0; i < count; i++) {
          const offset = selection + header + i * record, first = glyph(offset), last = glyph(offset + record);
          if (last <= first || last > glyphCount || i === count - 1 && last !== glyphCount) throw new TypeError("invalid CFF selection boundary");
          this.selection.fill(wide ? this.view.getUint16(offset + 4) : this.bytes[offset + 2]!, first, last);
        }
      } else throw new TypeError("unsupported CFF font selection format");
      if (this.selection.some(index => index >= this.dictionaries.length)) throw new TypeError("CFF selection exceeds font dictionary count");
    } else this.dictionaries = [fontDictionary(dict, base)];
  }

  private range(offset: number, length: number): Uint8Array {
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > this.bytes.length) throw new TypeError("CFF range exceeds font table");
    return this.bytes.subarray(offset, offset + length);
  }

  private index(offset: number): { items: Uint8Array[]; end: number } {
    const header = this.version2 ? 4 : 2;
    this.range(offset, header);
    const count = this.version2 ? this.view.getUint32(offset) : this.view.getUint16(offset);
    if (!count) return { items: [], end: offset + header };
    const size = this.range(offset + header, 1)[0]!;
    if (size < 1 || size > 4) throw new TypeError("invalid CFF index offset size");
    const data = offset + header + 1 + (count + 1) * size;
    this.range(offset + header + 1, (count + 1) * size);
    const position = (index: number): number => {
      let value = 0;
      for (let i = 0; i < size; i++) value = value * 256 + this.bytes[offset + header + 1 + index * size + i]!;
      return value;
    };
    let previous = position(0);
    if (previous !== 1) throw new TypeError("invalid first CFF index offset");
    const items: Uint8Array[] = [];
    for (let i = 0; i < count; i++) {
      const next = position(i + 1);
      items.push(this.range(data + previous - 1, next - previous)); previous = next;
    }
    return { items, end: data + previous - 1 };
  }

  private dictionary(bytes: Uint8Array, privateDictionary = false): Map<number, number[]> {
    const values = new Map<number, number[]>(), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let operands: number[] = [];
    let variationIndex = 0;
    for (let cursor = 0; cursor < bytes.length;) {
      const code = bytes[cursor++]!;
      let value: number;
      if (code >= 32 && code <= 246) value = code - 139;
      else if (code >= 247 && code <= 250) value = (code - 247) * 256 + view.getUint8(cursor++) + 108;
      else if (code >= 251 && code <= 254) value = -(code - 251) * 256 - view.getUint8(cursor++) - 108;
      else if (code === 28) { value = view.getInt16(cursor); cursor += 2; }
      else if (code === 29) { value = view.getInt32(cursor); cursor += 4; }
      else if (code === 30) {
        let text = "", done = false;
        while (!done) {
          const byte = view.getUint8(cursor++);
          for (const nibble of [byte >>> 4, byte & 15]) {
            if (nibble === 15) { done = true; break; }
            if (nibble === 13 || text.length > 64) throw new TypeError("invalid CFF dictionary real");
            text += nibble < 10 ? String(nibble) : [".", "e", "e-"][nibble - 10] ?? "-";
          }
        }
        value = Number(text);
      } else {
        const operator = code === 12 ? 1200 + view.getUint8(cursor++) : code;
        if (this.version2 && privateDictionary && operator === 23) { this.blend(operands, variationIndex); continue; }
        if (this.version2 && privateDictionary && operator === 22) {
          if (operands.length !== 1 || !this.variations[operands[0]!]) throw new TypeError("invalid CFF2 variation index");
          variationIndex = operands[0]!;
        }
        values.set(operator, operands); operands = []; continue;
      }
      if (!Number.isFinite(value) || operands.length >= (this.version2 ? 513 : 48)) throw new TypeError("invalid CFF dictionary operands");
      operands.push(value);
    }
    if (operands.length) throw new TypeError("unterminated CFF dictionary operands");
    return values;
  }

  private variationStore(offset: number): number[][] {
    this.range(offset, 2);
    const length = this.view.getUint16(offset), bytes = this.range(offset + 2, length);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint16(0) !== 1) throw new TypeError("invalid CFF2 variation store format");
    const regions = view.getUint32(2), count = view.getUint16(6), axes = view.getUint16(regions), regionCount = view.getUint16(regions + 2);
    if (8 + count * 4 > length || regions + 4 + axes * regionCount * 6 > length) throw new TypeError("CFF2 variations exceed store");
    const scalars: number[] = [];
    if (this.coordinates.length && axes !== this.coordinates.length) throw new TypeError("invalid CFF2 variation axes");
    for (let region = 0; region < regionCount; region++) {
      let scalar = 1;
      for (let axis = 0; axis < axes; axis++) {
        const cursor = regions + 4 + (region * axes + axis) * 6;
        const start = view.getInt16(cursor) / 16384, peak = view.getInt16(cursor + 2) / 16384, end = view.getInt16(cursor + 4) / 16384;
        const value = this.coordinates[axis] ?? 0;
        if (!peak || start > peak || peak > end || start < 0 && end > 0 || value === peak) continue;
        if (value <= start || value >= end) { scalar = 0; break; }
        const axisScalar = Math.round((value < peak ? (value - start) / (peak - start) : (end - value) / (end - peak)) * 65536);
        scalar = Math.round(scalar * axisScalar) / 65536;
      }
      scalars.push(scalar);
    }
    return Array.from({ length: count }, (_, i) => {
      const data = view.getUint32(8 + i * 4), regions = view.getUint16(data + 4);
      if (data + 6 + regions * 2 > length) throw new TypeError("CFF2 variation indices exceed store");
      return Array.from({ length: regions }, (_, j) => {
        const index = view.getUint16(data + 6 + j * 2);
        if (index >= scalars.length) throw new TypeError("CFF2 variation region is missing");
        return scalars[index]!;
      });
    });
  }

  private blend(stack: number[], variationIndex: number): number {
    const weights = this.variations[variationIndex], count = stack.pop();
    if (!weights || count === undefined || !Number.isInteger(count) || count < 1 || count * (weights.length + 1) > stack.length) throw new TypeError("invalid CFF2 blend operands");
    const start = stack.length - count * (weights.length + 1);
    for (let i = 0; i < count; i++) for (let j = 0; j < weights.length; j++) {
      const delta = weights[j]! * stack[start + count + i * weights.length + j]!;
      stack[start + i]! += Math.sign(delta) * Math.round(Math.abs(delta) * 65536) / 65536;
    }
    stack.length = start + count;
    return count * (weights.length + 1);
  }

  private *standardGlyph(code: number, budget: FontBudget): Generator<void, number> {
    if (!Number.isInteger(code) || code < 0 || code > 255) throw new TypeError("invalid CFF composite character code");
    // Type 2 endchar codes always use StandardEncoding, independently of the
    // font's cmap/Encoding. CFF charset entries map the resulting SID to a GID.
    // Tables: Adobe Technical Notes 5176 (CFF) and 5177 (Type 2 Charstrings).
    const sid = encodings.standardEncoding[code]!;
    if (sid === 0) return 0;
    if (this.charset === 0) {
      if (sid < this.programs.length && sid <= 228) return sid;
    } else if (this.charset === 1 || this.charset === 2) {
      const charset = this.charset === 1 ? encodings.expertCharset : encodings.expertSubsetCharset;
      for (let glyph = 1; glyph < Math.min(charset.length, this.programs.length); glyph++) {
        if (budget.step()) yield;
        if (charset[glyph] === sid) return glyph;
      }
    } else {
      const format = this.range(this.charset, 1)[0]; let cursor = this.charset + 1;
      if (format !== 0 && format !== 1 && format !== 2) throw new TypeError("invalid CFF charset format");
      for (let glyph = 1; glyph < this.programs.length;) {
        if (budget.step()) yield;
        this.range(cursor, format === 0 ? 2 : format === 1 ? 3 : 4);
        const first = this.view.getUint16(cursor), count = format === 0 ? 1 : 1 + (format === 1 ? this.view.getUint8(cursor + 2) : this.view.getUint16(cursor + 2));
        if (glyph + count > this.programs.length || first + count > 65536) throw new TypeError("invalid CFF charset range");
        if (sid >= first && sid < first + count) return glyph + sid - first;
        glyph += count; cursor += format === 0 ? 2 : format === 1 ? 3 : 4;
      }
    }
    throw new TypeError("CFF composite character is missing from charset");
  }

  *outline(glyph: number, budget: FontBudget): Generator<void, FontPoint[][]> {
    if (!this.programs[glyph]) return [];
    const contours = yield* this.charString(glyph, budget, 0);
    const [a, b, c, d, tx, ty] = this.dictionaries[this.selection[glyph]!]!.matrix;
    for (const contour of contours) for (const point of contour) {
      if (budget.step()) yield;
      // Native text requests more than 2000 ppem. The CFF interpreter emits
      // unscaled integer coordinates before applying the font matrix and scale.
      // The fallback transform first rounds 16.16 points at a 1/64 scale.
      const x = Math.floor(Math.sign(point.x) * Math.round(Math.abs(point.x) * 1024) / 1024);
      const y = Math.floor(Math.sign(point.y) * Math.round(Math.abs(point.y) * 1024) / 1024);
      point.x = a * x + c * y + tx; point.y = b * x + d * y + ty;
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new TypeError("non-finite CFF font matrix result");
    }
    return contours;
  }

  private *charString(glyph: number, budget: FontBudget, depth: number): Generator<void, FontPoint[][]> {
    if (depth > 32) throw new RangeError("CFF composite depth limit exceeded");
    const program = this.programs[glyph];
    if (!program) return [];
    const dictionary = this.dictionaries[this.selection[glyph]!]!, contours: FontPoint[][] = [], stack: number[] = [], transient = new Array<number>(32).fill(0);
    let points: FontPoint[] = [], x = 0, y = 0, hints = 0, widthSeen = false;
    let composite: number[] | undefined, variationIndex = dictionary.variationIndex;
    const point = (dx: number, dy: number, on: boolean, cubic = false): void => {
      x += dx; y += dy;
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new TypeError("non-finite CFF glyph coordinate");
      budget.allocate(1, 0); points.push({ x, y, on, ...(cubic ? { cubic: true } : {}) });
    };
    const close = (): void => { if (points.length) contours.push(points); points = []; };
    const curve = (a: number, b: number, c: number, d: number, e: number, f: number): void => {
      point(a, b, false, true); point(c, d, false, true); point(e, f, true);
    };
    const take = (): number => { const value = stack.pop(); if (value === undefined) throw new TypeError("CFF operand stack underflow"); return value; };
    const exact = (length: number): void => { if (stack.length !== length) throw new TypeError("invalid CFF drawing operands"); };
    const width = (expected: number): void => { if (!this.version2 && !widthSeen && stack.length === expected + 1) stack.shift(); widthSeen = true; };
    const { globals, version2, variations } = this, blend = this.blend.bind(this);
    const execute = function* (bytes: Uint8Array, depth: number): Generator<void, boolean> {
      if (depth > 32) throw new RangeError("CFF subroutine depth limit exceeded");
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (let cursor = 0; cursor < bytes.length;) {
        if (budget.step()) yield;
        const code = bytes[cursor++]!;
        if (code >= 32 || code === 28) {
          let value: number;
          if (code <= 246 && code >= 32) value = code - 139;
          else if (code <= 250 && code >= 247) value = (code - 247) * 256 + view.getUint8(cursor++) + 108;
          else if (code <= 254 && code >= 251) value = -(code - 251) * 256 - view.getUint8(cursor++) - 108;
          else if (code === 28) { value = view.getInt16(cursor); cursor += 2; }
          else { value = view.getInt32(cursor) / 65536; cursor += 4; }
          stack.push(value);
        } else {
          const operator = code === 12 ? 1200 + view.getUint8(cursor++) : code;
          if (version2 && operator === 15) {
            exact(1); variationIndex = take();
            if (!variations[variationIndex]) throw new TypeError("invalid CFF2 variation index");
          } else if (version2 && operator === 16) {
            if (budget.step(blend(stack, variationIndex))) yield;
          }
          else if (operator === 10 || operator === 29) {
            const subroutines = operator === 10 ? dictionary.subroutines : globals;
            const index = take() + (subroutines.length < 1240 ? 107 : subroutines.length < 33900 ? 1131 : 32768);
            if (!Number.isInteger(index) || !subroutines[index]) throw new TypeError("invalid CFF subroutine index");
            if (yield* execute(subroutines[index]!, depth + 1)) return true;
          } else if (operator === 11) {
            if (version2) throw new TypeError("CFF2 does not use return operators");
            if (!depth) throw new TypeError("CFF return outside a subroutine");
            return false;
          }
          else if ([1, 3, 18, 23, 19, 20].includes(operator)) {
            if (!version2 && !widthSeen && stack.length % 2) stack.shift(); widthSeen = true;
            if (stack.length % 2) throw new TypeError("invalid CFF stem operands");
            hints += stack.length / 2; stack.length = 0;
            if (hints > 96) throw new TypeError("CFF stem limit exceeded");
            if (operator === 19 || operator === 20) { cursor += Math.ceil(hints / 8); if (cursor > bytes.length) throw new TypeError("truncated CFF hint mask"); }
          } else if ([4, 21, 22].includes(operator)) {
            const length = operator === 21 ? 2 : 1; width(length); exact(length); close();
            point(operator === 4 ? 0 : stack[0]!, operator === 22 ? 0 : stack.at(-1)!, true); stack.length = 0;
          } else if (operator === 14) {
            if (version2) throw new TypeError("CFF2 does not use endchar operators");
            width(stack.length === 4 || stack.length === 5 ? 4 : 0);
            if (stack.length === 4) composite = stack.splice(0);
            else exact(0);
            close(); return true;
          } else if (operator >= 1200 && operator < 1234) {
            if (version2) throw new TypeError(`unsupported CFF2 operator ${operator}`);
            let a: number, b: number;
            switch (operator) {
              case 1200: break;
              case 1203: b = take(); a = take(); stack.push(a !== 0 && b !== 0 ? 1 : 0); break;
              case 1204: b = take(); a = take(); stack.push(a !== 0 || b !== 0 ? 1 : 0); break;
              case 1205: stack.push(take() === 0 ? 1 : 0); break;
              case 1209: stack.push(Math.abs(take())); break;
              case 1210: b = take(); stack.push(take() + b); break;
              case 1211: b = take(); stack.push(take() - b); break;
              case 1212: b = take(); stack.push(take() / b); break;
              case 1214: stack.push(-take()); break;
              case 1215: b = take(); stack.push(take() === b ? 1 : 0); break;
              case 1218: take(); break;
              case 1220: b = take(); a = take(); if (!Number.isInteger(b) || b < 0 || b >= 32) throw new TypeError("invalid CFF transient index"); transient[b] = a; break;
              case 1221: a = take(); if (!Number.isInteger(a) || a < 0 || a >= 32) throw new TypeError("invalid CFF transient index"); stack.push(transient[a]!); break;
              case 1222: { const s2 = take(), s1 = take(), v2 = take(), v1 = take(); stack.push(s1 <= s2 ? v1 : v2); break; }
              case 1224: b = take(); stack.push(take() * b); break;
              case 1226: stack.push(Math.sqrt(take())); break;
              case 1227: a = take(); stack.push(a, a); break;
              case 1228: a = take(); b = take(); stack.push(a, b); break;
              case 1229: a = take(); if (!Number.isInteger(a) || !stack.length) throw new TypeError("invalid CFF stack index"); stack.push(stack[Math.max(0, stack.length - 1 - Math.max(0, a))]!); break;
              case 1230: {
                b = take(); a = take(); if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || a > stack.length) throw new TypeError("invalid CFF stack rotation");
                if (a) { const count = ((b % a) + a) % a; stack.splice(stack.length - a, 0, ...stack.splice(stack.length - count, count)); } break;
              }
              default: throw new TypeError(`unsupported CFF stack operator ${operator}`);
            }
          } else {
            if (!points.length) throw new TypeError("CFF drawing requires a current contour");
            const args = stack.splice(0), count = args.length;
            const valid = (condition: boolean): void => { if (!condition) throw new TypeError("invalid CFF path operands"); };
            if (operator === 5) { valid(count >= 2 && count % 2 === 0); for (let i = 0; i < count; i += 2) point(args[i]!, args[i + 1]!, true); }
            else if (operator === 6 || operator === 7) { valid(count > 0); for (let i = 0; i < count; i++) point((i % 2 === 0) === (operator === 6) ? args[i]! : 0, (i % 2 === 0) === (operator === 7) ? args[i]! : 0, true); }
            else if (operator === 8 || operator === 24) {
              const end = count - (operator === 24 ? 2 : 0); valid(end >= 6 && end % 6 === 0);
              for (let i = 0; i < end; i += 6) curve(args[i]!, args[i + 1]!, args[i + 2]!, args[i + 3]!, args[i + 4]!, args[i + 5]!);
              if (operator === 24) point(args[end]!, args[end + 1]!, true);
            } else if (operator === 25) {
              valid(count >= 8 && count % 2 === 0); const end = count - 6;
              for (let i = 0; i < end; i += 2) point(args[i]!, args[i + 1]!, true);
              curve(args[end]!, args[end + 1]!, args[end + 2]!, args[end + 3]!, args[end + 4]!, args[end + 5]!);
            } else if (operator === 26 || operator === 27) {
              valid(count >= 4 && count % 4 <= 1); let i = count % 4, extra = i ? args[0]! : 0;
              for (; i < count; i += 4) {
                if (operator === 26) curve(extra, args[i]!, args[i + 1]!, args[i + 2]!, 0, args[i + 3]!);
                else curve(args[i]!, extra, args[i + 1]!, args[i + 2]!, args[i + 3]!, 0);
                extra = 0;
              }
            } else if (operator === 30 || operator === 31) {
              valid(count >= 4 && count % 4 <= 1); let horizontal = operator === 31;
              for (let i = 0; i + 3 < count; i += 4) {
                const extra = i + 5 === count ? args[i + 4]! : 0;
                if (horizontal) curve(args[i]!, 0, args[i + 1]!, args[i + 2]!, extra, args[i + 3]!);
                else curve(0, args[i]!, args[i + 1]!, args[i + 2]!, args[i + 3]!, extra);
                horizontal = !horizontal;
              }
            } else if (operator === 1234) {
              valid(count === 7); curve(args[0]!, 0, args[1]!, args[2]!, args[3]!, 0); curve(args[4]!, 0, args[5]!, -args[2]!, args[6]!, 0);
            } else if (operator === 1235) {
              valid(count === 13); curve(args[0]!, args[1]!, args[2]!, args[3]!, args[4]!, args[5]!); curve(args[6]!, args[7]!, args[8]!, args[9]!, args[10]!, args[11]!);
            } else if (operator === 1236) {
              valid(count === 9); curve(args[0]!, args[1]!, args[2]!, args[3]!, args[4]!, 0); curve(args[5]!, 0, args[6]!, args[7]!, args[8]!, -args[1]! - args[3]! - args[7]!);
            } else if (operator === 1237) {
              valid(count === 11); const dx = args[0]! + args[2]! + args[4]! + args[6]! + args[8]!, dy = args[1]! + args[3]! + args[5]! + args[7]! + args[9]!;
              curve(args[0]!, args[1]!, args[2]!, args[3]!, args[4]!, args[5]!); curve(args[6]!, args[7]!, args[8]!, args[9]!, Math.abs(dx) > Math.abs(dy) ? args[10]! : -dx, Math.abs(dx) > Math.abs(dy) ? -dy : args[10]!);
            } else throw new TypeError(`unsupported CFF drawing operator ${operator}`);
          }
        }
        if (stack.length > (version2 ? 513 : 48) || stack.some(value => !Number.isFinite(value))) throw new RangeError("invalid CFF operand stack");
      }
      if (version2) return false;
      throw new TypeError("unterminated CFF charstring");
    };
    yield* execute(program, 0); close();
    if (composite) {
      if (this.cid) throw new TypeError("CFF composite endchar requires a non-CID font");
      const [dx, dy, base, accent] = composite as [number, number, number, number];
      const baseGlyph = yield* this.standardGlyph(base, budget), accentGlyph = yield* this.standardGlyph(accent, budget);
      const baseContours = yield* this.charString(baseGlyph, budget, depth + 1);
      const accentContours = yield* this.charString(accentGlyph, budget, depth + 1);
      for (const contour of baseContours) { if (budget.step()) yield; budget.allocate(1, 0); contours.push(contour); }
      for (const contour of accentContours) {
        if (budget.step()) yield; budget.allocate(1, 0); contours.push(contour);
        for (const point of contour) {
          if (budget.step()) yield;
          point.x += dx; point.y += dy;
          if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new TypeError("non-finite CFF composite coordinate");
        }
      }
    }
    return contours;
  }
}
