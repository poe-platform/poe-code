/** Preserve native real-power identities for indeterminate exponents. */
export function power(base: number, exponent: number): number {
  return base === 1 || base === -1 && Math.abs(exponent) === Infinity ? 1 : base ** exponent;
}

/** Degree arithmetic keeps quadrants and the standard construction angles exact. */
export function sinDegrees(value: number): number {
  let angle = Math.abs(value) % 360;
  let sign = value < 0 || Object.is(value, -0) ? -1 : 1;
  if (angle > 180) { angle -= 180; sign = -sign; }
  if (angle > 90) angle = 180 - angle;
  const result = angle === 0 ? 0 : angle === 30 ? 0.5 : angle === 45 ? Math.sqrt(2) / 2
    : angle === 60 ? Math.sqrt(3) / 2 : angle === 90 ? 1 : Math.sin(angle * Math.PI / 180);
  return sign * result;
}

export function cosDegrees(value: number): number {
  return sinDegrees(90 - Math.abs(value) % 360);
}

export function tanDegrees(value: number): number {
  let angle = Math.abs(value) % 180;
  let sign = value < 0 || Object.is(value, -0) ? -1 : 1;
  if (angle > 90) { angle = 180 - angle; sign = -sign; }
  if (angle === 0) return value !== 0 ? -0 : value;
  if (angle === 90) return sinDegrees(value) < 0 ? -Infinity : Infinity;
  const result = angle === 30 ? Math.sqrt(3) / 3 : angle === 45 ? 1 : angle === 60 ? Math.sqrt(3)
    : Math.tan(angle * Math.PI / 180);
  return sign * result;
}

export function asinDegrees(value: number): number {
  const magnitude = Math.abs(value);
  const angle = magnitude === 0.5 ? 30 : magnitude === Math.SQRT1_2 ? 45 : magnitude === Math.sqrt(3) / 2 ? 60 : Math.asin(magnitude) * 180 / Math.PI;
  return Math.sign(value) * angle;
}

export function acosDegrees(value: number): number {
  const magnitude = Math.abs(value);
  const angle = magnitude === 0.5 ? 60 : magnitude === Math.SQRT1_2 ? 45 : magnitude === Math.sqrt(3) / 2 ? 30 : undefined;
  return angle === undefined ? Math.acos(value) * 180 / Math.PI : value < 0 ? 180 - angle : angle;
}

export function atanDegrees(value: number): number {
  const magnitude = Math.abs(value);
  const angle = magnitude === Math.sqrt(3) / 3 ? 30 : magnitude === Math.sqrt(3) ? 60 : Math.atan(magnitude) * 180 / Math.PI;
  return Math.sign(value) * angle;
}

export function inverseDegrees(radians: number): number {
  const degrees = radians * 180 / Math.PI;
  const integral = Math.round(degrees);
  return Math.abs(degrees - integral) <= 1e-12 ? integral : degrees;
}

export function fragments(radius: number, fn = 0, fa = 12, fs = 2): number {
  if (!Number.isFinite(radius) || radius < 1e-6) return 0;
  if (Number.isNaN(fn) || fn === Infinity) return 3;
  if (fn > 0) return Math.max(3, Math.ceil(fn));
  const angular = 360 / Math.max(0.01, fa), linear = radius * 2 * Math.PI / Math.max(0.01, fs);
  // Native min/max retain their first operand when the comparison is NaN.
  // An invalid angle therefore produces no contour; an invalid segment size
  // leaves the angle limit in control.
  const count = Math.ceil(Math.max(5, linear < angular ? linear : angular));
  return Number.isFinite(count) ? count : 0;
}
