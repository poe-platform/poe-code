import { ProgramError } from "./budget.js";
import { properties, categories, scripts, ages, ageRanges } from "./unicode-data.js";
import type { RegexNode as Node } from "./regex-syntax.js";

export class RustPatternError extends ProgramError {
  constructor(message: string, readonly offset: number, readonly compilation = false) { super(message); }
}

export function simpleCaseFold(text: string): string {
  let result = "";
  for (const char of text) {
    const lower = char.toLowerCase(), upper = lower.toUpperCase();
    result += char === "ı" || [...lower].length !== 1 ? char : [...upper].length === 1 ? upper.toLowerCase() : lower;
  }
  return result;
}

const word = (char: string): boolean => /^[\p{Alphabetic}\p{M}\p{Nd}\p{Pc}\p{Join_Control}]$/u.test(char);
const asciiWord = (char: string): boolean => /^[A-Za-z0-9_]$/u.test(char);

function normalizeProperty(name: string): string {
  const prefix = name.slice(0, 2).toLowerCase() === "is";
  const normalized = (prefix ? name.slice(2) : name).toLowerCase().split(" ").join("").split("-").join("").split("_").join("");
  return prefix && normalized === "c" ? "isc" : normalized;
}

export function unicodeProperty(name: string, insensitive: boolean): (char: string) => boolean {
  // The host only classifies one scalar using a validated Unicode property.
  // No user expression or repetition reaches its regular-expression matcher.
  if (!name || [...name].some(c => !" _-=:.0123456789".includes(c) && !(c >= "A" && c <= "Z") && !(c >= "a" && c <= "z"))) throw new ProgramError("invalid Unicode character class");
  const separator = name.indexOf("=") >= 0 ? name.indexOf("=") : name.indexOf(":");
  const key = separator < 0 ? "" : normalizeProperty(name.slice(0, separator));
  const value = normalizeProperty(separator < 0 ? name : name.slice(separator + 1));
  const property = properties[key];
  if (property === "Age") {
    const maximum = ages[value];
    if (typeof maximum !== "number") throw new ProgramError(`Unicode property not found: ${name}`);
    // Rust Age is cumulative. Search the fixed, sorted assignment ranges rather
    // than expanding a user pattern into an unbounded host regular expression.
    const accepts = (char: string): boolean => {
      const point = char.codePointAt(0)!;
      let low = 0, high = ageRanges.length;
      while (low < high) {
        const middle = (low + high) >>> 1, [start, end, age] = ageRanges[middle]!;
        if (point < start) high = middle;
        else if (point > end) low = middle + 1;
        else return age <= maximum;
      }
      return false;
    };
    return insensitive ? char => {
      const upper = char.toUpperCase();
      return accepts(char) || accepts(simpleCaseFold(char)) || char !== "ı" && [...upper].length === 1 && accepts(upper);
    } : accepts;
  }
  let candidate: string | undefined;
  if (separator >= 0) {
    const canonical = property === "General_Category" ? categories[value]
      : property === "Script" || property === "Script_Extensions" ? scripts[value] : undefined;
    if (canonical) candidate = property + "=" + canonical;
  } else {
    // These category abbreviations also name unrelated Unicode properties.
    candidate = ["cf", "sc", "lc"].includes(value) ? categories[value]
      : properties[value] ?? categories[value] ?? (scripts[value] ? "Script=" + scripts[value] : undefined);
    if (value === "any") return () => true;
    if (value === "ascii") return char => char.codePointAt(0)! <= 127;
    if (value === "assigned") candidate = "Assigned";
  }
  if (candidate) {
    try {
      const pattern = new RegExp(`^\\p{${candidate}}$`, insensitive ? "iu" : "u");
      return char => pattern.test(char);
    } catch { /* Unknown or unsupported Unicode property. */ }
  }
  throw new ProgramError(`Unicode property not found: ${name}`);
}

