// Integer Oklab conversion adapted from FFmpeg 7.0.2 libavfilter/palette.c.
// Copyright (c) 2020 Björn Ottosson, (c) 2022 Clément Bœsch. LGPL-2.1-or-later.
// See LICENSE. Keep integer rounding and the 9-bit inverse transfer table so
// averaged colors agree with FFmpeg, including colors near the gamut boundary.
const K = 65535;

function linear(value: number): number {
  const x = value / 255;
  return Math.round(K * (x < 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
}

function cubeRoot(x: number): number {
  if (x <= 0) return 0;
  if (x >= K) return K;
  let u = Math.trunc(x * (Math.trunc(x * (x - 144107) / K) + 132114) / K) + 14379;
  for (let iteration = 0; iteration < 2; iteration++) {
    const cube = u * u * u;
    const denominator = x + Math.trunc((2 * cube + Math.floor(K * K / 2)) / (K * K));
    u = Math.trunc((u * (2 * x + Math.trunc((cube + Math.floor(K * K / 2)) / (K * K))) +
      Math.floor(denominator / 2)) / denominator);
  }
  return u;
}

function rounded(value: number): number {
  return Math.trunc((value + (value < 0 ? -32767 : 32767)) / K);
}

export function paletteLab(color: number): [number, number, number] {
  const r = linear(color >>> 16), g = linear(color >>> 8 & 255), b = linear(color & 255);
  const l = cubeRoot(rounded(27015 * r + 35149 * g + 3372 * b));
  const m = cubeRoot(rounded(13887 * r + 44610 * g + 7038 * b));
  const s = cubeRoot(rounded(5787 * r + 18462 * g + 41286 * b));
  return [rounded(13792 * l + 52010 * m - 267 * s),
    rounded(129628 * l - 159158 * m + 29530 * s), rounded(1698 * l + 51299 * m - 52997 * s)];
}

function transfer(index: number): number {
  const x = index / 511;
  return Math.round(255 * (x < 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055));
}

function srgb(value: number): number {
  if (value <= 0) return 0;
  if (value >= K) return 255;
  const scaled = value * 511, index = Math.trunc(scaled / K), remainder = scaled % K;
  const low = transfer(index);
  return Math.trunc((remainder * (transfer(index + 1) - low) + 32767) / K) + low;
}

export function paletteRgb([lightness, a, b]: readonly [number, number, number]): number {
  const l = Math.trunc((lightness + rounded(25974 * a) + rounded(14143 * b)) ** 3 / (K * K));
  const m = Math.trunc((lightness + rounded(-6918 * a) + rounded(-4185 * b)) ** 3 / (K * K));
  const s = Math.trunc((lightness + rounded(-5864 * a) + rounded(-84638 * b)) ** 3 / (K * K));
  const r = srgb(Math.trunc((267169 * l - 216771 * m + 15137 * s + 32767) / K));
  const g = srgb(Math.trunc((-83127 * l + 171030 * m - 22368 * s + 32767) / K));
  const blue = srgb(Math.trunc((-275 * l - 46099 * m + 111909 * s + 32767) / K));
  return r << 16 | g << 8 | blue;
}
