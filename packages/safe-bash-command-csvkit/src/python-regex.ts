import { unicodeName } from "./unicode-names.js";
import { decimalZeroes } from "./unicode-profile.js";
import { CsvkitBlocked } from "./errors.js";
export { CsvkitBlocked } from "./errors.js";

export function pythonWhitespace(char: string): boolean {
  const code = char.codePointAt(0)!;
  return (code >= 9 && code <= 13) || (code >= 28 && code <= 32) || code === 0x85 || code === 0xa0 || code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) || code === 0x2028 || code === 0x2029 || code === 0x202f || code === 0x205f || code === 0x3000;
}

type Flags = { ascii: boolean; insensitive: boolean; dotall: boolean; multiline: boolean; verbose: boolean };
type Node = { kind: "char"; value?: string; test: (char: string) => boolean } | { kind: "anchor"; test: (chars: readonly string[], position: number) => boolean } |
  { kind: "sequence"; nodes: Node[] } | { kind: "alternative"; nodes: Node[] } |
  { kind: "repeat"; node: Node; min: number; max: number; lazy: boolean } |
  { kind: "capture"; node: Node; group: number } | { kind: "atomic"; node: Node } |
  { kind: "conditional"; nodes: [Node, Node]; group: number } |
  { kind: "reference"; group: number; width: number | undefined; flags: Flags } |
  { kind: "assertion"; node: Node; negative: boolean; behind: number | undefined };
type State = { position: number; captures: readonly (readonly [number, number] | undefined)[] };

// CPython re._casefix equivalences supplement simple lowercase for literals/sets.
// Backreferences deliberately use only simple lowercase, as CPython does.
const extraCases = ["iı", "sſ", "µμ", "\u0345ιι", "ΐΐ", "ΰΰ", "βϐ", "εϵ", "θϑ", "κϰ", "πϖ", "ρϱ", "ςσ", "φϕ",
  "вᲀ", "дᲁ", "оᲂ", "сᲃ", "тᲄᲅ", "ъᲆ", "ѣᲇ", "ᲈꙋ", "ṡẛ", "ﬅﬆ"];
const equivalentCases = new Map(extraCases.flatMap(group => [...group].map(char => [char, group] as const)));
// Capitals/titlecase characters not recovered by uppercasing their lowercase form.
const extraCapitals = new Map([..."İǅǈǋǲϴẞᾈᾉᾊᾋᾌᾍᾎᾏᾘᾙᾚᾛᾜᾝᾞᾟᾨᾩᾪᾫᾬᾭᾮᾯᾼῌῼΩKÅ"]
  .map(char => [lower(char, false), char]));
function lower(char: string, ascii: boolean): string {
  return ascii && char.codePointAt(0)! > 127 ? char : char === "İ" ? "i" : char.toLowerCase();
}
function fold(char: string, ascii: boolean): string {
  const value = lower(char, ascii);
  return ascii ? value : equivalentCases.get(value)?.[0] ?? value;
}
function word(char: string, ascii: boolean): boolean {
  // Fixed single-character predicates only; user patterns never reach host RegExp.
  return ascii ? /^[a-zA-Z0-9_]$/.test(char) : /^[\p{L}\p{N}_]$/u.test(char);
}

/** A lookbehind's width is measured in Python code points, including astral characters. */
function fixedWidth(node: Node): number | undefined {
  if (node.kind === "char") return 1;
  if (node.kind === "reference") return node.width;
  if (node.kind === "capture" || node.kind === "atomic") return fixedWidth(node.node);
  if (node.kind === "anchor" || node.kind === "assertion") return 0;
  if (node.kind === "repeat") {
    const width = fixedWidth(node.node);
    return width === 0 ? 0 : width !== undefined && node.min === node.max ? width * node.min : undefined;
  }
  const widths = node.nodes.map(fixedWidth);
  if (widths.some(width => width === undefined)) return undefined;
  if (node.kind === "alternative" || node.kind === "conditional") return widths.every(width => width === widths[0]) ? widths[0] : undefined;
  return (widths as number[]).reduce((sum, width) => sum + width, 0);
}