export function parseRustPattern(source: string, ignoreCase: boolean, maximumDepth = Infinity, dialect: "rust" | "rust-regex" | "yq" = "rust"): { root: Node; groupCount: number; groupNames: Map<string, number>; captureNames: Map<number, string>; depth: number } {
  let at = 0, depth = 0, groupCount = 0, peakDepth = 0;
  let flags = new Set(ignoreCase ? ["u", "i"] : ["u"]);
  const captureNames = new Map<number, string>();
  const groupNames = new Map<string, number>(), references = new Set<number>();
  let numberedReferences = false;
  function fail(message: string, offset = at, compilation = false): never { throw new RustPatternError(message, offset, compilation); }
  const enter = (): void => { peakDepth = Math.max(peakDepth, ++depth); if (depth > maximumDepth) throw new ProgramError("rust regular expression depth limit exceeded"); };
  const skip = (): void => {
    if (!flags.has("x")) return;
    while (at < source.length) {
      if (" \t\n\r\f\v".includes(source[at]!)) { at++; continue; }
      if (source[at] !== "#") break;
      while (at < source.length && source[at] !== "\n") at++;
    }
  };
  const scalar = (): string => {
    if (at >= source.length) throw new ProgramError("unexpected end of regular expression");
    const char = String.fromCodePoint(source.codePointAt(at)!); at += char.length; return char;
  };
  const literal = (char: string): Node => {
    const unicode = flags.has("u"), insensitive = flags.has("i") && (unicode || char.codePointAt(0)! < 128), folded = simpleCaseFold(char);
    if (!unicode && insensitive) return { type: "character", accepts: candidate => candidate.codePointAt(0)! < 128 && candidate.toLowerCase() === folded };
    return { type: "character", ...(insensitive ? {} : { literal: char }), accepts: candidate => insensitive ? simpleCaseFold(candidate) === folded : candidate === char };
  };
  const classEscape = (): ((char: string) => boolean) | undefined => {
    const char = source[at];
    if (char === "p" || char === "P") {
      if (!flags.has("u")) fail("Unicode not allowed when Unicode mode is disabled");
      at++; let name: string;
      if (source[at] === "{") {
        const end = source.indexOf("}", ++at);
        if (end < 0) throw new ProgramError("Unicode escape not closed");
        name = source.slice(at, end); at = end + 1;
      } else name = scalar();
      let inverse = char === "P";
      if (dialect === "yq" && name.startsWith("^")) { name = name.slice(1); inverse = !inverse; }
      let accepts: (char: string) => boolean;
      try { accepts = unicodeProperty(name, flags.has("i")); }
      catch { return fail("Regex error: error parsing pattern 0", at, true); }
      return inverse ? value => !accepts(value) : accepts;
    }
    if (char === undefined || !"dDsSwWhH".includes(char)) return;
    at++;
    const unicode = dialect !== "yq" && flags.has("u"), lower = char.toLowerCase(), insensitive = flags.has("i");
    if (!flags.has("u") && char !== lower) fail("pattern can match invalid UTF-8");
    const accepts = lower === "h" ? (value: string) => /^[0-9A-Fa-f]$/u.test(value) : lower === "w" ? unicode ? word : dialect === "yq" && insensitive ? (value: string) => asciiWord(simpleCaseFold(value)) : asciiWord
      : lower === "d" ? unicode ? (value: string) => /^\p{Nd}$/u.test(value) : (value: string) => value >= "0" && value <= "9"
      : unicode ? (value: string) => /^\p{White_Space}$/u.test(value) : (value: string) => (dialect === "yq" ? " \t\n\r\f" : " \t\n\r\f\v").includes(value);
    return char === lower ? accepts : value => !accepts(value);
  };
  const yqEscape = (inClass: boolean): string | undefined => {
    if (dialect !== "yq") return;
    const char = source[at];
    if (char === undefined) return;
    const invalid = (): never => fail(`error parsing regexp: invalid escape sequence: \`\\${char}\``, at - 1);
    if (char >= "0" && char <= "9") {
      const start = at;
      while (at < start + 3 && source[at] !== undefined && "01234567".includes(source[at]!)) at++;
      if (at === start || char !== "0" && at === start + 1) invalid();
      return String.fromCodePoint(Number.parseInt(source.slice(start, at), 8));
    }
    if ((char >= "A" && char <= "Z" || char >= "a" && char <= "z")
      && !(inClass ? "afnrtvdDsSwWpPx" : "afnrtvdDsSwWpPxAbBzQ").includes(char)) invalid();
  };
  const escaped = (): string => {
    const char = scalar();
    const controls: Record<string, string> = { a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", e: "\x1b" };
    if (controls[char] !== undefined) return controls[char];
    if (char === "x" || char === "u" || char === "U") {
      const escapeStart = at;
      const braced = source[at] === "{"; if (braced) at++;
      const begin = at, count = char === "x" ? 2 : char === "u" ? 4 : 8;
      while (at < source.length && "0123456789abcdefABCDEF".includes(source[at]!) && (braced || at - begin < count)) at++;
      const hex = source.slice(begin, at), value = Number.parseInt(hex, 16);
      if (!hex || braced && source[at++] !== "}" || !braced && hex.length !== count || value > 0x10ffff || value >= 0xd800 && value <= 0xdfff) fail("Invalid hex escape", escapeStart);
      if (!flags.has("u") && char === "x" && !braced && value > 127) fail("pattern can match invalid UTF-8", escapeStart);
      return String.fromCodePoint(value);
    }
    if (char >= "A" && char <= "Z" || char >= "a" && char <= "z") fail(`Invalid escape: \\${char}`, at - 2);
    return char;
  };
  const bracket = (): Node => {
    enter(); skip();
    const negate = source[at] === "^"; if (negate) at++;
    const insensitive = flags.has("i"), unicode = flags.has("u");
    const fold = (accepts: (char: string) => boolean): ((char: string) => boolean) => insensitive ? char => {
      const lower = char.toLowerCase(), upper = char.toUpperCase();
      return accepts(char) || accepts(simpleCaseFold(char)) || char !== "ı" && [...upper].length === 1 && accepts(upper) || [...lower].length === 1 && accepts(lower);
    } : accepts;
    // Byte classes in Rust string Regex must contain only ASCII. Negation
    // includes invalid UTF-8 bytes, including in nested bracket expressions.
    if (!unicode && negate) fail("pattern can match invalid UTF-8");
    const token = (): { accepts: (char: string) => boolean; scalar?: string } => {
      skip();
      if (source[at] === "[") {
        if (source[at + 1] === ":") {
          const end = source.indexOf(":]", at + 2), name = source.slice(at + 2, end);
          const classes: Record<string, RegExp> = {
            alnum: /^[A-Za-z0-9]$/u, alpha: /^[A-Za-z]$/u, ascii: /^[\x00-\x7f]$/u,
            blank: /^[ \t]$/u, cntrl: /^[\x00-\x1f\x7f]$/u, digit: /^[0-9]$/u,
            graph: /^[!-~]$/u, lower: /^[a-z]$/u, print: /^[ -~]$/u,
            punct: /^[!-/:-@[-`{-~]$/u, space: /^[ \t\n\r\f\v]$/u, upper: /^[A-Z]$/u, word: /^[A-Za-z0-9_]$/u, xdigit: /^[A-Fa-f0-9]$/u
          };
          const negative = name.startsWith("^"), pattern = classes[negative ? name.slice(1) : name];
          if (end < 0 || !pattern) throw new ProgramError("invalid ASCII character class");
          if (!unicode && negative) fail("pattern can match invalid UTF-8");
          // Only a fixed ASCII class reaches the host matcher, on one scalar.
          // Unicode ignore-case closes the whole class before its complement.
          const matcher = dialect === "rust-regex" && insensitive ? new RegExp(pattern, unicode ? "iu" : "i") : pattern;
          const accepts = (char: string): boolean => matcher.test(char);
          const folded = dialect === "yq" && insensitive ? (c: string): boolean => accepts(c) || accepts(simpleCaseFold(c)) || c !== "ı" && [...c.toUpperCase()].length === 1 && accepts(c.toUpperCase()) : accepts;
          at = end + 2; return { accepts: negative ? c => !folded(c) : folded };
        }
        at++; const nested = bracket() as Extract<Node, { type: "character" }>; return { accepts: nested.accepts };
      }
      let char: string;
      if (source[at] === "\\") {
        at++; const octal = yqEscape(true);
        if (octal !== undefined) char = octal;
        else {
          const accepts = classEscape(); if (accepts) return { accepts };
          char = escaped();
        }
      } else char = scalar();
      if (!unicode && char.codePointAt(0)! > 127) fail("Unicode not allowed in byte character classes");
      // Fold literal members too, but retain the original scalar for ranges.
      const folded = dialect === "rust-regex" && insensitive ? simpleCaseFold(char) : char;
      return { accepts: candidate => candidate === folded, scalar: char };
    };
    const union = (): ((char: string) => boolean) => {
      const terms: ((char: string) => boolean)[] = [];
      while (at < source.length) {
        skip();
        if (source[at] === "]" && terms.length || ["&&", "--", "~~"].some(op => source.startsWith(op, at))) break;
        const start = token(); skip();
        if (start.scalar !== undefined && source[at] === "-" && source[at + 1] !== "]" && source[at + 1] !== "-") {
          at++; const end = token();
          if (end.scalar === undefined || start.scalar.codePointAt(0)! > end.scalar.codePointAt(0)!) fail("Regex error: error parsing pattern 0", at, true);
          const low = start.scalar.codePointAt(0)!, high = end.scalar.codePointAt(0)!;
          if (dialect === "rust-regex" && insensitive) {
            // Numeric endpoints produce exactly one range, never user regex
            // syntax or repetition. The host supplies complete simple folding.
            const range = new RegExp(`^[\\u{${low.toString(16)}}-\\u{${high.toString(16)}}]$`, "iu");
            terms.push(char => range.test(char));
            continue;
          }
          const accepts = (char: string): boolean => [...char].length === 1 && char.codePointAt(0)! >= low && char.codePointAt(0)! <= high;
          terms.push(accepts);
        } else terms.push(dialect === "rust-regex" && start.scalar !== undefined ? fold(start.accepts) : start.accepts);
      }
      return char => terms.some(accepts => accepts(char));
    };
    let accepts = union();
    while (at < source.length && source[at] !== "]") {
      const op = source.slice(at, at + 2); at += 2;
      if (!["&&", "--", "~~"].includes(op)) throw new ProgramError("invalid character class operation");
      const left = accepts, right = union();
      accepts = op === "&&" ? char => left(char) && right(char) : op === "--" ? char => left(char) && !right(char) : char => left(char) !== right(char);
    }
    if (source[at] !== "]") fail("Invalid character class", at);
    at++;
    depth--;
    // Rust folds members before set operations and complements. Nested classes
    // and escapes already include their own folding; do not fold them again.
    const folded = dialect === "rust-regex" ? accepts : fold(accepts);
    return { type: "character", accepts: char => {
      if (!unicode && char.codePointAt(0)! > 127) return false;
      const found = folded(char);
      return negate ? !found : found;
    } };
  };
  const yqInterval = (start: number): { minimum: number; maximum: number; end: number } | undefined => {
    let end = start + 1;
    const count = (): number | undefined => {
      const begin = end;
      while (source[end] && source[end]! >= "0" && source[end]! <= "9") end++;
      if (begin === end || source[begin] === "0" && end > begin + 1) return;
      return Math.min(1001, Number(source.slice(begin, end)));
    };
    const minimum = count();
    if (minimum === undefined) return;
    let maximum: number | undefined = minimum;
    if (source[end] === ",") { end++; maximum = source[end] === "}" ? Infinity : count(); }
    if (maximum === undefined || source[end] !== "}") return;
    end++;
    if (minimum > 1000 || maximum !== Infinity && maximum > 1000 || maximum < minimum) {
      fail(`error parsing regexp: invalid repeat count: \`${source.slice(start, end)}\``, start);
    }
    return { minimum, maximum, end };
  };
  const yqRepeatValid = (node: Node): boolean => {
    const pending: [Node, number][] = [[node, 1000]];
    while (pending.length) {
      const [current, limit] = pending.pop()!;
      if (current.type === "repeat") {
        const count = current.maximum === Infinity ? current.minimum : current.maximum;
        if (current.maximum === 0) continue;
        if (count > limit) return false;
        pending.push([current.node, count > 0 ? Math.floor(limit / count) : limit]);
      } else if (current.type === "group") pending.push([current.node, limit]);
      else if (current.type === "sequence" || current.type === "alternate") {
        for (const child of current.nodes) pending.push([child, limit]);
      }
    }
    return true;
  };
  const atom = (): Node => {
    skip(); const atomStart = at, char = scalar();
    if (char === "(") {
      enter(); const outer = new Set(flags);
      let capturing = true, atomic = false, name: string | undefined, assertion: { positive: boolean; behind: boolean } | undefined;
      if (source[at] === "?") {
        at++; const kind = source[at];
        if (dialect === "rust-regex" && ("=!>#(".includes(kind ?? "\0") || source.startsWith("P=", at)
          || kind === "<" && "=!".includes(source[at + 1] ?? "\0"))) {
          fail("unsupported Rust regular expression group", atomStart);
        }
        if (dialect === "yq") {
          if (kind === "=" || kind === "!" || source.startsWith("P=", at)) {
            fail(`error parsing regexp: invalid or unsupported Perl syntax: \`${source.slice(atomStart, at + 1)}\``, atomStart);
          }
          if (kind === "<" && "=!".includes(source[at + 1] ?? "\0")) {
            const end = source.indexOf(">", at);
            fail(`error parsing regexp: invalid named capture: \`${source.slice(atomStart, end < 0 ? source.length : end + 1)}\``, atomStart);
          }
        }
        if (kind === "#") {
          const close = source.indexOf(")", ++at);
          if (close < 0) fail("Opening parenthesis without closing parenthesis", at);
          at = close + 1; depth--; return { type: "empty" };
        }
        if (source.startsWith("P=", at)) {
          at += 2; const end = source.indexOf(")", at), name = source.slice(at, end), index = groupNames.get(name);
          if (end < 0) fail("Could not parse group name", at);
          if (index === undefined) fail("Invalid group name in back reference: " + name, at);
          at = end + 1; depth--; return { type: "backreference", index: index!, ignoreCase: flags.has("i"), fold: simpleCaseFold };
        }
        if (kind === "(") {
          at++; let condition: Node;
          const end = source.indexOf(")", at), token = source.slice(at, end);
          const stripped = token.startsWith("<") && token.endsWith(">") || token.startsWith("'") && token.endsWith("'") ? token.slice(1, -1) : token;
          const numeric = stripped.length > 0 && [...stripped].every(c => c >= "0" && c <= "9"), index = numeric ? Number(stripped) : groupNames.get(stripped);
          if (index !== undefined) {
            if (numeric) { references.add(index); numberedReferences = true; }
            condition = { type: "captureSet", index }; at = end;
          }
          else if (stripped !== token) fail("Invalid group name in back reference: " + stripped, at);
          else condition = alternate();
          if (source[at++] !== ")") fail("Opening parenthesis without closing parenthesis", at);
          const yes = sequence(); let no: Node = { type: "empty" };
          if (source[at] === "|") { at++; no = sequence(); }
          if (source[at++] !== ")") fail("Opening parenthesis without closing parenthesis", at);
          flags = outer; depth--; return { type: "conditional", condition, yes, no };
        }
        if (kind === ":" || kind === ">") { at++; capturing = false; atomic = kind === ">"; }
        else if (kind === "=" || kind === "!") { at++; capturing = false; assertion = { positive: kind === "=", behind: false }; }
        else if (kind === "<" && "=!".includes(source[at + 1] ?? "\0")) { at++; capturing = false; assertion = { positive: source[at++] === "=", behind: true }; }
        else if (kind === "<" || source.startsWith("P<", at)) {
          at += kind === "<" ? 1 : 2; const end = source.indexOf(">", at);
          if (end < 0) throw new ProgramError("invalid named capture");
          name = source.slice(at, end); at = end + 1;
          if (dialect === "yq" ? !/^[A-Za-z0-9_]+$/u.test(name) : !name || groupNames.has(name) || !/^[\p{L}_][\p{L}\p{N}_]*$/u.test(name)) fail("Could not parse group name", at);
        } else {
          let enabled = true, changed = false;
          while (at < source.length && source[at] !== ")" && source[at] !== ":") {
            const flag = source[at++]!;
            if (flag === "-") { enabled = false; continue; }
            if (flag === "u" && !enabled && dialect !== "rust-regex") fail("Disabling Unicode not supported", at - 1);
            if (!(dialect === "yq" ? "imsxUu" : "imsxUuR").includes(flag)) fail(`Unknown group flag: ${source.slice(atomStart, at)}`, atomStart + 2);
            changed = true; if (enabled) flags.add(flag); else flags.delete(flag);
          }
          if (!changed) throw new ProgramError("invalid regular expression group");
          if (source[at] === ")") { at++; depth--; return { type: "empty" }; }
          if (source[at++] !== ":") throw new ProgramError("unclosed regular expression group");
          capturing = false;
        }
      }
      const index = capturing ? ++groupCount : 0;
      if (name !== undefined) { groupNames.set(name, index); captureNames.set(index, name); }
      const node = alternate(); skip();
      if (source[at] !== ")") fail("Opening parenthesis without closing parenthesis", at);
      at++; flags = outer; depth--;
      return atomic ? { type: "atomic", node } : assertion ? { type: "assertion", node, ...assertion } : capturing ? { type: "group", node, index, lastCapture: groupCount } : node;
    }
    if (char === "[") return bracket();
    if (char === "\\") {
      const octal = yqEscape(false); if (octal !== undefined) return literal(octal);
      const accepts = classEscape(); if (accepts) return { type: "character", accepts };
      const escapedChar = source[at];
      if (dialect === "rust-regex" && escapedChar !== undefined && "0123456789kgGKZ<>".includes(escapedChar)) {
        fail("unsupported Rust regular expression escape", at - 1);
      }
      if (escapedChar === "b" || escapedChar === "B" || escapedChar === "<" || escapedChar === ">") { at++; return { type: "boundary", accepts: dialect === "yq" || !flags.has("u") ? asciiWord : word, positive: escapedChar !== "B", ...(escapedChar === "<" ? { edge: "start" } : escapedChar === ">" ? { edge: "end" } : {}) }; }
      if (escapedChar === "A" || escapedChar === "z" || escapedChar === "Z") { at++; return { type: escapedChar === "A" ? "begin" : "end", strict: true, ...(escapedChar === "Z" ? { trailingNewlines: true } : {}) }; }
      if (escapedChar === "G" || escapedChar === "K") { at++; return { type: escapedChar === "G" ? "continue" : "reset" }; }
      if (escapedChar && escapedChar >= "0" && escapedChar <= "9") {
        const begin = at++; while (source[at] && source[at]! >= "0" && source[at]! <= "9") at++;
        const index = Number(source.slice(begin, at));
        if (source[begin] === "0" && index !== 0) fail("Invalid back reference", begin);
        references.add(index); numberedReferences = true;
        return { type: "backreference", index, ignoreCase: flags.has("i"), fold: simpleCaseFold };
      }
      if (escapedChar === "k" || escapedChar === "g") {
        const open = source[at + 1], close = open === "'" ? "'" : ">", end = source.indexOf(close, at + 2);
        if (open !== "<" && open !== "'" || end < 0) fail("Could not parse group name", at + 1);
        if (escapedChar === "g") fail("Regex uses currently unimplemented feature: Subroutine Call", at, true);
        const name = source.slice(at + 2, end), number = Number(name);
        const numeric = name.length > 0 && Number.isInteger(number);
        const index = numeric ? name.startsWith("-") ? groupCount + number + 1 : name.startsWith("+") ? groupCount + number : number : groupNames.get(name);
        if (index === undefined) fail("Invalid group name in back reference: " + name, at + 1);
        if (numeric) { references.add(index!); numberedReferences = true; }
        at = end + 1; return { type: "backreference", index: index!, ignoreCase: flags.has("i"), fold: simpleCaseFold };
      }
      return literal(escaped());
    }
    if (char === ".") {
      if (!flags.has("u")) fail("pattern can match invalid UTF-8", atomStart);
      const all = flags.has("s"), crlf = flags.has("R"); return { type: "character", accepts: value => all || value !== "\n" && (!crlf || value !== "\r") };
    }
    if (char === "^" || char === "$") return { type: char === "^" ? "begin" : "end", multiline: flags.has("m"), strict: true, crlf: flags.has("R") };
    if (dialect === "yq" && ("*+?".includes(char) || char === "{" && yqInterval(atomStart))) {
      let end = char === "{" ? yqInterval(atomStart)!.end : at;
      if (source[end] === "?") end++;
      fail(`error parsing regexp: missing argument to repetition operator: \`${source.slice(atomStart, end)}\``, atomStart);
    }
    if ("*+?".includes(char)) fail("Target of repeat operator is invalid", atomStart);
    return literal(char);
  };
  const repeated = (node: Node = atom()): Node => {
    skip(); const quantifier = source[at], quantifierStart = at;
    if (quantifier === "*" || quantifier === "+" || quantifier === "?") {
      if (node.type === "empty") fail("Target of repeat operator is invalid", at);
      at++; node = { type: "repeat", node, minimum: quantifier === "+" ? 1 : 0, maximum: quantifier === "?" ? 1 : Infinity };
    } else if (quantifier === "{" && dialect === "yq") {
      const interval = yqInterval(at);
      if (!interval) return node;
      at = interval.end;
      node = { type: "repeat", node, minimum: interval.minimum, maximum: interval.maximum };
    } else if (quantifier === "{") {
      at++; const begin = at; while (source[at] && source[at]! >= "0" && source[at]! <= "9") at++;
      const hasMinimum = begin !== at, minimum = Number(source.slice(begin, at)); let maximum = minimum;
      if (source[at] === ",") { const begin = ++at; while (source[at] && source[at]! >= "0" && source[at]! <= "9") at++; maximum = begin === at ? Infinity : Number(source.slice(begin, at)); }
      if (source[at] !== "}" || !hasMinimum && maximum === minimum) { at = quantifierStart; return node; }
      at++;
      if (!Number.isSafeInteger(minimum) || maximum !== Infinity && !Number.isSafeInteger(maximum) || maximum < minimum) fail("Regex error: error parsing pattern 0", at, true);
      if (node.type === "empty") fail("Target of repeat operator is invalid", quantifierStart);
      node = { type: "repeat", node, minimum, maximum };
    }
    if (node.type === "repeat") {
      node.lazy = flags.has("U");
      if (source[at] === "?") { node.lazy = !node.lazy; at++; }
      else if (source[at] === "+" && dialect !== "yq") { if (dialect === "rust-regex") fail("unsupported Rust possessive repetition", at); node = { type: "atomic", node }; at++; }
      if (dialect === "yq" && quantifier === "{" && node.type === "repeat" && (node.minimum >= 2 || node.maximum !== Infinity && node.maximum >= 2) && !yqRepeatValid(node)) {
        fail(`error parsing regexp: invalid repeat count: \`${source.slice(quantifierStart, at)}\``, quantifierStart);
      }
    }
    if (dialect === "yq" && at !== quantifierStart) {
      let end = source[at] === "{" ? yqInterval(at)?.end : source[at] && "*+?".includes(source[at]!) ? at + 1 : undefined;
      if (end !== undefined) {
        if (source[end] === "?") end++;
        fail(`error parsing regexp: invalid nested repetition operator: \`${source.slice(quantifierStart, end)}\``, quantifierStart);
      }
    }
    if (source[at] && "*+?".includes(source[at]!)) fail("Target of repeat operator is invalid", at);
    return node;
  };
  const sequence = (): Node => {
    const nodes: Node[] = [];
    while (at < source.length) {
      skip();
      if (at === source.length || source[at] === ")" || source[at] === "|") break;
      if (dialect === "yq" && source.startsWith("\\Q", at)) {
        at += 2;
        while (at < source.length && !source.startsWith("\\E", at)) nodes.push(literal(scalar()));
        if (at < source.length) at += 2;
        // Quoting adds literal atoms, not a group: a following repeat applies
        // to the last scalar (or the preceding atom when the quote is empty).
        if (nodes.length && source[at] && "*+?{".includes(source[at]!)) {
          nodes.push(repeated(nodes.pop()!));
        }
      } else nodes.push(repeated());
    }
    return nodes.length ? { type: "sequence", nodes } : { type: "empty" };
  };
  const alternate = (): Node => {
    const nodes = [sequence()];
    while (source[at] === "|") { at++; nodes.push(sequence()); }
    return nodes.length === 1 ? nodes[0]! : { type: "alternate", nodes };
  };
  const root = alternate();
  if (at !== source.length) fail("General parsing error: end of string not reached", at);
  for (const index of references) if (index <= 0 || index > groupCount) fail(`Invalid back reference to group ${index}`, at, true);
  if (numberedReferences && groupNames.size) fail("Numbered backref/call not allowed because named group was used, use a named backref instead", at, true);
  return { root, groupCount, groupNames, captureNames, depth: peakDepth };
}
