import { DeviceCmykCS } from "../vendor/pdfjs-fonts.mjs";

const deviceCmyk = new DeviceCmykCS();

export interface PdfColorProfiles {
  readonly gray?: Uint8Array;
  readonly rgb?: Uint8Array;
  readonly cmyk?: Uint8Array;
  readonly display?: Uint8Array;
}

type ColorTransform = (components: readonly number[]) => [number, number, number];
type XyzTransform = (x: number, y: number, z: number) => [number, number, number];

/** Convert supported ICC profiles to the output RGB profile, or sRGB. */
export function createIccColorTransform(bytes: Uint8Array, outputProfile?: Uint8Array): ColorTransform | undefined {
  const output = outputProfile && createProfileTransform(outputProfile, xyzToRgb, true);
  return createProfileTransform(bytes, output ? (x, y, z) => output([x, y, z]) : xyzToRgb);
}

/** Transform an sRGB result into the requested display space. */
export function createIccOutputTransform(profile: Uint8Array): ColorTransform | undefined {
  const output = createProfileTransform(profile, xyzToRgb, true);
  if (!output) return;
  return components => {
    const [r = 0, g = 0, b = 0] = components.map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
    return output([.4360747 * r + .3850649 * g + .1430804 * b,
      .2225045 * r + .7168786 * g + .0606169 * b, .0139322 * r + .0971045 * g + .7141733 * b]);
  };
}

const deviceTransforms = new WeakMap<PdfColorProfiles, Map<string, ColorTransform | undefined>>();
export function createDeviceColorTransform(name: string, profiles?: PdfColorProfiles): ColorTransform | undefined {
  if (!profiles) return;
  let cached = deviceTransforms.get(profiles);
  if (!cached) { cached = new Map(); deviceTransforms.set(profiles, cached); }
  if (cached.has(name)) return cached.get(name);
  const source = name === "DeviceGray" || name === "G" ? profiles.gray
    : name === "DeviceCMYK" || name === "CMYK" ? profiles.cmyk : profiles.rgb;
  let transform = source ? createIccColorTransform(source, profiles.display) : undefined;
  if (!transform && profiles.display) {
    const output = createIccOutputTransform(profiles.display);
    if (output) transform = components => output(name === "DeviceGray" || name === "G" ? [components[0] ?? 0, components[0] ?? 0, components[0] ?? 0]
      : name === "DeviceCMYK" || name === "CMYK" ? Array.from(deviceCmyk.getRgb(components, 0), value => value / 255) : components);
  }
  cached.set(name, transform);
  return transform;
}

function createProfileTransform(bytes: Uint8Array, fromXyz: XyzTransform, inverse = false): ColorTransform | undefined {
  if (bytes.length < 132) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = view.getUint32(0), count = view.getUint32(128);
  if (size < 132 || size > bytes.length || view.getUint32(36) !== 0x61637370 || count > (size - 132) / 12) return;
  const space = view.getUint32(16);
  const pcs = view.getUint32(20);
  if (pcs !== 0x58595a20 && pcs !== 0x4c616220) return;
  const tags = new Map<number, DataView>();
  for (let index = 0; index < count; index++) {
    const at = 132 + index * 12, offset = view.getUint32(at + 4), length = view.getUint32(at + 8);
    if (offset < 132 + count * 12 || length < 8 || offset > size - length) return;
    tags.set(view.getUint32(at), new DataView(bytes.buffer, bytes.byteOffset + offset, length));
  }
  // Prefer the perceptual LUT, matching the default color-managed PDF rendering.
  // Never substitute an optional matrix approximation for an unsupported LUT.
  const lut = tags.get(0x41324230) ?? tags.get(0x41324231) ?? tags.get(0x41324232);
  if (lut) return inverse ? undefined : createLutTransform(lut, space, pcs, fromXyz);
  if (pcs !== 0x58595a20 || (space !== 0x52474220 && space !== 0x47524159)) return;
  const curve = (signature: number): ((value: number) => number) | undefined => {
    const tag = tags.get(signature);
    if (!tag || tag.byteLength < 12) return;
    if (tag.getUint32(0) === 0x63757276) {
      const length = tag.getUint32(8);
      if (length > (tag.byteLength - 12) / 2) return;
      if (!length) return value => value;
      if (length === 1) { const gamma = tag.getUint16(12) / 256; return gamma > 0 ? value => value ** gamma : undefined; }
      return value => {
        const position = value * (length - 1), lower = Math.floor(position), upper = Math.min(lower + 1, length - 1);
        const a = tag.getUint16(12 + lower * 2), b = tag.getUint16(12 + upper * 2);
        return (a + (b - a) * (position - lower)) / 65535;
      };
    }
    if (tag.getUint32(0) !== 0x70617261) return;
    const type = tag.getUint16(8), length = [1, 3, 4, 5, 7][type];
    if (!length || tag.byteLength < 12 + length * 4) return;
    const parameters = Array.from({ length }, (_, index) => tag.getInt32(12 + index * 4) / 65536);
    const [g = 1, a = 1, b = 0, c = 0, d = 0, e = 0, f = 0] = parameters;
    if (g <= 0 || (type > 0 && a <= 0)) return;
    return value => type === 0 ? value ** g
      : type === 1 ? value >= -b / a ? (a * value + b) ** g : 0
      : type === 2 ? value >= -b / a ? (a * value + b) ** g + c : c
      : type === 3 ? value >= d ? (a * value + b) ** g : c * value
      : value >= d ? (a * value + b) ** g + e : c * value + f;
  };
  const xyz = (signature: number) => {
    const tag = tags.get(signature);
    return tag && tag.byteLength >= 20 && tag.getUint32(0) === 0x58595a20
      ? [tag.getInt32(8) / 65536, tag.getInt32(12) / 65536, tag.getInt32(16) / 65536] : undefined;
  };
  const gray = space === 0x47524159;
  const curves = gray ? [curve(0x6b545243)] : [curve(0x72545243), curve(0x67545243), curve(0x62545243)];
  const columns = gray ? [[0.9642, 1, 0.8249]] : [xyz(0x7258595a), xyz(0x6758595a), xyz(0x6258595a)];
  if (curves.some(value => !value) || columns.some(value => !value)) return;
  if (inverse) {
    if (gray) return;
    const [a, d, g] = columns[0]!, [b, e, h] = columns[1]!, [c, f, i] = columns[2]!;
    const determinant = a! * (e! * i! - f! * h!) - b! * (d! * i! - f! * g!) + c! * (d! * h! - e! * g!);
    if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-12) return;
    const rows = [[e! * i! - f! * h!, c! * h! - b! * i!, b! * f! - c! * e!],
      [f! * g! - d! * i!, a! * i! - c! * g!, c! * d! - a! * f!],
      [d! * h! - e! * g!, b! * g! - a! * h!, a! * e! - b! * d!]];
    return components => rows.map((row, channel) => {
      const linear = row.reduce((sum, value, index) => sum + value * (components[index] ?? 0), 0) / determinant;
      // Bounded inversion also supports sampled and parametric monotonic TRCs.
      let low = 0, high = 1;
      for (let step = 0; step < 24; step++) {
        const middle = (low + high) / 2;
        if (curves[channel]!(middle) < linear) low = middle; else high = middle;
      }
      return (low + high) / 2;
    }) as [number, number, number];
  }
  return components => {
    let x = 0, y = 0, z = 0;
    for (let index = 0; index < curves.length; index++) {
      const linear = curves[index]!(Math.max(0, Math.min(1, components[index] ?? 0))), column = columns[index]!;
      x += column[0]! * linear; y += column[1]! * linear; z += column[2]! * linear;
    }
    return fromXyz(x, y, z);
  };
}

