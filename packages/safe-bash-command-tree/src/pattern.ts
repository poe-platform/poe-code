import { utf8ByteLength } from "safe-bash-byte-engine";
import { UsageError, type WalkBudget } from "./io.js";

type Token = number | "*" | "**" | "**/" | "?" | { readonly negate: boolean; readonly ranges: readonly (readonly [number, number])[] };
export type Pattern = readonly (readonly Token[])[];

export function compile(pattern: string | Uint8Array, budget: WalkBudget): Pattern {
  budget.step(pattern.length + 1);
  budget.step((typeof pattern === "string" ? utf8ByteLength(pattern) : pattern.length) + 1);
  const bytes = typeof pattern === "string" ? new TextEncoder().encode(pattern) : pattern;
  const alternatives: Token[][] = [[]];
  let tokens = alternatives[0]!;
  for (let index = 0; index < bytes.length; index++) {
    budget.step();
    const byte = bytes[index]!;
    if (byte === 124) { tokens = []; alternatives.push(tokens); }
    else if (byte === 42) {
      if (bytes[index + 1] === 42) {
        index++;
        if (bytes[index + 1] === 47 && index + 2 < bytes.length && bytes[index + 2] !== 124) { tokens.push("**/"); index++; }
        else tokens.push("**");
      } else tokens.push("*");
    }
    else if (byte === 63) tokens.push("?");
    else if (byte === 92) {
      if (++index === bytes.length) throw new UsageError("trailing backslash in pattern");
      tokens.push(bytes[index]!);
    } else if (byte === 91) {
      index++;
      const negate = bytes[index] === 94;
      if (negate) index++;
      const ranges: [number, number][] = [];
      while (index < bytes.length && (bytes[index] !== 93 || ranges.length === 0)) {
        budget.step();
        const start = bytes[index++]!;
        let end = start;
        if (bytes[index] === 45 && bytes[index + 1] !== 93 && index + 1 < bytes.length) {
          end = bytes[index + 1]!; index += 2;
        }
        if (end < start) throw new UsageError("descending range in pattern");
        ranges.push([start, end]);
      }
      if (bytes[index] !== 93 || ranges.length === 0) throw new UsageError("unclosed or empty bracket pattern");
      tokens.push({ negate, ranges });
    } else tokens.push(byte);
  }
  return alternatives;
}

export function matches(pattern: Pattern, name: Uint8Array, budget: WalkBudget, directory = false, ignoreCase = false, scope: "path" | "basename" = "path"): boolean {
  const fold = (byte: number): number => ignoreCase && byte >= 65 && byte <= 90 ? byte + 32 : byte;
  alternatives: for (const alternative of pattern) {
    const directoryOnly = alternative.at(-1) === 47;
    if (directoryOnly && !directory) continue;
    const tokens = directoryOnly ? alternative.slice(0, -1) : alternative;
    budget.step();
    if (!tokens.length) {
      if (!name.length) return true;
      continue;
    }
    budget.step(name.length + 1);
    let previous = new Uint8Array(name.length + 1);
    previous[0] = 1;
    for (const token of tokens) {
      budget.step(2 * (name.length + 1));
      // CLI basename filters require the slash; only path rules may omit **/.
      if (scope === "basename" && token === "**/") continue alternatives;
      const next = new Uint8Array(name.length + 1);
      if (token === "*" || token === "**" || token === "**/") next[0] = previous[0]!;
      let reachable = previous[0]!;
      for (let index = 1; index <= name.length; index++) {
        const byte = fold(name[index - 1]!);
        if (token === "**/") {
          next[index] = previous[index]! || (byte === 47 ? reachable : 0);
          reachable ||= previous[index]!;
        } else if (token === "*" || token === "**") next[index] = previous[index]! || (token === "**" || byte !== 47 ? next[index - 1]! : 0);
        else if (previous[index - 1]) {
          if (typeof token === "object") {
            budget.step(token.ranges.length);
            const contained = token.ranges.some(([start, end]) => byte >= fold(start) && byte <= fold(end));
            next[index] = Number(contained !== token.negate);
          } else next[index] = Number(token === "?" || fold(token) === byte);
        }
      }
      previous = next;
    }
    if (previous[name.length]) return true;
  }
  return false;
}