/** Bounded Python search subset. Unsupported syntax fails explicitly, never uses JS regex semantics. */
export function compilePythonSearch(pattern: string, step: () => void, maxWork: number, retain: (bytes: number) => void): (text: string) => boolean {
  retain(64 + pattern.length * 8);
  const chars = Array.from(pattern);
  let index = 0, groupCount = 0;
  let flags: Flags = { ascii: false, insensitive: false, dotall: false, multiline: false, verbose: false };
  const groups = new Map<number, Node>();
  const referencedGroups = new Set<number>();
  const names = new Map<string, number>();
  let lookbehindGroup: number | undefined;
  const unsupported = (): never => { throw new CsvkitBlocked("Python regex syntax or diagnostic outside qualified subset"); };
  let work = 0;
  const tick = (): void => { step(); if (++work > maxWork) throw new CsvkitBlocked("Python regex work budget exceeded"); };
  function skip(): void {
    while (index < chars.length) {
      if (flags.verbose && " \t\n\r\f\v".includes(chars[index]!)) { tick(); index++; }
      else if (flags.verbose && chars[index] === "#") {
        while (index < chars.length && chars[index] !== "\n") { tick(); index++; }
      } else if (chars[index] === "(" && chars[index + 1] === "?" && chars[index + 2] === "#") {
        tick(); // Empty comments still consume compile work and observe cancellation.
        index += 3;
        while (index < chars.length && chars[index] !== ")") { tick(); index++; }
        if (chars[index++] !== ")") unsupported();
      } else break;
    }
  }
  function readFlags(): { scoped: boolean; flags: Flags } {
    const enabled = new Set<string>(), disabled = new Set<string>();
    while (chars[index] && "aimsux".includes(chars[index]!)) { tick(); enabled.add(chars[index++]!); }
    const removing = chars[index] === "-";
    if (removing) {
      index++;
      while (chars[index] && "imsx".includes(chars[index]!)) { tick(); disabled.add(chars[index++]!); }
      if (!disabled.size) unsupported();
    }
    const scoped = chars[index] === ":";
    if ((!enabled.size && !disabled.size) || (!scoped && (chars[index] !== ")" || removing)) ||
      (enabled.has("a") && enabled.has("u")) || [...enabled].some(flag => disabled.has(flag))) unsupported();
    index++;
    const next = { ...flags };
    if (enabled.has("a")) next.ascii = true;
    if (enabled.has("u")) next.ascii = false;
    for (const [flag, key] of [["i", "insensitive"], ["m", "multiline"], ["s", "dotall"], ["x", "verbose"]] as const) {
      if (enabled.has(flag)) next[key] = true;
      if (disabled.has(flag)) next[key] = false;
    }
    return { scoped, flags: next };
  }
  // Global flag groups may repeat at the start (including verbose whitespace).
  const globalModes = new Set<string>();
  while (true) {
    skip();
    if (chars[index] !== "(" || chars[index + 1] !== "?" || !"aimsux".includes(chars[index + 2] ?? "!")) break;
    const start = index;
    index += 2;
    const parsed = readFlags();
    if (parsed.scoped) { index = start; break; }
    for (const char of chars.slice(start + 2, index - 1)) if (char === "a" || char === "u") globalModes.add(char);
    if (globalModes.size > 1) unsupported();
    flags = parsed.flags;
  }
  const literal = (value: string, mode: Flags): Node => ({ kind: "char", value, test: char =>
    mode.insensitive ? fold(char, mode.ascii) === fold(value, mode.ascii) : char === value });
  function reference(group: number | undefined, mode: Flags): Node {
    if (group === undefined || !groups.has(group) || (lookbehindGroup !== undefined && group >= lookbehindGroup)) return unsupported();
    referencedGroups.add(group);
    return { kind: "reference", group, width: fixedWidth(groups.get(group)!), flags: mode };
  }
  function name(): string {
    let result = "";
    while (index < chars.length && chars[index] !== ">" && chars[index] !== ")") { tick(); result += chars[index++]; }
    if (!/^[_\p{XID_Start}][_\p{XID_Continue}]*$/u.test(result)) unsupported();
    return result;
  }
  function escape(mode: Flags, inClass = false): Node {
    const value = chars[index++];
    if (!value) return unsupported();
    if ("01234567".includes(value) && (inClass || value === "0" ||
      "01234567".includes(chars[index] ?? "!") && "01234567".includes(chars[index + 1] ?? "!"))) {
      let octal = value;
      while (octal.length < 3 && chars[index] && "01234567".includes(chars[index]!)) { tick(); octal += chars[index++]; }
      const code = Number.parseInt(octal, 8);
      if (code > 255) return unsupported();
      return literal(String.fromCodePoint(code), mode);
    }
    if (!inClass && "123456789".includes(value)) {
      let number = value;
      if (chars[index] && "0123456789".includes(chars[index]!)) number += chars[index++];
      return reference(Number(number), mode);
    }
    if (value === "N") {
      if (chars[index++] !== "{") return unsupported();
      let name = "";
      while (index < chars.length && chars[index] !== "}") {
        tick(); retain(4); // Own the name and its ASCII uppercase lookup key before allocation.
        const char = chars[index++]!;
        if (char.codePointAt(0)! > 127) return unsupported();
        name += char;
      }
      if (chars[index++] !== "}" || !name) return unsupported();
      const code = unicodeName(name, tick);
      if (code === undefined) return unsupported();
      return literal(String.fromCodePoint(code), mode);
    }
    if (value === "x" || value === "u" || value === "U") {
      const length = value === "x" ? 2 : value === "u" ? 4 : 8;
      let hex = "";
      for (let count = 0; count < length; count++) {
        tick();
        const digit = chars[index++];
        if (!digit || !"0123456789abcdefABCDEF".includes(digit)) return unsupported();
        hex += digit;
      }
      const code = Number.parseInt(hex, 16);
      if (code > 0x10ffff) return unsupported();
      return literal(String.fromCodePoint(code), mode);
    }
    const predicate = ({
      d: (char: string) => mode.ascii ? char >= "0" && char <= "9" : decimalZeroes.some(zero => {
        tick(); return char.codePointAt(0)! >= zero && char.codePointAt(0)! < zero + 10;
      }),
      s: (char: string) => mode.ascii ? " \t\n\r\f\v".includes(char) : pythonWhitespace(char),
      w: (char: string) => word(char, mode.ascii)
    } as Record<string, ((char: string) => boolean) | undefined>)[value.toLowerCase()];
    if (predicate) return { kind: "char", test: char => value === value.toLowerCase() ? predicate(char) : !predicate(char) };
    if (!inClass && (value === "A" || value === "Z" || value === "z")) return { kind: "anchor", test: (text, position) => value === "A" ? position === 0 : position === text.length };
    if (!inClass && (value === "b" || value === "B")) return { kind: "anchor", test: (text, position) => {
      if (value === "B" && text.length === 0) return true; // CPython 3.14
      const boundary = (position > 0 && word(text[position - 1]!, mode.ascii)) !== (position < text.length && word(text[position]!, mode.ascii));
      return value === "b" ? boundary : !boundary;
    } };
    const control = ({ n: "\n", r: "\r", t: "\t", f: "\f", v: "\v", a: "\x07", b: "\b" } as Record<string, string | undefined>)[value];
    if (control !== undefined) return literal(control, mode);
    if (/^[a-zA-Z0-9]$/.test(value)) return unsupported();
    return literal(value, mode);
  }
  function atom(): Node {
    tick(); retain(128);
    const mode = flags;
    const value = chars[index++];
    if (!value) return unsupported();
    if (value === "\\") return escape(mode);
    if (value === ".") return { kind: "char", test: char => mode.dotall || char !== "\n" };
    if (value === "^") return { kind: "anchor", test: (text, position) => position === 0 || (mode.multiline && text[position - 1] === "\n") };
    if (value === "$") return { kind: "anchor", test: (text, position) => position === text.length || (text[position] === "\n" && (mode.multiline || position === text.length - 1)) };
    if (value === "(") {
      let assertion: { negative: boolean; behind: boolean } | undefined;
      let capture = true, atomic = false, groupName: string | undefined;
      if (chars[index] === "?") {
        const modifier = chars[index + 1];
        capture = false;
        if (modifier === "(") {
          index += 2;
          let group: number | undefined;
          if (chars[index] && "0123456789".includes(chars[index]!)) {
            group = 0;
            while (chars[index] && "0123456789".includes(chars[index]!)) {
              tick(); group = group * 10 + Number(chars[index++]);
            }
          } else group = names.get(name());
          if (chars[index++] !== ")" || group === undefined || group < 1 || !Number.isSafeInteger(group) ||
            (lookbehindGroup !== undefined && (group >= lookbehindGroup || !groups.has(group)))) return unsupported();
          // Numeric conditions may refer forward; validate existence after parsing.
          referencedGroups.add(group);
          const yes = sequence();
          let no: Node = { kind: "sequence", nodes: [] };
          if (chars[index] === "|") { index++; no = sequence(); }
          if (chars[index++] !== ")") return unsupported();
          return { kind: "conditional", group, nodes: [yes, no] };
        } else if (modifier === ":") index += 2;
        else if (modifier === ">") { atomic = true; index += 2; }
        else if (modifier === "P" && chars[index + 2] === "=") {
          index += 3;
          const group = names.get(name());
          if (chars[index++] !== ")") return unsupported();
          return reference(group, mode);
        } else if (modifier === "P" && chars[index + 2] === "<") {
          index += 3; groupName = name();
          if (chars[index++] !== ">" || names.has(groupName)) return unsupported();
          capture = true;
        } else if (modifier === "=" || modifier === "!") {
          assertion = { negative: modifier === "!", behind: false }; index += 2;
        } else if (modifier === "<" && (chars[index + 2] === "=" || chars[index + 2] === "!")) {
          assertion = { negative: chars[index + 2] === "!", behind: true }; index += 3;
        } else {
          index++;
          const parsed = readFlags();
          if (!parsed.scoped) return unsupported();
          flags = parsed.flags;
        }
      }
      const group = capture ? ++groupCount : undefined;
      if (groupName !== undefined) names.set(groupName, group!);
      const previousLookbehind = lookbehindGroup;
      if (assertion?.behind && lookbehindGroup === undefined) lookbehindGroup = groupCount + 1;
      const node = expression();
      lookbehindGroup = previousLookbehind;
      flags = mode;
      if (chars[index++] !== ")") return unsupported();
      if (assertion) {
        const behind = assertion.behind ? fixedWidth(node) : undefined;
        if (assertion.behind && behind === undefined) return unsupported();
        return { kind: "assertion", node, negative: assertion.negative, behind };
      }
      if (atomic) return { kind: "atomic", node };
      if (group !== undefined) { groups.set(group, node); return { kind: "capture", node, group }; }
      return node;
    }
    if (value === "[") {
      // Preserve explicit refusal of Python FutureWarning syntax.
      if (chars[index] === "[") return unsupported();
      const negate = chars[index] === "^";
      if (negate) index++;
      const tests: ((char: string) => boolean)[] = [];
      while (index < chars.length && (chars[index] !== "]" || tests.length === 0)) {
        tick(); retain(96);
        const first = chars[index++];
        if (first && "&|~".includes(first) && chars[index] === first) return unsupported();
        if (first === "-" && tests.length > 0 && chars[index] === "-") return unsupported();
        const item = first === "\\" ? escape(mode, true) : literal(first!, mode);
        if (item.kind !== "char") return unsupported();
        if (chars[index] === "-" && chars[index + 1] !== "]" && chars[index + 1] !== undefined) {
          tick(); retain(96);
          index++;
          const last = chars[index++];
          const endpoint = last === "\\" ? escape(mode, true) : literal(last!, mode);
          if (item.value === undefined || endpoint.kind !== "char" || endpoint.value === undefined) return unsupported();
          const start = item.value.codePointAt(0)!, end = endpoint.value.codePointAt(0)!;
          if (start > end) return unsupported();
          const contains = (char: string): boolean => char.codePointAt(0)! >= start && char.codePointAt(0)! <= end;
          tests.push(char => {
            if (contains(char)) return true;
            if (!mode.insensitive) return false;
            const folded = lower(char, mode.ascii);
            const variants = mode.ascii ? folded : equivalentCases.get(folded) ?? folded;
            for (const variant of variants) {
              tick();
              if (contains(variant)) return true;
              const capital = !mode.ascii && extraCapitals.get(variant);
              if (capital && contains(capital)) return true;
              const upper = mode.ascii && variant.codePointAt(0)! > 127 ? variant : variant.toUpperCase();
              if ([...upper].length === 1 && contains(upper)) return true;
            }
            return false;
          });
        } else tests.push(item.test);
      }
      if (chars[index++] !== "]") return unsupported();
      return { kind: "char", test: char => tests.some(test => { tick(); return test(char); }) !== negate };
    }
    if (value === "{") {
      index--;
      if (quantifier()) return unsupported(); // A complete repetition needs a preceding atom.
      index++;
    }
    if ("*+?)".includes(value)) return unsupported();
    return literal(value, mode);
  }
  function quantifier(): { min: number; max: number } | undefined {
    const start = index, value = chars[index];
    if (!value || !"*+?{".includes(value)) return;
    index++;
    let min = value === "+" ? 1 : 0;
    let max = value === "?" ? 1 : Infinity;
    if (value === "{") {
      let digits = "";
      while (chars[index] && "0123456789".includes(chars[index]!)) { tick(); digits += chars[index++]; }
      if (!digits && chars[index] !== ",") { index = start; return; }
      min = digits ? Number(digits) : 0; max = min;
      if (chars[index] === ",") {
        index++; digits = "";
        while (chars[index] && "0123456789".includes(chars[index]!)) { tick(); digits += chars[index++]; }
        max = digits ? Number(digits) : Infinity;
      }
      // Rewind only this candidate; the next atom consumes the literal opening brace.
      if (chars[index] !== "}") { index = start; return; }
      index++;
      if (min > max || !Number.isSafeInteger(min) || min >= 0xffffffff ||
        (max !== Infinity && (!Number.isSafeInteger(max) || max >= 0xffffffff))) return unsupported();
    }
    return { min, max };
  }
  function sequence(): Node {
    const nodes: Node[] = [];
    skip();
    while (index < chars.length && chars[index] !== "|" && chars[index] !== ")") {
      let node = atom();
      skip();
      const repetition = quantifier();
      if (repetition) {
        if (node.kind === "anchor") return unsupported();
        const lazy = chars[index] === "?";
        if (lazy) index++;
        node = { kind: "repeat", node, ...repetition, lazy };
        if (!lazy && chars[index] === "+") {
          index++;
          // Python possessive repetition commits like an atomic greedy repeat.
          node = { kind: "atomic", node };
        }
        skip();
      }
      nodes.push(node);
    }
    return { kind: "sequence", nodes };
  }
  function expression(): Node {
    const alternatives: Node[] = [];
    do {
      alternatives.push(sequence());
      if (chars[index] !== "|") break;
      index++;
    } while (index <= chars.length);
    return { kind: "alternative", nodes: alternatives };
  }
  const root = expression();
  if (index !== chars.length) unsupported();
  for (const group of referencedGroups) if (!groups.has(group)) unsupported();
  function* evaluate(node: Node, text: readonly string[], state: State, ordered = false): Generator<State> {
    tick();
    const { position, captures } = state;
    if (node.kind === "char") { if (position < text.length && node.test(text[position]!)) yield { position: position + 1, captures }; }
    else if (node.kind === "anchor") { if (node.test(text, position)) yield state; }
    else if (node.kind === "atomic") {
      // Commit the first complete match, closing the child iterator on exit.
      for (const next of evaluate(node.node, text, state, true)) { yield next; break; }
    } else if (node.kind === "capture") {
      if (!referencedGroups.has(node.group)) { yield* evaluate(node.node, text, state, ordered); return; }
      for (const next of evaluate(node.node, text, state, ordered)) {
        retain(64 + next.captures.length * 16);
        const updated = [...next.captures];
        updated[node.group] = [position, next.position];
        yield { position: next.position, captures: updated };
      }
    } else if (node.kind === "reference") {
      const capture = captures[node.group];
      if (!capture || position + capture[1] - capture[0] > text.length) return;
      let at = position;
      for (let start = capture[0]; start < capture[1]; start++, at++) {
        tick();
        const expected = text[start]!, actual = text[at]!;
        if (node.flags.insensitive ? lower(expected, node.flags.ascii) !== lower(actual, node.flags.ascii) : expected !== actual) return;
      }
      yield { position: at, captures };
    } else if (node.kind === "conditional") {
      yield* evaluate(node.nodes[captures[node.group] === undefined ? 1 : 0], text, state, ordered);
    } else if (node.kind === "assertion") {
      const start = node.behind === undefined ? position : position - node.behind;
      let match: State | undefined;
      if (start >= 0) for (const next of evaluate(node.node, text, { position: start, captures }, ordered)) {
        if (node.behind === undefined || next.position === position) { match = next; break; }
      }
      if (node.negative ? !match : match) yield { position, captures: node.negative ? captures : match!.captures };
    } else if (node.kind === "alternative") { for (const child of node.nodes) yield* evaluate(child, text, state, ordered); }
    else if (node.kind === "sequence") {
      const nodes = node.nodes;
      function* sequence(index: number, current: State): Generator<State> {
        tick();
        if (index === nodes.length) yield current;
        else for (const next of evaluate(nodes[index]!, text, current, ordered)) yield* sequence(index + 1, next);
      }
      yield* sequence(0, state);
    } else if (!ordered && !referencedGroups.size) {
      // Without observable captures, merge equal endpoints instead of exploring
      // every partition of nested repetitions (for example, (a+)+$).
      // Atomic groups need greedy/lazy traversal order and use the frames below.
      let positions = new Set([position]);
      for (let count = 0; count <= node.max && positions.size; count++) {
        tick();
        if (count >= node.min) for (const offset of positions) yield { position: offset, captures };
        if (count === node.max) break;
        const next = new Set<number>();
        for (const offset of positions) for (const end of evaluate(node.node, text, { position: offset, captures })) {
          if ((end.position !== offset || count < node.min) && !next.has(end.position)) {
            retain(32); next.add(end.position);
          }
        }
        positions = next;
      }
    } else {
      // Explicit backtracking frames keep long repeats off the JS call stack.
      // Each branch owns its capture state; greedy/lazy order matters in assertions.
      type Frame = { state: State; count: number; stalled: boolean; children?: Generator<State>; entered: boolean };
      retain(96);
      const stack: Frame[] = [{ state, count: 0, stalled: false, entered: false }];
      while (stack.length) {
        tick();
        const frame = stack[stack.length - 1]!;
        if (!frame.entered) {
          frame.entered = true;
          if (node.lazy && frame.count >= node.min) yield frame.state;
          if (frame.count < node.max && (!frame.stalled || frame.count < node.min)) frame.children = evaluate(node.node, text, frame.state, ordered);
        }
        const next = frame.children?.next();
        if (next && !next.done) {
          retain(96);
          stack.push({ state: next.value, count: frame.count + 1, stalled: next.value.position === frame.state.position, entered: false });
        } else {
          if (!node.lazy && frame.count >= node.min) yield frame.state;
          stack.pop();
        }
      }
    }
  }
  return text => {
    retain(64 + text.length * 8 + (groupCount + 1) * 16);
    const input = Array.from(text);
    const captures = new Array<readonly [number, number] | undefined>(groupCount + 1);
    for (let start = 0; start <= input.length; start++) for (const ignored of evaluate(root, input, { position: start, captures })) { void ignored; return true; }
    return false;
  };
}
