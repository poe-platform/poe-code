const f32 = Math.fround;

// Match libvips 8.17.3's float LUTs and arithmetic in LabQ2sRGB.c.
export const SRGB_TO_LINEAR_LUT = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const v = f32(i / 255);
  SRGB_TO_LINEAR_LUT[i] = v <= 0.04045
    ? v / f32(12.92)
    : Math.pow(f32(f32(v + f32(0.055)) / f32(1.055)), f32(2.4));
}

const VIPS_Y2V_8 = new Int32Array(257);
for (let i = 0; i <= 256; i++) {
  const y = i / 255;
  const v = y <= 0.0031308 ? 12.92 * y : 1.055 * Math.pow(y, 1 / 2.4) - 0.055;
  VIPS_Y2V_8[i] = Math.min(255, Math.max(0, Math.round(v * 255)));
}

export function linearToSrgbByte(v: number): number {
  if (v <= 0) return 0;
  if (v >= 1) return 255;
  const s0 = f32(v * 255);
  const idx = s0 | 0;
  const frac = s0 - idx;
  const value = f32(VIPS_Y2V_8[idx]! + f32((VIPS_Y2V_8[idx + 1]! - VIPS_Y2V_8[idx]!) * frac));
  const rounded = Math.round(value);
  // libvips uses rintf: ties round to the even integer.
  return value === rounded - 0.5 && rounded % 2 !== 0 ? rounded - 1 : rounded;
}

export function srgbToBwByte(r: number, g: number, b: number): number {
  if (r === g && g === b) return r;
  const y = Math.fround(
    Math.fround(0.2126) * Math.fround(SRGB_TO_LINEAR_LUT[r]!) +
    Math.fround(0.7152) * Math.fround(SRGB_TO_LINEAR_LUT[g]!) +
    Math.fround(0.0722) * Math.fround(SRGB_TO_LINEAR_LUT[b]!)
  );
  return linearToSrgbByte(y);
}

// XYZ2Lab.c interpolates this float table, rather than evaluating cbrt(X/X0).
const LAB_CBRT = new Float32Array(100000);
for (let i = 0; i < LAB_CBRT.length; i++) {
  const y = f32(i / LAB_CBRT.length);
  LAB_CBRT[i] = y < 0.008856
    ? f32(f32(7.787) * y) + f32(16 / 116)
    : Math.cbrt(y);
}

function labCurve(value: number, white: number): number {
  const position = f32(f32(LAB_CBRT.length * value) / white);
  const index = Math.max(0, Math.min(LAB_CBRT.length - 2, Math.trunc(position)));
  const fraction = f32(position - index);
  return f32(LAB_CBRT[index]! + f32(fraction * f32(LAB_CBRT[index + 1]! - LAB_CBRT[index]!)));
}

export function srgbToLab(r: number, g: number, b: number): [number, number, number] {
  const lr = f32(SRGB_TO_LINEAR_LUT[r]! * 100);
  const lg = f32(SRGB_TO_LINEAR_LUT[g]! * 100);
  const lb = f32(SRGB_TO_LINEAR_LUT[b]! * 100);
  const x = f32(f32(f32(f32(0.4124) * lr) + f32(f32(0.3576) * lg)) + f32(f32(0.1805) * lb));
  const y = f32(f32(f32(f32(0.2126) * lr) + f32(f32(0.7152) * lg)) + f32(f32(0.0722) * lb));
  const z = f32(f32(f32(f32(0.0193) * lr) + f32(f32(0.1192) * lg)) + f32(f32(0.9505) * lb));
  const fx = labCurve(x, 95.047);
  const fy = labCurve(y, 100);
  const fz = labCurve(z, 108.8827);
  return [f32(f32(116 * fy) - 16), f32(500 * f32(fx - fy)), f32(200 * f32(fy - fz))];
}

export function labToSrgb(L: number, a: number, b: number): [number, number, number] {
  L = f32(L);
  a = f32(a);
  b = f32(b);
  let Y: number;
  let fy: number;
  if (L < 8.0) {
    Y = Math.fround((L * 100.0) / 903.3);
    fy = (Y / 100.0) * 7.787 + 16.0 / 116.0;
  } else {
    fy = (L + 16.0) / 116.0;
    Y = f32(100.0 * fy * fy * fy);
  }
  const fx = a / 500.0 + fy;
  const X = f32(fx < 0.2069 ? 95.047 * (fx - 0.13793) / 7.787 : 95.047 * fx * fx * fx);
  const fz = fy - b / 200.0;
  const Z = f32(fz < 0.2069 ? 108.8827 * (fz - 0.13793) / 7.787 : 108.8827 * fz * fz * fz);
  const x = f32(X / 100.0);
  const y = f32(Y / 100.0);
  const z = f32(Z / 100.0);
  const lr = f32(f32(f32(f32(3.240625) * x) + f32(f32(-1.537208) * y)) + f32(f32(-0.498629) * z));
  const lg = f32(f32(f32(f32(-0.968931) * x) + f32(f32(1.875756) * y)) + f32(f32(0.041518) * z));
  const lb = f32(f32(f32(f32(0.055710) * x) + f32(f32(-0.204021) * y)) + f32(f32(1.056996) * z));
  return [linearToSrgbByte(lr), linearToSrgbByte(lg), linearToSrgbByte(lb)];
}