function xyzToRgb(x: number, y: number, z: number): [number, number, number] {
  const encode = (linear: number) => Math.max(0, Math.min(1, linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055));
  // Bradford-adapted D50 XYZ to linear sRGB, then the sRGB transfer curve.
  return [encode(3.1338561 * x - 1.6168667 * y - 0.4906146 * z),
    encode(-0.9787684 * x + 1.9161415 * y + 0.033454 * z),
    encode(0.0719453 * x - 0.2289914 * y + 1.4052427 * z)];
}

function createLutTransform(tag: DataView, space: number, pcs: number, fromXyz: XyzTransform): ((components: readonly number[]) => [number, number, number]) | undefined {
  // lut16Type: input tables, a multidimensional CLUT, then output tables.
  // The matrix applies only to XYZ input, which is not accepted here.
  const channels = space === 0x434d594b ? 4 : space === 0x52474220 ? 3 : space === 0x47524159 ? 1 : 0;
  if (!channels || tag.byteLength < 52 || tag.getUint32(0) !== 0x6d667432 || tag.getUint8(8) !== channels || tag.getUint8(9) !== 3) return;
  const grid = tag.getUint8(10), inputs = tag.getUint16(48), outputs = tag.getUint16(50);
  if (grid < 2 || inputs < 2 || outputs < 2) return;
  const clut = 52 + channels * inputs * 2, output = clut + grid ** channels * 3 * 2;
  if (output + 3 * outputs * 2 > tag.byteLength) return;
  const table = (offset: number, entries: number, value: number) => {
    const position = Math.max(0, Math.min(1, value)) * (entries - 1), lower = Math.floor(position);
    const a = tag.getUint16(offset + lower * 2), b = tag.getUint16(offset + Math.min(lower + 1, entries - 1) * 2);
    return (a + (b - a) * (position - lower)) / 65535;
  };
  return components => {
    const positions = Array.from({ length: channels }, (_, channel) => table(52 + channel * inputs * 2, inputs, components[channel] ?? 0) * (grid - 1));
    const result = [0, 0, 0];
    // At most sixteen corners, independent of the profile's CLUT dimensions.
    for (let corner = 0; corner < 1 << channels; corner++) {
      let weight = 1, index = 0;
      for (let channel = 0; channel < channels; channel++) {
        const position = positions[channel]!, lower = Math.floor(position), fraction = position - lower;
        const upper = (corner & (1 << channel)) !== 0;
        weight *= upper ? fraction : 1 - fraction;
        index = index * grid + Math.min(lower + (upper ? 1 : 0), grid - 1);
      }
      for (let channel = 0; channel < 3; channel++) result[channel]! += weight * tag.getUint16(clut + (index * 3 + channel) * 2) / 65535;
    }
    const values = result.map((value, channel) => table(output + channel * outputs * 2, outputs, value));
    if (pcs === 0x58595a20) return fromXyz(values[0]! * 65535 / 32768, values[1]! * 65535 / 32768, values[2]! * 65535 / 32768);
    // lut16Type uses the legacy 0xff00 Lab encoding, including in v4 profiles.
    const l = values[0]! * 65535 / 65280 * 100;
    const a = values[1]! * 65535 / 256 - 128, b = values[2]! * 65535 / 256 - 128;
    const y = (l + 16) / 116;
    const inverse = (value: number) => value > 6 / 29 ? value ** 3 : 3 * (6 / 29) ** 2 * (value - 4 / 29);
    return fromXyz(0.9642 * inverse(y + a / 500), inverse(y), 0.8249 * inverse(y - b / 200));
  };
}
