import { binary, compare, equal, formatValue, valueType, type ScadValue } from "./values.js";
import { sinDegrees, cosDegrees, tanDegrees, inverseDegrees, fragments } from "./math.js";
import { randomNumbers } from "./random.js";

export interface Builtin {
  parameters: readonly string[];
  variadic?: boolean;
  evaluate: (args: ScadValue[], allocate: (count: number) => void, names?: readonly (string | undefined)[]) => ScadValue | Generator<void, ScadValue>;
}

const unaryMath: Readonly<Record<string, (value: number) => number>> = {
  abs: Math.abs, sign: Math.sign, floor: Math.floor, ceil: Math.ceil, round: value => Math.sign(value) * Math.floor(Math.abs(value) + 0.5),
  sqrt: Math.sqrt, exp: Math.exp, ln: Math.log,
  sin: sinDegrees, cos: cosDegrees, tan: tanDegrees,
  asin: value => inverseDegrees(Math.asin(value)), acos: value => inverseDegrees(Math.acos(value)), atan: value => inverseDegrees(Math.atan(value))
};

export const builtins: Readonly<Record<string, Builtin>> = {
  object: { parameters: [], variadic: true, evaluate: (args, allocate, names = []) => {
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
  has_key: { parameters: ["object", "key"], evaluate: ([object, key]) => object && typeof object === "object" && !Array.isArray(object) && object.kind === "object" && typeof key === "string" ? object.members.has(key) : undefined },
  rands: { parameters: ["min_value", "max_value", "value_count", "seed_value"], evaluate: (args, allocate) => {
    let [min, max, count] = args;
    const seed = args[3];
    if (typeof min !== "number" || typeof max !== "number" || typeof count !== "number" || (3 in args && typeof seed !== "number")) return undefined;
    min = Number.isFinite(min) ? min : -Number.MAX_VALUE / 2;
    max = Number.isFinite(max) ? max : Number.MAX_VALUE / 2;
    count = Number.isFinite(count) ? Math.abs(Math.trunc(count)) : 1;
    allocate(count);
    return randomNumbers(Math.min(min, max), Math.max(min, max), count, typeof seed === "number" ? seed : Math.floor(Math.random() * 2147483647));
  } },
  ...Object.fromEntries(Object.entries(unaryMath).map(([name, operation]) => [name, {
    parameters: ["x"], evaluate: ([value]: ScadValue[]) => typeof value === "number" ? operation(value) : undefined
  }])),
  pow: { parameters: ["x", "y"], evaluate: ([x, y]) => typeof x === "number" && typeof y === "number" ? x ** y : undefined },
  atan2: { parameters: ["y", "x"], evaluate: ([y, x]) => typeof x === "number" && typeof y === "number" ? inverseDegrees(Math.atan2(y, x)) : undefined },
  log: { parameters: ["x", "y"], evaluate: ([x, y]) => typeof x === "number" ? y === undefined ? Math.log(x) / Math.log(10) : typeof y === "number" ? Math.log(y) / Math.log(x) : undefined : undefined },
  fragments: { parameters: ["r", "d", "$fn", "$fa", "$fs"], evaluate: ([r = 1, d, fn = 0, fa = 12, fs = 2]) => {
    const radius = typeof d === "number" ? d / 2 : r;
    return typeof radius === "number" && typeof fn === "number" && typeof fa === "number" && typeof fs === "number" ? fragments(radius, fn, fa, fs) : undefined;
  } },
  len: { parameters: ["v"], evaluate: ([value]) => typeof value === "string" ? [...value].length : Array.isArray(value) ? value.length : value && typeof value === "object" && value.kind === "object" ? value.members.size : undefined },
  str: { parameters: [], variadic: true, evaluate: (args, allocate) => args.map(value => formatValue(value, false, text => allocate(text.length))).join("") },
  chr: { parameters: ["x"], evaluate: ([value]) => {
    const values = Array.isArray(value) ? value : [value];
    return values.map(item => typeof item === "number" && item >= 1 && item <= 0x10ffff ? String.fromCodePoint(Math.trunc(item)) : "").join("");
  } },
  ord: { parameters: ["s"], evaluate: ([value]) => typeof value === "string" ? value.codePointAt(0) : undefined },
  concat: { parameters: [], variadic: true, evaluate: (args, allocate) => {
    const count = args.reduce<number>((sum, value) => sum + (Array.isArray(value) ? value.length : 1), 0); allocate(count);
    return args.flatMap(value => Array.isArray(value) ? value : [value]);
  } },
  min: { parameters: [], variadic: true, evaluate: args => {
    const values = args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
    if (!values.every(value => typeof value === "number")) return undefined;
    return values.reduce<ScadValue>((best, item) => best === undefined || (compare(item, best) ?? 0) < 0 ? item : best, undefined);
  } },
  max: { parameters: [], variadic: true, evaluate: args => {
    const values = args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
    if (!values.every(value => typeof value === "number")) return undefined;
    return values.reduce<ScadValue>((best, item) => best === undefined || (compare(item, best) ?? 0) > 0 ? item : best, undefined);
  } },
  norm: { parameters: ["v"], evaluate: ([value]) => Array.isArray(value) && value.every(item => typeof item === "number") ? value.reduce((norm, item) => Math.hypot(norm, item), 0) : undefined },
  cross: { parameters: ["a", "b"], evaluate: ([a, b], allocate) => {
    if (!Array.isArray(a) || !Array.isArray(b) || !a.every((v): v is number => typeof v === "number" && Number.isFinite(v)) || !b.every((v): v is number => typeof v === "number" && Number.isFinite(v)) || a.length !== b.length) return undefined;
    if (a.length === 2) return a[0]! * b[1]! - a[1]! * b[0]!;
    if (a.length !== 3) return undefined;
    allocate(3); return [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
  } },
  ...Object.fromEntries(["undef", "bool", "num", "string", "list", "function", "object"].map(type => [`is_${type}`, {
    parameters: ["v"], evaluate: ([value]: ScadValue[]) => {
      const actual = valueType(value);
      return type === "undef" ? value === undefined : type === "num" ? typeof value === "number" && !Number.isNaN(value)
        : type === "list" ? Array.isArray(value) : type === "function" ? actual === "function" || actual === "builtin" : actual === type;
    }
  }])),
  is_nan: { parameters: ["x"], evaluate: ([value]) => typeof value === "number" && Number.isNaN(value) },
  lookup: { parameters: ["key", "table"], evaluate: ([key, table], allocate) => {
    if (typeof key !== "number" || !Array.isArray(table) || !table.every(row => Array.isArray(row) && row.length >= 2 && typeof row[0] === "number")) return undefined;
    const rows = table as [number, ScadValue][];
    let lower: [number, ScadValue] | undefined, upper: [number, ScadValue] | undefined;
    for (const row of rows) {
      if (row[0] <= key && (!lower || row[0] > lower[0])) lower = row;
      if (row[0] >= key && (!upper || row[0] < upper[0])) upper = row;
    }
    if (!lower) return upper?.[1];
    if (!upper || lower[0] === upper[0]) return lower[1];
    const ratio = (key - lower[0]) / (upper[0] - lower[0]);
    return binary("+", binary("*", lower[1], 1 - ratio, allocate), binary("*", upper[1], ratio, allocate), allocate);
  } },
  search: { parameters: ["match_value", "string_or_vector", "num_returns_per_match", "index_col_num"], evaluate: ([needle, haystack, maximum = 1, column = 0], allocate) => {
    const source = typeof haystack === "string" ? [...haystack] : Array.isArray(haystack) ? haystack : [];
    const needles = typeof needle === "string" ? [...needle] : Array.isArray(needle) ? needle : [needle];
    const result: ScadValue[] = [];
    for (const sought of needles) {
      const matches: number[] = [];
      for (let i = 0; i < source.length; i++) {
        const item = source[i];
        if (equal(sought, item) || equal(sought, Array.isArray(item) && typeof column === "number" ? item[column] : item)) {
          allocate(1); matches.push(i);
          if (typeof maximum === "number" && maximum > 0 && matches.length >= maximum) break;
        }
      }
      if (typeof needle === "number") return matches;
      allocate(1); result.push(maximum === 1 && matches.length ? matches[0] : matches);
    }
    return result;
  } },
  version: { parameters: [], evaluate: () => [2026, 11, 0] },
  version_num: { parameters: ["v"], evaluate: ([value = [2026, 11, 0]]) => Array.isArray(value) && value.every(item => typeof item === "number") ? (value[0] ?? 0) * 10000 + (value[1] ?? 0) * 100 + (value[2] ?? 0) : undefined }
};
