import { compare, formatValue, rangeValues, valueType, type ScadValue } from "./values.js";
import { sinDegrees, cosDegrees, tanDegrees, asinDegrees, acosDegrees, atanDegrees, inverseDegrees, fragments, power } from "./math.js";
import { randomNumbers } from "./random.js";

export interface Builtin {
  parameters: readonly string[];
  variadic?: boolean;
  evaluate: (args: ScadValue[], allocate: (count: number) => void, warn: (message: string) => void, names?: readonly (string | undefined)[]) => ScadValue | Generator<void | Promise<void>, ScadValue>;
}

const numericMath: Readonly<Record<string, (...values: number[]) => number>> = {
  abs: Math.abs, sign: value => value < 0 ? -1 : value > 0 ? 1 : 0, floor: Math.floor, ceil: Math.ceil,
  round: value => {
    const integral = Math.trunc(value);
    return Math.abs(value - integral) >= 0.5 ? integral + Math.sign(value) : integral;
  },
  sqrt: Math.sqrt, exp: Math.exp, ln: Math.log,
  sin: sinDegrees, cos: cosDegrees, tan: tanDegrees,
  asin: asinDegrees, acos: acosDegrees, atan: atanDegrees,
  pow: power, atan2: (y, x) => inverseDegrees(Math.atan2(y, x))
};

