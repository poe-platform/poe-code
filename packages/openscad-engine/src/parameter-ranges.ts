import { formatValue, type ScadValue } from "./values.js";

/** Optional range warnings do not coerce or rewrite scene parameters. Type
 * validation remains with geometry construction, including partial vectors. */
export function checkParameterRanges(operation: string, parameters: Readonly<Record<string, ScadValue>>, warn: (message: string) => void): void {
  function radius(radiusName: string, diameterName: string, allowZero: boolean): string | undefined {
    const name = typeof parameters[diameterName] === "number" ? diameterName : typeof parameters[radiusName] === "number" ? radiusName : undefined;
    if (name === undefined) return undefined;
    const value = parameters[name] as number;
    const problem = !Number.isFinite(value) ? "cannot be infinite or nan" : value < 0 || !allowZero && value === 0
      ? allowZero ? "cannot be negative" : "must be greater than zero" : undefined;
    if (problem) warn(`${operation}(..., ${name}=${formatValue(value)}) argument ${problem}`);
    return name;
  }
  if (operation === "cube" || operation === "square") {
    const size = parameters.size;
    const invalid = typeof size === "number" ? !Number.isFinite(size) || size <= 0
      : Array.isArray(size) && size.length === (operation === "cube" ? 3 : 2) && size.every(value => typeof value === "number")
        && size.some(value => typeof value === "number" && (!Number.isFinite(value) || value <= 0));
    if (invalid) warn(`${operation}(size=${formatValue(size)}, ...)`);
  } else if (operation === "sphere" || operation === "circle") radius("r", "d", false);
  else if (operation === "cylinder") {
    const common = radius("r", "d", false), bottom = radius("r1", "d1", true), top = radius("r2", "d2", true);
    if (common === undefined && bottom && top && parameters[bottom] === 0 && parameters[top] === 0)
      warn(`cylinder(${bottom}=0, ${top}=0, ...): cannot both be zero`);
    const height = parameters.h;
    if (typeof height === "number" && (!Number.isFinite(height) || height <= 0)) warn(`cylinder(h=${formatValue(height)}, ...)`);
  } else if (operation === "scale") {
    const value = parameters.v;
    let invalid = typeof value === "number" && (!Number.isFinite(value) || value === 0);
    if (Array.isArray(value) && (value.length === 2 || value.length === 3)) for (const component of value) {
      if (typeof component !== "number") break;
      invalid ||= !Number.isFinite(component) || component === 0;
    }
    if (invalid) warn(`scale(${formatValue(value)})`);
  }
}
