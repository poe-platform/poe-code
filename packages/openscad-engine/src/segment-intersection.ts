import type { Vec2 } from "./mesh.js";

/** Exact dyadic determinants avoid cancellation at nearly parallel crossings.
 * Only the final parameters are rounded back to doubles. */
export function exactIntersection(a: Vec2, b: Vec2, c: Vec2, d: Vec2): [number, number] | undefined {
  const view = new DataView(new ArrayBuffer(8));
  const values = [...a, ...b, ...c, ...d].map(value => {
    view.setFloat64(0, value);
    const bits = view.getBigUint64(0), field = Number((bits >> 52n) & 2047n);
    const mantissa = (bits & ((1n << 52n) - 1n)) | (field ? 1n << 52n : 0n);
    return { mantissa: bits >> 63n ? -mantissa : mantissa, exponent: field ? field - 1075 : -1074 };
  });
  const exponent = Math.min(...values.filter(value => value.mantissa !== 0n).map(value => value.exponent));
  if (!Number.isFinite(exponent)) return undefined;
  const coordinates = values.map(value => value.mantissa === 0n ? 0n : value.mantissa << BigInt(value.exponent - exponent));
  const ux = coordinates[2]! - coordinates[0]!, uy = coordinates[3]! - coordinates[1]!;
  const vx = coordinates[6]! - coordinates[4]!, vy = coordinates[7]! - coordinates[5]!;
  const wx = coordinates[4]! - coordinates[0]!, wy = coordinates[5]! - coordinates[1]!;
  const denominator = ux * vy - uy * vx;
  if (denominator === 0n) return undefined;
  const quotient = (numerator: bigint): number => {
    const negative = (numerator < 0n) !== (denominator < 0n);
    const a = numerator < 0n ? -numerator : numerator, b = denominator < 0n ? -denominator : denominator;
    if (a === 0n) return 0;
    const aShift = Math.max(0, a.toString(2).length - 53), bShift = Math.max(0, b.toString(2).length - 53);
    return (negative ? -1 : 1) * Number(a >> BigInt(aShift)) / Number(b >> BigInt(bShift)) * 2 ** (aShift - bShift);
  };
  return [quotient(wx * vy - wy * vx), quotient(wx * uy - wy * ux)];
}
