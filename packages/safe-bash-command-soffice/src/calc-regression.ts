/** ODF scatter trendlines, calculated from live series values rather than cached labels. */
export function calcRegression(domain: number[], values: number[], properties: Record<string, string>, tick: (amount?: number) => void): {
  points: { x: number; y: number }[]; coefficients?: number[]; rSquared?: number;
} {
  tick();
  const type = properties["regression-type"];
  if (!["linear", "polynomial", "moving-average"].includes(type ?? "")) throw new Error("Unsupported Calc regression type");
  const number = (name: string, fallback: number) => {
    const value = Number(properties[name] ?? fallback);
    if (!Number.isFinite(value)) throw new Error("Invalid Calc regression parameter");
    return value;
  };
  if (domain.length !== values.length || !values.length) throw new Error("Invalid Calc regression data");
  let minimum = Infinity, maximum = -Infinity, magnitude = 1;
  for (const [i, x] of domain.entries()) {
    tick();
    if (!Number.isFinite(x) || !Number.isFinite(values[i])) throw new Error("Invalid Calc regression data");
    minimum = Math.min(minimum, x); maximum = Math.max(maximum, x); magnitude = Math.max(magnitude, Math.abs(x));
  }
  if (type === "moving-average") {
    const period = number("regression-period", 2);
    if (!Number.isInteger(period) || period < 2 || period > values.length) throw new Error("Invalid Calc regression period");
    const points: { x: number; y: number }[] = [];
    let sum = 0;
    for (let i = 0; i < values.length; i++) {
      tick(); sum += values[i]!;
      if (i >= period) sum -= values[i - period]!;
      if (!Number.isFinite(sum)) throw new Error("Invalid Calc regression average");
      if (i >= period - 1) points.push({ x: domain[i]!, y: sum / period });
    }
    return { points };
  }
  const degree = type === "linear" ? 1 : number("regression-max-degree", 2);
  const forced = properties["regression-force-intercept"] === "true", intercept = forced ? number("regression-intercept-value", 0) : 0;
  const columns = degree + (forced ? 0 : 1);
  if (!Number.isInteger(degree) || degree < 1 || columns > values.length) throw new Error("Invalid Calc regression degree");
  tick(values.length * columns);
  // Householder QR avoids squaring the condition number as normal equations do.
  // Scale X before building powers so ordinary large numeric domains stay usable.
  const matrix = domain.map(x => Array.from({ length: columns }, (_, j) => (x / magnitude) ** (j + (forced ? 1 : 0))));
  const target = values.map(y => y - intercept);
  for (let k = 0; k < columns; k++) {
    let norm = 0;
    for (let i = k; i < matrix.length; i++) { tick(); norm = Math.hypot(norm, matrix[i]![k]!); }
    if (!(norm > Number.EPSILON * values.length)) throw new Error("Singular Calc regression data");
    const vector = matrix.slice(k).map(row => row[k]! / norm);
    vector[0]! += vector[0]! < 0 ? -1 : 1;
    let divisor = 0;
    for (const value of vector) { tick(); divisor += value * value; }
    for (let j = k; j <= columns; j++) {
      let product = 0;
      for (let i = 0; i < vector.length; i++) { tick(); product += vector[i]! * (j === columns ? target[k + i]! : matrix[k + i]![j]!); }
      for (let i = 0; i < vector.length; i++) {
        tick(); const adjustment = 2 * product / divisor * vector[i]!;
        if (j === columns) target[k + i]! -= adjustment;
        else matrix[k + i]![j]! -= adjustment;
      }
    }
  }
  const scaled = Array<number>(columns).fill(0);
  for (let i = columns - 1; i >= 0; i--) {
    let value = target[i]!;
    for (let j = i + 1; j < columns; j++) { tick(); value -= matrix[i]![j]! * scaled[j]!; }
    scaled[i] = value / matrix[i]![i]!;
  }
  if (forced) scaled.unshift(intercept);
  const coefficients = scaled.map((value, i) => value / magnitude ** i);
  if (coefficients.some(value => !Number.isFinite(value))) throw new Error("Invalid Calc regression coefficients");
  const evaluate = (x: number) => {
    let value = 0;
    for (let i = scaled.length - 1; i >= 0; i--) { tick(); value = value * (x / magnitude) + scaled[i]!; }
    if (!Number.isFinite(value)) throw new Error("Invalid Calc regression curve");
    return value;
  };
  let mean = 0;
  for (const value of values) { tick(); mean += value / values.length; }
  let error = 0, total = 0, predicted = 0;
  for (const [i, value] of values.entries()) {
    tick(); const fitted = evaluate(domain[i]!);
    error += (value - fitted) ** 2; total += (value - mean) ** 2; predicted += (fitted - intercept) ** 2;
  }
  // Calc uses variance about the forced intercept for constrained regressions.
  const rSquared = Math.max(0, forced ? predicted / (error + predicted || 1) : total ? 1 - error / total : 0);
  const start = minimum - number("regression-extrapolate-backward", 0), end = maximum + number("regression-extrapolate-forward", 0);
  if (!(end > start) || !Number.isFinite(rSquared)) throw new Error("Invalid Calc regression range");
  const points = Array.from({ length: type === "linear" ? 2 : 129 }, (_, i) => {
    const x = start + (end - start) * i / (type === "linear" ? 1 : 128);
    return { x, y: evaluate(x) };
  });
  return { points, coefficients, rSquared };
}