export const builtins: Readonly<Record<string, Builtin>> = {
  object: { parameters: [], variadic: true, evaluate: (args, allocate, _warn, names = []) => {
    const members = new Map<string, ScadValue>();
    for (let i = 0; i < args.length; i++) {
      const name = names[i], value = args[i];
      if (name !== undefined) { allocate(1); members.set(name, value); }
      else if (value && typeof value === "object" && !Array.isArray(value) && value.kind === "object") {
        allocate(value.members.size);
        for (const [key, item] of value.members) members.set(key, item);
      } else if (Array.isArray(value)) {
        for (const entry of value) {
          if (!Array.isArray(entry) || (entry.length !== 1 && entry.length !== 2) || typeof entry[0] !== "string") return undefined;
          allocate(1);
          if (entry.length === 1) members.delete(entry[0]); else members.set(entry[0], entry[1]);
        }
      } else return undefined;
    }
    return { kind: "object", members };
  } },
  has_key: { parameters: [], variadic: true, evaluate: args => {
    const [object, key] = args;
    return args.length === 2 && object && typeof object === "object" && !Array.isArray(object) && object.kind === "object" && typeof key === "string" ? object.members.has(key) : undefined;
  } },
  rands: { parameters: [], variadic: true, evaluate: (args, allocate, warn) => {
    if (args.length < 3 || args.length > 4) { warn(`rands() number of parameters does not match: expected 3 or 4, found ${args.length}`); return undefined; }
    for (let index = 0; index < args.length; index++) {
      const value = args[index];
      if (typeof value !== "number") { warn(`rands() parameter could not be converted: argument ${index}: expected number, found ${valueType(value)} (${formatValue(value)})`); return undefined; }
    }
    let [min, max, count] = args as [number, number, number];
    const seed = args[3];
    min = Number.isFinite(min) ? min : -Number.MAX_VALUE / 2;
    max = Number.isFinite(max) ? max : Number.MAX_VALUE / 2;
    count = Number.isFinite(count) ? Math.abs(Math.trunc(count)) : 1;
    allocate(count);
    return randomNumbers(Math.min(min, max), Math.max(min, max), count, typeof seed === "number" ? seed : Math.floor(Math.random() * 2147483647));
  } },
  ...Object.fromEntries(Object.entries(numericMath).map(([name, operation]) => [name, {
    parameters: [], variadic: true, evaluate: (args: ScadValue[], _allocate: (count: number) => void, warn: (message: string) => void) => {
      if (args.length !== operation.length) { warn(`${name}() number of parameters does not match: expected ${operation.length}, found ${args.length}`); return undefined; }
      for (let index = 0; index < args.length; index++) {
        const value = args[index];
        if (typeof value !== "number") { warn(`${name}() parameter could not be converted: argument ${index}: expected number, found ${valueType(value)} (${formatValue(value)})`); return undefined; }
      }
      return operation(...args as number[]);
    }
  }])),
  log: { parameters: [], variadic: true, evaluate: (args, _allocate, warn) => {
    if (args.length !== 1 && args.length !== 2) { warn(`log() number of parameters does not match: expected 2, found ${args.length}`); return undefined; }
    for (let index = 0; index < args.length; index++) {
      const value = args[index];
      if (typeof value !== "number") { warn(`log() parameter could not be converted: argument ${index}: expected number, found ${valueType(value)} (${formatValue(value)})`); return undefined; }
    }
    const [x, y] = args as number[];
    return args.length === 1 ? Math.log(x!) / Math.log(10) : Math.log(y!) / Math.log(x!);
  } },
  fragments: { parameters: ["r", "d", "$fn", "$fa", "$fs"], evaluate: ([r = 1, d, fn = 0, fa = 12, fs = 2]) => {
    const radius = typeof d === "number" ? d / 2 : r;
    return typeof radius === "number" && typeof fn === "number" && typeof fa === "number" && typeof fs === "number" ? fragments(radius, fn, fa, fs) : undefined;
  } },
  len: { parameters: [], variadic: true, evaluate: (args, _allocate, warn) => {
    if (args.length !== 1) { warn(`len() number of parameters does not match: expected 1, found ${args.length}`); return undefined; }
    const value = args[0];
    if (typeof value === "string") return [...value].length;
    if (Array.isArray(value)) return value.length;
    if (value && typeof value === "object" && value.kind === "object") return value.members.size;
    warn(`len() parameter could not be converted: argument 0: expected string, found ${valueType(value)} (${formatValue(value)})`);
    return undefined;
  } },
  str: { parameters: [], variadic: true, evaluate: (args, allocate) => args.map(value => formatValue(value, false, text => allocate(text.length))).join("") },
  chr: { parameters: [], variadic: true, *evaluate(args, allocate) {
    allocate(args.length);
    const pending = args.slice().reverse(), result: string[] = [];
    let steps = 0;
    const append = (value: number): void => {
      const code = Math.trunc(value);
      if (code < 1 || value > 0x10ffff || code >= 0xd800 && code <= 0xdfff || !Number.isFinite(code)) return;
      const character = String.fromCodePoint(code);
      allocate(character.length); result.push(character);
    };
    while (pending.length) {
      if (++steps % 4096 === 0) yield;
      const value = pending.pop();
      if (Array.isArray(value)) {
        allocate(value.length);
        for (let i = value.length - 1; i >= 0; i--) pending.push(value[i]);
      } else if (value && typeof value === "object" && value.kind === "range") {
        for (const code of rangeValues(value)) {
          if (++steps % 4096 === 0) yield;
          allocate(1); append(code);
        }
      } else if (typeof value === "number") append(value);
    }
    return result.join("");
  } },
  ord: { parameters: [], variadic: true, evaluate: (args, _allocate, warn) => {
    if (args.length !== 1) { warn(`ord() number of parameters does not match: expected 1, found ${args.length}`); return undefined; }
    const value = args[0];
    if (typeof value !== "string") { warn(`ord() parameter could not be converted: argument 0: expected string, found ${valueType(value)} (${formatValue(value)})`); return undefined; }
    return value.codePointAt(0);
  } },
  concat: { parameters: [], variadic: true, evaluate: (args, allocate) => {
    const count = args.reduce<number>((sum, value) => sum + (Array.isArray(value) ? value.length : 1), 0); allocate(count);
    return args.flatMap(value => Array.isArray(value) ? value : [value]);
  } },
  ...Object.fromEntries(["min", "max"].map(name => [name, {
    parameters: [], variadic: true, evaluate: (args: ScadValue[], _allocate: (count: number) => void, warn: (message: string) => void) => {
      const vector = args.length === 1 && Array.isArray(args[0]), values = vector ? args[0] as ScadValue[] : args;
      if (!values.length) { warn(`${name}() number of parameters does not match: expected at least 1${vector ? " vector element" : ""}, found 0`); return undefined; }
      for (let index = 0; index < values.length; index++) {
        const value = values[index];
        if (typeof value !== "number") { warn(`${name}() parameter could not be converted: ${vector ? "vector element" : "argument"} ${index}: expected number, found ${valueType(value)} (${formatValue(value)})`); return undefined; }
      }
      return values.reduce<ScadValue>((best, item) => best === undefined || (name === "min" ? (compare(item, best) ?? 0) < 0 : (compare(item, best) ?? 0) > 0) ? item : best, undefined);
    }
  }])),
  norm: { parameters: [], variadic: true, evaluate: (args, _allocate, warn) => {
    if (args.length !== 1) { warn(`norm() number of parameters does not match: expected 1, found ${args.length}`); return undefined; }
    const value = args[0];
    if (!Array.isArray(value)) { warn(`norm() parameter could not be converted: argument 0: expected vector, found ${valueType(value)} (${formatValue(value)})`); return undefined; }
    if (!value.every(item => typeof item === "number")) { warn("Incorrect arguments to norm()"); return undefined; }
    return Math.sqrt(value.reduce((sum, item) => sum + item * item, 0));
  } },
  cross: { parameters: [], variadic: true, evaluate: (args, allocate, warn) => {
    if (args.length !== 2) { warn(`cross() number of parameters does not match: expected 2, found ${args.length}`); return undefined; }
    const [a, b] = args;
    if (!Array.isArray(a)) { warn(`cross() parameter could not be converted: argument 0: expected vector, found ${valueType(a)} (${formatValue(a)})`); return undefined; }
    if (!Array.isArray(b)) { warn(`cross() parameter could not be converted: argument 1: expected vector, found ${valueType(b)} (${formatValue(b)})`); return undefined; }
    if (a.length !== b.length || a.length !== 2 && a.length !== 3) { warn("Invalid vector size of parameter for cross()"); return undefined; }
    if (a.length === 2) {
      // Native planar cross products use zero for nonnumeric coordinates;
      // solid vectors instead require three finite numeric coordinates.
      const ax = typeof a[0] === "number" ? a[0] : 0, ay = typeof a[1] === "number" ? a[1] : 0;
      const bx = typeof b[0] === "number" ? b[0] : 0, by = typeof b[1] === "number" ? b[1] : 0;
      return ax * by - ay * bx;
    }
    if (!a.every((v): v is number => typeof v === "number" && Number.isFinite(v)) || !b.every((v): v is number => typeof v === "number" && Number.isFinite(v))) { warn("Invalid value in parameter vector for cross()"); return undefined; }
    allocate(3); return [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
  } },
  ...Object.fromEntries(["undef", "bool", "num", "string", "list", "function", "object"].map(type => [`is_${type}`, {
    parameters: [], variadic: true, evaluate: (args: ScadValue[], _allocate: (count: number) => void, warn: (message: string) => void) => {
      if (args.length !== 1) { warn(`is_${type}() number of parameters does not match: expected 1, found ${args.length}`); return undefined; }
      const value = args[0];
      const actual = valueType(value);
      return type === "undef" ? value === undefined : type === "num" ? typeof value === "number" && !Number.isNaN(value)
        : type === "list" ? Array.isArray(value) : type === "function" ? actual === "function" || actual === "builtin" : actual === type;
    }
  }])),
  is_nan: { parameters: ["x"], evaluate: ([value]) => typeof value === "number" && Number.isNaN(value) },
  lookup: { parameters: [], variadic: true, evaluate: (args, _allocate, warn) => {
    if (args.length !== 2) { warn(`lookup() number of parameters does not match: expected 2, found ${args.length}`); return undefined; }
    const [key, table] = args;
    if (typeof key !== "number") { warn(`lookup() parameter could not be converted: argument 0: expected number, found ${valueType(key)} (${formatValue(key)})`); return undefined; }
    if (!Array.isArray(table)) { warn(`lookup() parameter could not be converted: argument 1: expected vector, found ${valueType(table)} (${formatValue(table)})`); return undefined; }
    if (!Number.isFinite(key)) { warn(`lookup(${formatValue(key)}, ...) first argument is not a number`); return undefined; }
    const first = table[0];
    if (!Array.isArray(first) || first.length !== 2 || typeof first[0] !== "number" || typeof first[1] !== "number") return undefined;
    let lower = first[0], upper = lower, lowerValue = first[1], upperValue = lowerValue;
    for (const row of table) {
      if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== "number" || typeof row[1] !== "number") continue;
      const [position, value] = row;
      if ((position <= key && position > lower) || (position < lower && lower > key)) { lower = position; lowerValue = value; }
      if ((position >= key && position < upper) || (position > upper && upper < key)) { upper = position; upperValue = value; }
    }
    if (lower === upper) return lowerValue;
    const ratio = (key - lower) / (upper - lower);
    return lowerValue * (1 - ratio) + upperValue * ratio;
  } },
  version: { parameters: [], variadic: true, evaluate: () => [2026, 11] },
  version_num: { parameters: [], variadic: true, evaluate: args => {
    const value = args.length ? args[0] : [2026, 11];
    return Array.isArray(value) && (value.length === 2 || value.length === 3) && value.every(item => typeof item === "number") ? value[0]! * 10000 + value[1]! * 100 + (value[2] ?? 0) : undefined;
  } }
};
