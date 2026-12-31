import type { Builtin } from "./builtins.js";
import { equal, formatValue, type ScadValue } from "./values.js";

function* matches(a: ScadValue, b: ScadValue, step: () => boolean): Generator<void, boolean> {
  if (step()) yield;
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!(yield* matches(a[i], b[i], step))) return false;
    return true;
  }
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b) && a.kind === "object" && b.kind === "object") {
    if (a.members.size !== b.members.size) return false;
    for (const [key, value] of a.members) if (!b.members.has(key) || !(yield* matches(value, b.members.get(key), step))) return false;
    return true;
  }
  return equal(a, b);
}

export function searchBuiltin(step: () => boolean, warn: (message: string) => void): Builtin {
  return {
    parameters: [], variadic: true,
    *evaluate(args, allocate) {
      if (args.length < 2 || args.length > 4) return undefined;
      const [needle, haystack, maximum, column] = args;
      if (typeof needle !== "number" && typeof needle !== "string" && !Array.isArray(needle)) return undefined;
      // OpenSCAD converts these optional arguments to unsigned 32-bit values;
      // an explicit undef is zero, unlike an omitted return count (one).
      const limit = 2 in args ? typeof maximum === "number" ? maximum >>> 0 : 0 : 1;
      const index = typeof column === "number" ? column >>> 0 : 0;
      const characters = typeof needle === "string";
      const source: ScadValue[] = [];
      if (characters && typeof haystack === "string") {
        for (const character of haystack) { if (step()) yield; allocate(1); source.push(character); }
      }
      const table = Array.isArray(haystack) ? haystack : source;
      const needles = typeof needle === "number" ? [needle] : needle;
      const result: ScadValue[] = [];
      for (const sought of needles) {
        if (step()) yield;
        const found: number[] = [];
        for (let i = 0; i < table.length; i++) {
          if (step()) yield;
          const row = table[i]; let match: boolean;
          if (characters && Array.isArray(haystack)) {
            if (!Array.isArray(row) || index >= row.length) {
              warn(`Invalid entry in search vector at index ${i}, required number of values in the entry: ${index + 1}. Invalid entry: ${formatValue(row, true, text => allocate(text.length))}`);
              return [];
            }
            const value = row[index];
            match = typeof value === "string" && value.codePointAt(0) === (sought as string).codePointAt(0);
          } else {
            match = (characters || index === 0) && (yield* matches(sought, row, step));
            if (!match && Array.isArray(row) && index < row.length) match = yield* matches(sought, row[index], step);
          }
          if (match) {
            allocate(1); found.push(i);
            if (limit && found.length >= limit) break;
          }
        }
        if (typeof needle === "number") return found;
        // String searches omit missing characters only in first-match mode;
        // vector searches always retain a slot for each requested value.
        if (limit === 1 && characters && !found.length) continue;
        allocate(1); result.push(limit === 1 && found.length ? found[0] : found);
      }
      return result;
    }
  };
}
