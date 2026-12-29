import { EreProfileLimitError } from "safe-bash-regex-engine/ere/errors";
import { EreLedger } from "safe-bash-regex-engine/ere/limits";
import type { BoundedRegexProviderOptions } from "safe-bash-regex-engine/execution/bounded-provider";
import type { Row } from "safe-bash-regex-engine/execution/protocol";
import type { Match as MatchRange } from "safe-bash-regex-engine/execution/protocol";
import { simpleCaseFold, unicodeProperty } from "safe-bash-regex-engine/text/rust-syntax";

export interface Match extends MatchRange {
  readonly captures?: ReadonlyMap<string | number, MatchRange>;
}
import { SearchError } from "./options.js";

export interface ErgonomicRegexConfig {
  readonly kind: "rg" | "grep";
  readonly fixed: boolean;
  readonly extended?: boolean | undefined;
  readonly perl?: boolean;
  readonly caseMode: "sensitive" | "insensitive" | "smart";
  readonly whole: boolean;
  readonly word: boolean;
  readonly nullData: boolean;
  readonly multiline?: boolean | undefined;
  readonly multilineDotall?: boolean | undefined;
  readonly captures?: boolean;
  readonly binaryText?: boolean;
  readonly forceVm?: boolean;
}

export type PreparedErgonomicRegex =
  | {
      readonly mode: "delegated";
      readonly patterns: readonly string[];
      readonly extended: boolean;
    }
  | {
      readonly mode: "vm";
      readonly vm: ErgonomicVmMatcher;
      readonly crossLine: boolean;
    };

type ClassItem =
  | { readonly kind: "char"; readonly cp: number }
  | { readonly kind: "range"; readonly lo: number; readonly hi: number }
  | { readonly kind: "nested"; readonly node: Extract<AstNode, { type: "class" }> }
  | { readonly kind: "set"; readonly op: "&&" | "--" | "~~"; readonly left: Extract<AstNode, { type: "class" }>; readonly right: Extract<AstNode, { type: "class" }> }
  | { readonly kind: "shorthand"; readonly unicode: boolean; readonly id: "d" | "D" | "w" | "W" | "s" | "S" }
  | { readonly kind: "unicode"; readonly matcher: (char: string) => boolean; readonly negated: boolean }
  | { readonly kind: "posix"; readonly name: string; readonly unicode: boolean; readonly unicodeFold: boolean };

type AstNode =
  | { readonly type: "atomic"; readonly child: AstNode }
  | { readonly type: "call"; readonly reference: number | string }
  | { readonly type: "condition"; readonly condition: number | string | AstNode; readonly yes: AstNode; readonly no: AstNode }
  | { readonly type: "empty" }
  | { readonly type: "reset" }
  | { readonly type: "backref"; readonly reference: number | string; readonly insensitive: boolean }
  | { readonly type: "look"; readonly child: AstNode; readonly negative: boolean; readonly behind: { readonly min: number; readonly max: number } | undefined }
  | { readonly type: "literal"; readonly unicode?: boolean; readonly cp: number; readonly insensitive: boolean }
  | { readonly type: "dot"; readonly unicode?: boolean; readonly crlf?: boolean; readonly dotall: boolean; readonly nullData: boolean }
  | { readonly type: "class"; readonly unicode?: boolean; readonly negated: boolean; readonly items: readonly ClassItem[]; readonly insensitive: boolean; readonly multiline: boolean }
  | { readonly type: "assert"; readonly unicode?: boolean | undefined; readonly crlf?: boolean | undefined; readonly multiline?: boolean | undefined; readonly kind: "bol" | "eol" | "wb" | "nwb" | "bow" | "eow" | "nonword-before" | "nonword-after" }
  | { readonly type: "seq"; readonly children: readonly AstNode[] }
  | { readonly type: "alt"; readonly branches: readonly AstNode[] }
  | { readonly type: "capture"; readonly child: AstNode; readonly index: number }
  | { readonly type: "rep"; readonly child: AstNode; readonly min: number; readonly max: number; readonly lazy: boolean };

function isAsciiWordCp(cp: number): boolean {
  return (cp >= 48 && cp <= 57) || (cp >= 65 && cp <= 90) || (cp >= 97 && cp <= 122) || cp === 95;
}

function isWordCp(cp: number, unicode: boolean): boolean {
  if (cp < 128 || !unicode) return isAsciiWordCp(cp);
  // Classify one scalar only; user patterns never reach the host regex engine.
  return /^[\p{Alphabetic}\p{M}\p{Nd}\p{Pc}\p{Join_Control}]$/u.test(String.fromCodePoint(cp));
}

function isAsciiSpaceCp(cp: number): boolean {
  return cp === 32 || cp === 9 || cp === 10 || cp === 11 || cp === 12 || cp === 13;
}

function foldAsciiCp(cp: number): number {
  return cp >= 65 && cp <= 90 ? cp + 32 : cp;
}

function foldCp(cp: number, unicode = true): number {
  // Keep ASCII and the decoder's invalid-byte sentinel on the fast path.
  return cp < 128 || !unicode ? foldAsciiCp(cp) : simpleCaseFold(String.fromCodePoint(cp)).codePointAt(0)!;
}

function matchPosixClass(name: string, cp: number, insensitive: boolean, unicode: boolean): boolean {
  if (unicode && cp >= 128) {
    // C.UTF-8 also classifies non-ASCII decimal digits as alphabetic.
    // Only a single scalar reaches these fixed host predicates.
    const character = String.fromCodePoint(cp);
    switch (name) {
      case "alpha":
      case "alnum": return /[\p{Alphabetic}\p{Nd}]/u.test(character);
      case "lower": return (insensitive ? /\p{Lowercase}/iu : /\p{Lowercase}/u).test(character);
      case "upper": return (insensitive ? /\p{Uppercase}/iu : /\p{Uppercase}/u).test(character);
    }
  }
  const c = insensitive ? foldAsciiCp(cp) : cp;
  switch (name) {
    case "alnum": return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
    case "alpha": return (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
    case "ascii": return c >= 0 && c <= 127;
    case "blank": return c === 32 || c === 9;
    case "cntrl": return (c >= 0 && c <= 31) || c === 127;
    case "digit": return c >= 48 && c <= 57;
    case "graph": return c >= 33 && c <= 126;
    case "lower": return insensitive ? ((cp >= 65 && cp <= 90) || (cp >= 97 && cp <= 122)) : (cp >= 97 && cp <= 122);
    case "print": return c >= 32 && c <= 126;
    case "punct": return (c >= 33 && c <= 47) || (c >= 58 && c <= 64) || (c >= 91 && c <= 96) || (c >= 123 && c <= 126);
    case "space": return isAsciiSpaceCp(c);
    case "upper": return insensitive ? ((cp >= 65 && cp <= 90) || (cp >= 97 && cp <= 122)) : (cp >= 65 && cp <= 90);
    case "word": return isAsciiWordCp(c);
    case "xdigit": return (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
    default:
      throw new SearchError(`invalid ERE character class [:${name}:]`);
  }
}

function matchShorthand(id: "d" | "D" | "w" | "W" | "s" | "S", cp: number, unicodeWord: boolean): boolean {
  switch (id) {
    case "d": return cp < 128 || !unicodeWord ? cp >= 48 && cp <= 57 : /\p{Nd}/u.test(String.fromCodePoint(cp));
    case "D": return !matchShorthand("d", cp, unicodeWord);
    case "w": return isWordCp(cp, unicodeWord);
    case "W": return !isWordCp(cp, unicodeWord);
    case "s": return cp < 128 || !unicodeWord ? isAsciiSpaceCp(cp) : /\p{White_Space}/u.test(String.fromCodePoint(cp));
    case "S": return !matchShorthand("s", cp, unicodeWord);
  }
}

function evalClassNode(
  node: Extract<AstNode, { type: "class" }>,
  cp: number,
): boolean {
  if (!node.multiline && cp === 10 && node.negated) {
    return false;
  }
  const target = node.insensitive ? foldCp(cp, node.unicode) : cp;
  let matched = false;
  for (let i = 0; i < node.items.length; i++) {
    const item = node.items[i]!;
    if (item.kind === "char") {
      const icp = node.insensitive ? foldCp(item.cp, node.unicode) : item.cp;
      if (target === icp) {
        matched = true;
        break;
      }
    } else if (item.kind === "range") {
      if (node.insensitive) {
        // Case mappings need not preserve range order (for example [à-ā]).
        const upper = String.fromCodePoint(target).toUpperCase();
        const upperCp = upper.codePointAt(0)!;
        if ((cp >= item.lo && cp <= item.hi)
          || (target >= item.lo && target <= item.hi)
          || (upper.length === String.fromCodePoint(upperCp).length && foldCp(upperCp, node.unicode) === target
            && upperCp >= item.lo && upperCp <= item.hi)) {
          matched = true;
          break;
        }
      } else if (cp >= item.lo && cp <= item.hi) {
        matched = true;
        break;
      }
    } else if (item.kind === "shorthand") {
      if (matchShorthand(item.id, cp, item.unicode)) {
        matched = true;
        break;
      }
    } else if (item.kind === "unicode") {
      if (item.matcher(String.fromCodePoint(cp)) !== item.negated) {
        matched = true;
        break;
      }
    } else if (item.kind === "nested") {
      matched = evalClassNode(item.node, cp);
      if (matched) break;
    } else if (item.kind === "set") {
      const left = evalClassNode(item.left, cp);
      const right = evalClassNode(item.right, cp);
      matched = item.op === "&&" ? left && right : item.op === "--" ? left && !right : left !== right;
      if (matched) break;
    } else if (item.kind === "posix") {
      // Rust POSIX membership is ASCII, but its case-fold closure can include Unicode.
      if (matchPosixClass(item.name, item.unicodeFold ? target : cp, node.insensitive, item.unicode)) {
        matched = true;
        break;
      }
    }
  }
  return node.negated ? !matched : matched;
}

interface ParseOutcome {
  readonly ast: AstNode;
  readonly translatedEre: string;
  readonly needsVm: boolean;
  readonly hasCrossLinePotential: boolean;
  readonly hasLiteral: boolean;
  readonly hasUppercaseLiteral: boolean;
  readonly captureCount: number;
  readonly captureNames: ReadonlyMap<string, number>;
}

const VALID_POSIX_CLASSES = new Set([
  "alnum", "alpha", "ascii", "blank", "cntrl", "digit", "graph",
  "lower", "print", "punct", "space", "upper", "word", "xdigit",
]);

function escapeEreLiteral(ch: string): string {
  if ("\\.^$*+?()[]{}|".includes(ch)) return `\\${ch}`;
  return ch;
}

function parsePattern(
  pattern: string,
  kind: ErgonomicRegexConfig["kind"],
  bre: boolean,
  grepEre: boolean,
  insensitive: boolean,
  multiline: boolean,
  dotall: boolean,
  nullData: boolean,
  captures = false,
  captureOffset = 0,
  perl = false,
): ParseOutcome {
  let pos = 0;
  let anchorMultiline = kind === "rg" || multiline;
  let unicode = true;
  let crlf = false;
  let ungreedy = false;
  let ignoreWhitespace = false;
  let noAutoCapture = false;
  let classOperations = 0;
  let needsVm = false;
  let hasCrossLinePotential = dotall;
  let hasLiteral = false;
  let hasUppercaseLiteral = false;
  let captureCount = captureOffset;
  const closedCaptures = new Set<number>();
  const captureNames = new Map<string, number>();
  const references: (number | string)[] = [];

  function skipIgnored(inClass = false): void {
    if (!ignoreWhitespace || (perl && inClass)) return;
    while (pos < pattern.length) {
      if (perl ? isAsciiSpaceCp(pattern.codePointAt(pos)!) : matchShorthand("s", pattern.codePointAt(pos)!, true)) pos++;
      else if (pattern[pos] === "#") {
        while (pos < pattern.length && pattern[pos] !== "\n") pos++;
      } else break;
    }
  }

  function literalEscape(esc: string): number {
    if (kind === "rg") {
      if (esc === "a") return 7;
      if (esc === "f") return 12;
      if (esc === "v") return 11;
      if ((esc >= "a" && esc <= "z") || (esc >= "A" && esc <= "Z")) {
        throw new SearchError(`unsupported regex escape '\\${esc}'`);
      }
    }
    if (esc === "\n") {
      if (!multiline) throw new SearchError("unsupported ERE literal newline without --multiline (-U)");
      needsVm = true;
      hasCrossLinePotential = true;
    }
    return esc.codePointAt(0)!;
  }

  function readHexEscape(esc: string): number {
    const width = esc === "u" ? 4 : esc === "U" ? 8 : 2;
    const braced = pattern[pos] === "{";
    let digits = "";
    if (braced) pos++;
    while (pos < pattern.length) {
      skipIgnored();
      if (braced ? pattern[pos] === "}" : digits.length === width) break;
      if (pos === pattern.length) break;
      digits += pattern[pos++]!;
    }
    if (digits.length === 0 || (braced ? pattern[pos++] !== "}" : digits.length !== width)
      || [...digits].some(ch => !"0123456789abcdefABCDEF".includes(ch))) {
      throw new SearchError(`invalid hexadecimal escape: expected ${width} hex digits or {hex digits}`);
    }
    const cp = Number.parseInt(digits, 16);
    if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
      throw new SearchError("invalid hexadecimal escape: expected a Unicode scalar value");
    }
    if (!unicode && cp > 255) throw new SearchError("hexadecimal escape exceeds byte range with Unicode disabled");
    needsVm = true;
    if (/\p{Uppercase}/u.test(String.fromCodePoint(cp))) hasUppercaseLiteral = true;
    if (cp === 10) hasCrossLinePotential = true;
    return cp;
  }

  function readUnicodeProperty(negated: boolean): ClassItem {
    if (!unicode) throw new SearchError("Unicode property requires Unicode mode");
    const braced = pattern[pos] === "{";
    let name = "";
    if (braced) {
      pos++;
      while (pos < pattern.length) {
        skipIgnored();
        if (pattern[pos] === "}" || pos === pattern.length) break;
        name += pattern[pos++]!;
      }
      if (pattern[pos++] !== "}") throw new SearchError("invalid Unicode property escape");
    } else name = pattern[pos++] ?? "";
    try {
      const matcher = unicodeProperty(name, insensitive);
      needsVm = true;
      if (matcher("\n") !== negated) hasCrossLinePotential = true;
      return { kind: "unicode", matcher, negated };
    } catch {
      throw new SearchError(`unknown Unicode property '${name}'`);
    }
  }

  function parseBracket(): { node: Extract<AstNode, { type: "class" }>; ere: string } {
    skipIgnored(true);
    let negated = false;
    let ereInner = "";
    if (pos < pattern.length && pattern[pos] === "^") {
      negated = true;
      ereInner += "^";
      pos++;
      if (multiline) hasCrossLinePotential = true;
    }
    let items: ClassItem[] = [];
    let first = true;
    let left: Extract<AstNode, { type: "class" }> | undefined;
    let operator: "&&" | "--" | "~~" | undefined;
    const union = (): Extract<AstNode, { type: "class" }> => ({ type: "class", negated: false, items, insensitive, multiline: true, unicode });
    const finishOperand = (): void => {
      if (left && operator) items = [{ kind: "set", op: operator, left, right: union() }];
    };

    const readClassAtom = (): { item: ClassItem; ereText: string; isSingleChar: boolean; cp?: number } => {
      const ch = pattern[pos]!;
      if (ch === "[" && (pattern[pos + 1] === ":" || pattern[pos + 1] === "." || pattern[pos + 1] === "=")) {
        const kindChar = pattern[pos + 1]!;
        const closeIdx = pattern.indexOf(`${kindChar}]`, pos + 2);
        if (closeIdx < 0) throw new SearchError("invalid ERE: unclosed character class");
        const name = pattern.slice(pos + 2, closeIdx);
        if (kindChar !== ":") {
          if (kind !== "grep" || perl) throw new SearchError("unsupported ERE collating or equivalence class");
          if (Array.from(name).length !== 1) throw new SearchError("invalid ERE collating element");
          const cp = name.codePointAt(0)!;
          pos = closeIdx + 2;
          needsVm = true;
          return { item: { kind: "char", cp }, ereText: "", isSingleChar: true, cp };
        }
        if (!VALID_POSIX_CLASSES.has(name)) {
          throw new SearchError(`invalid ERE character class [:${name}:]`);
        }
        if (name === "space") hasCrossLinePotential = true;
        pos = closeIdx + 2;
        const unicodeFold = kind === "rg" && !perl && unicode;
        const unicodeClass = kind === "grep" && !perl && (name === "alpha" || name === "alnum" || name === "lower" || name === "upper");
        if (unicodeClass) needsVm = true;
        return { item: { kind: "posix", name, unicode: unicodeClass, unicodeFold }, ereText: `[:${name}:]`, isSingleChar: false };
      }
      if (ch === "[" && kind === "rg" && !perl) {
        if (++classOperations > 256) throw new SearchError("character class nesting limit exceeded");
        pos++;
        needsVm = true;
        return { item: { kind: "nested", node: parseBracket().node }, ereText: "", isSingleChar: false };
      }
      if (ch === "\\") {
        pos++;
        if (pos >= pattern.length) throw new SearchError("invalid ERE: trailing backslash in bracket expression");
        const esc = pattern[pos++]!;
        if (kind === "rg" && "dDwWsS".includes(esc)) needsVm = true;
        if ((kind === "rg" || perl) && (esc === "x" || !perl && (esc === "u" || esc === "U"))) {
          const cp = readHexEscape(esc);
          return { item: { kind: "char", cp }, ereText: "", isSingleChar: true, cp };
        }
        if ((kind === "rg" || perl) && (esc === "p" || esc === "P")) {
          return { item: readUnicodeProperty(esc === "P"), ereText: "", isSingleChar: false };
        }
        if (esc === "d") return { item: { kind: "shorthand", id: "d", unicode: unicode && kind === "rg" }, ereText: "0-9", isSingleChar: false };
        if (esc === "w") return { item: { kind: "shorthand", id: "w", unicode: unicode && kind === "rg" }, ereText: "[:alnum:]_", isSingleChar: false };
        if (esc === "s") {
          hasCrossLinePotential = true;
          return { item: { kind: "shorthand", id: "s", unicode: unicode && kind === "rg" }, ereText: "[:space:]", isSingleChar: false };
        }
        if (esc === "D" || esc === "W" || esc === "S") {
          needsVm = true;
          hasCrossLinePotential = true;
          return { item: { kind: "shorthand", id: esc, unicode: unicode && kind === "rg" }, ereText: "", isSingleChar: false };
        }
        if (esc === "t") return { item: { kind: "char", cp: 9 }, ereText: "\t", isSingleChar: true, cp: 9 };
        if (esc === "r") return { item: { kind: "char", cp: 13 }, ereText: "\r", isSingleChar: true, cp: 13 };
        if (esc === "n") {
          if (!multiline && !(kind === "rg" && nullData) && !(kind === "grep" && perl)) throw new SearchError("unsupported ERE '\\n' escape without --multiline (-U)");
          needsVm = true;
          hasCrossLinePotential = true;
          return { item: { kind: "char", cp: 10 }, ereText: "", isSingleChar: true, cp: 10 };
        }
        const cp = literalEscape(esc);
        if (/\p{Uppercase}/u.test(String.fromCodePoint(cp))) hasUppercaseLiteral = true;
        return { item: { kind: "char", cp }, ereText: esc === "]" || esc === "\\" || esc === "^" || esc === "-" ? `\\${esc}` : String.fromCodePoint(cp), isSingleChar: true, cp };
      }
      const cp = pattern.codePointAt(pos)!;
      const charStr = String.fromCodePoint(cp);
      if (cp === 10) {
        if (!multiline) throw new SearchError("unsupported ERE literal newline without --multiline (-U)");
        needsVm = true;
        hasCrossLinePotential = true;
      }
      if (!unicode && cp > 127) throw new SearchError("non-ASCII literal with Unicode disabled");
      pos += charStr.length;
      if (/\p{Uppercase}/u.test(String.fromCodePoint(cp))) hasUppercaseLiteral = true;
      return { item: { kind: "char", cp }, ereText: charStr, isSingleChar: true, cp };
    };

    while (pos < pattern.length) {
      skipIgnored(true);
      if (pattern[pos] === "]" && !first) {
        pos++;
        finishOperand();
        return {
          // LF is data inside a NUL record, independently of dotall and -U.
          node: { type: "class", negated, items, insensitive, multiline: multiline || nullData, unicode },
          ere: `[${ereInner}]`,
        };
      }
      if (pos === pattern.length) break;
      const op = pattern.slice(pos, pos + 2);
      if (kind === "rg" && !perl && (op === "&&" || op === "--" || op === "~~")) {
        if (++classOperations > 256) throw new SearchError("character class operation limit exceeded");
        needsVm = true;
        finishOperand();
        left = union();
        operator = op;
        items = [];
        pos += 2;
        first = false;
        continue;
      }
      first = false;
      const startAtom = readClassAtom();
      if (startAtom.isSingleChar) hasLiteral = true;
      skipIgnored(true);
      if (pos + 1 < pattern.length && pattern[pos] === "-" && pattern[pos + 1] !== "]"
        && !(kind === "rg" && !perl && pattern[pos + 1] === "-")) {
        pos++;
        skipIgnored(true);
        if (pattern[pos] === "]") {
          hasLiteral = true;
          items.push(startAtom.item, { kind: "char", cp: 45 });
          ereInner += `${startAtom.ereText}-`;
          continue;
        }
        const endAtom = readClassAtom();
        if (!startAtom.isSingleChar || !endAtom.isSingleChar || startAtom.cp === undefined || endAtom.cp === undefined || startAtom.cp > endAtom.cp) {
          throw new SearchError("invalid ERE character range");
        }
        items.push({ kind: "range", lo: startAtom.cp, hi: endAtom.cp });
        ereInner += `${startAtom.ereText}-${endAtom.ereText}`;
      } else {
        items.push(startAtom.item);
        ereInner += startAtom.ereText;
      }
    }
    throw new SearchError("invalid ERE: unclosed bracket expression");
  }

  function parseQuantifierBounds(): { min: number; max: number } {
    const closeSeq = bre ? "\\}" : "}";
    let body = "";
    while (pos < pattern.length) {
      skipIgnored();
      if (pattern.startsWith(closeSeq, pos) || pos === pattern.length) break;
      body += pattern[pos++]!;
    }
    if (!pattern.startsWith(closeSeq, pos)) throw new SearchError("invalid ERE: unclosed repetition interval");
    pos += closeSeq.length;
    if (!/^\d+(?:,\d*)?$/u.test(body) && !(grepEre && /^,\d*$/u.test(body))) {
      throw new SearchError(`invalid ERE repetition interval '{${body}}'`);
    }
    const parts = body.split(",");
    const min = Number(parts[0]!);
    const max = parts.length === 1 ? min : parts[1] === "" ? Infinity : Number(parts[1]!);
    if (!Number.isSafeInteger(min) || (max !== Infinity && (!Number.isSafeInteger(max) || max < min))) {
      throw new SearchError(`invalid ERE repetition bounds '{${body}}'`);
    }
    if (min > 1000 || (max !== Infinity && max > 1000)) needsVm = true;
    return { min, max };
  }

  function parseAlternation(inGroup: boolean): { node: AstNode; ere: string } {
    const branches: AstNode[] = [];
    const ereBranches: string[] = [];
    while (true) {
      const branch = parseSequence(inGroup);
      branches.push(branch.node);
      ereBranches.push(branch.ere);
      if (bre) {
        if (pos + 1 < pattern.length && pattern[pos] === "\\" && pattern[pos + 1] === "|") {
          pos += 2;
          continue;
        }
      } else {
        if (pos < pattern.length && pattern[pos] === "|") {
          pos++;
          continue;
        }
      }
      break;
    }
    if (branches.length === 1) return { node: branches[0]!, ere: ereBranches[0]! };
    for (const b of branches) {
      if (b.type === "empty") needsVm = true;
    }
    return { node: { type: "alt", branches }, ere: ereBranches.join("|") };
  }

  function readReference(reference: string): number | string {
    let target: number | string = reference;
    const signed = reference[0] === "+" || reference[0] === "-";
    const digits = signed ? reference.slice(1) : reference;
    if (digits.length && [...digits].every(ch => ch >= "0" && ch <= "9")) {
      target = Number(reference);
      if (signed) target += captureCount + (reference[0] === "-" ? 1 : 0);
      if (!Number.isSafeInteger(target) || target <= captureOffset) throw new SearchError("invalid PCRE group reference");
    }
    references.push(target);
    return target;
  }

  function makeLook(child: AstNode, negative: boolean, behind: boolean): AstNode {
    if (!behind) return { type: "look", child, negative, behind: undefined };
    const branches = child.type === "alt" ? child.branches : [child];
    const looks: AstNode[] = branches.map(branch => {
      const length = scalarLengthBounds(branch);
      if (length === undefined || (length.min !== length.max && length.max > 255)) {
        throw new SearchError("unsupported PCRE variable-length lookbehind: maximum must be bounded to 255 scalars");
      }
      return { type: "look", child: branch, negative, behind: length };
    });
    return looks.length === 1 ? looks[0]! : negative ? { type: "seq", children: looks } : { type: "alt", branches: looks };
  }

  function readNamedBackreference(terminator: string): AstNode {
    const end = pattern.indexOf(terminator, pos);
    if (end < 0 || end === pos) throw new SearchError("invalid PCRE named backreference");
    const reference = pattern.slice(pos, end);
    references.push(reference);
    pos = end + 1;
    needsVm = true;
    return { type: "backref", reference, insensitive };
  }

  function parseGroup(): { node: AstNode; ere: string } | undefined {
    pos++;
    const enclosing = { insensitive, anchorMultiline, dotall, unicode, crlf, ungreedy, ignoreWhitespace, noAutoCapture };
    let capturing = !noAutoCapture;
    let atomic = false;
    let look: { negative: boolean; behind: boolean } | undefined;
    let name: string | undefined;
    if (pattern[pos] === "?") {
      pos++;
      if (perl && pattern[pos] === ">") {
        pos++;
        atomic = true;
        capturing = false;
        needsVm = true;
      } else if (perl && pattern[pos] === "(") {
        pos++;
        needsVm = true;
        let condition: number | string | AstNode;
        if (pattern[pos] === "?") {
          pos--;
          const assertion = parseGroup();
          if (!assertion || !(assertion.node.type === "look" || assertion.node.type === "alt" || assertion.node.type === "seq")) {
            throw new SearchError("invalid PCRE assertion condition");
          }
          condition = assertion.node;
        } else {
          const end = pattern.indexOf(")", pos);
          if (end < 0) throw new SearchError("unclosed PCRE condition");
          let reference = pattern.slice(pos, end);
          if ((reference.startsWith("<") && reference.endsWith(">")) || (reference.startsWith("'") && reference.endsWith("'"))) reference = reference.slice(1, -1);
          condition = reference === "DEFINE" || reference === "R" ? reference : readReference(reference);
          pos = end + 1;
        }
        const yes = parseSequence(true);
        let no: AstNode = { type: "empty" };
        if (pattern[pos] === "|") { pos++; no = parseSequence(true).node; }
        if (pattern[pos++] !== ")") throw new SearchError("invalid PCRE conditional branches");
        ({ insensitive, anchorMultiline, dotall, unicode, crlf, ungreedy, ignoreWhitespace, noAutoCapture } = enclosing);
        return { node: { type: "condition", condition, yes: yes.node, no }, ere: "" };
      } else if (perl && pattern.startsWith("P=", pos)) {
        pos += 2;
        return { node: readNamedBackreference(")"), ere: "" };
      } else if (perl && (pattern[pos] === "R" || pattern[pos] === "&" || pattern.startsWith("P>", pos)
        || "0123456789".includes(pattern[pos] ?? " ")
        || ((pattern[pos] === "+" || pattern[pos] === "-") && "0123456789".includes(pattern[pos + 1] ?? " ")))) {
        const end = pattern.indexOf(")", pos);
        if (end < 0) throw new SearchError("unclosed PCRE subroutine call");
        let reference = pattern.slice(pos, end);
        if (reference.startsWith("&")) reference = reference.slice(1);
        else if (reference.startsWith("P>")) reference = reference.slice(2);
        const target = reference === "R" || reference === "0" ? 0 : readReference(reference);
        pos = end + 1;
        needsVm = true;
        return { node: { type: "call", reference: target }, ere: "" };
      } else if ((perl ? "imsUnx-" : kind === "rg" ? "imsRUux-" : "ims-").includes(pattern[pos] ?? " ")) {
        needsVm = true;
        capturing = false;
        let enabled = true;
        let count = 0;
        const seen = new Set<string>();
        while (pos < pattern.length && pattern[pos] !== ":" && pattern[pos] !== ")") {
          const flag = pattern[pos++]!;
          if (flag === "-" && enabled) { enabled = false; count = 0; continue; }
          if (seen.has(flag)) throw new SearchError("duplicate inline regular expression flag");
          seen.add(flag);
          if (flag === "i") insensitive = enabled;
          else if (flag === "m") anchorMultiline = enabled;
          else if (flag === "s") dotall = enabled;
          else if ((kind === "rg" || perl) && flag === "U") ungreedy = enabled;
          else if ((kind === "rg" || perl) && flag === "x") ignoreWhitespace = enabled;
          else if (perl && flag === "n") noAutoCapture = enabled;
          else if (kind === "rg" && !perl && flag === "u") unicode = enabled;
          else if (kind === "rg" && !perl && flag === "R") crlf = enabled;
          else throw new SearchError("unsupported inline regular expression flag");
          count++;
        }
        if (!count) throw new SearchError("empty inline regular expression flags");
        if (pattern[pos] === ")") { pos++; return undefined; }
        if (pattern[pos++] !== ":") throw new SearchError("unterminated inline regular expression flags");
      } else if (pattern[pos] === ":") {
        pos++;
        capturing = false;
      } else if (pattern[pos] === "=" || pattern[pos] === "!" || (pattern[pos] === "<" && (pattern[pos + 1] === "=" || pattern[pos + 1] === "!"))) {
        if (!perl) throw new SearchError("unsupported ERE lookaround");
        needsVm = true;
        capturing = false;
        const behind = pattern[pos] === "<";
        if (behind) pos++;
        look = { behind, negative: pattern[pos++] === "!" };
      } else if (pattern[pos] === "<" || pattern.startsWith("P<", pos)) {
        capturing = true;
        pos += pattern[pos] === "<" ? 1 : 2;
        const end = pattern.indexOf(">", pos);
        name = pattern.slice(pos, end);
        if (end < 0 || !/^[\p{L}_][\p{L}\p{N}_.[\]]*$/u.test(name) || captureNames.has(name)) {
          throw new SearchError("invalid ERE capture name");
        }
        pos = end + 1;
      } else {
        throw new SearchError("unsupported ERE group syntax");
      }
    }
    const index = capturing ? ++captureCount : 0;
    if (name !== undefined) captureNames.set(name, index);
    const inner = parseAlternation(true);
    ({ insensitive, anchorMultiline, dotall, unicode, crlf, ungreedy, ignoreWhitespace, noAutoCapture } = enclosing);
    if (pos >= pattern.length || pattern[pos] !== ")") {
      throw new SearchError("invalid ERE: unclosed '('");
    }
    pos++;
    if (inner.node.type === "empty") needsVm = true;
    if (capturing) closedCaptures.add(index);
    let atomNode: AstNode = (captures || perl || grepEre) && capturing ? { type: "capture", child: inner.node, index } : inner.node;
    // Preserve top-level branch boundaries for lookbehind width limits.
    if (perl && !capturing && inner.node.type === "alt") atomNode = { type: "seq", children: [inner.node] };
    if (look) atomNode = makeLook(inner.node, look.negative, look.behind);
    if (atomic) atomNode = { type: "atomic", child: atomNode };
    return { node: atomNode, ere: `(${inner.ere})` };
  }

  function parseSequence(inGroup: boolean): { node: AstNode; ere: string } {
    const nodes: AstNode[] = [];
    const eres: string[] = [];
    const start = pos;

    while (pos < pattern.length) {
      skipIgnored();
      if (pos === pattern.length) break;
      if (bre) {
        if (pos + 1 < pattern.length && pattern[pos] === "\\") {
          const next = pattern[pos + 1]!;
          if (next === "|" || next === ")") break;
        }
      } else {
        const ch = pattern[pos]!;
        if (ch === "|" || (ch === ")" && inGroup)) break;
        if (ch === ")" && !inGroup) throw new SearchError("invalid ERE: unmatched ')'");
      }

      let atomNode: AstNode;
      let atomEre: string;
      let quantifiable = true;

      const ch = pattern[pos]!;
      if (ch === "^" && (!bre || pos === start)) {
        pos++;
        atomNode = { type: "assert", kind: "bol", multiline: anchorMultiline, crlf };
        if (multiline && (!anchorMultiline || crlf)) hasCrossLinePotential = true;
        atomEre = "^";
        quantifiable = false;
      } else if (ch === "$" && (!bre || pos + 1 === pattern.length || pattern.startsWith("\\|", pos + 1) || (inGroup && pattern.startsWith("\\)", pos + 1)))) {
        pos++;
        atomNode = { type: "assert", kind: "eol", multiline: anchorMultiline, crlf };
        if (multiline && (!anchorMultiline || crlf)) hasCrossLinePotential = true;
        atomEre = "$";
        quantifiable = false;
      } else if (ch === ".") {
        pos++;
        atomNode = { type: "dot", dotall, nullData, unicode, crlf };
        if (dotall || crlf) hasCrossLinePotential = true;
        atomEre = ".";
      } else if (ch === "[") {
        pos++;
        const br = parseBracket();
        atomNode = br.node;
        atomEre = br.ere;
      } else if (!bre && ch === "(") {
        const group = parseGroup();
        if (!group) continue;
        atomNode = group.node;
        atomEre = group.ere;
        quantifiable = atomNode.type !== "look";
      } else if (!bre && (ch === "*" || ch === "+" || ch === "?" || (ch === "{" && !grepEre))) {
        throw new SearchError(`invalid ERE: unexpected quantifier '${ch}'`);
      } else if (bre && ch === "*") {
        if (pos === start || (pos === start + 1 && pattern[start] === "^")) {
          pos++;
          atomNode = { type: "literal", unicode, cp: 42, insensitive };
          atomEre = "\\*";
        } else {
          throw new SearchError("invalid BRE: unexpected '*'");
        }
      } else if (ch === "\\") {
        pos++;
        if (pos >= pattern.length) throw new SearchError("invalid ERE: trailing backslash");
        const esc = pattern[pos++]!;
        if (kind === "rg" && "dDwWsS".includes(esc)) needsVm = true;
        if (esc >= "1" && esc <= "9") {
          if (!perl && !grepEre && !bre) throw new SearchError("unsupported ERE backreference");
          const index = Number(esc) + captureOffset;
          if (index > captureCount || (grepEre || bre) && !closedCaptures.has(index)) throw new SearchError("invalid backreference");
          needsVm = true;
          atomNode = { type: "backref", reference: index, insensitive };
          atomEre = "";
        } else if (perl && (esc === "k" || esc === "g")) {
          const opener = pattern[pos++]!;
          if (opener !== "{" && !(esc === "k" && (opener === "<" || opener === "'"))) {
            throw new SearchError("unsupported PCRE backreference syntax");
          }
          atomNode = readNamedBackreference(opener === "{" ? "}" : opener === "<" ? ">" : "'");
          atomEre = "";
        } else if (bre && esc === "(") {
          const index = ++captureCount;
          const inner = parseAlternation(true);
          if (pos + 1 >= pattern.length || pattern[pos] !== "\\" || pattern[pos + 1] !== ")") {
            throw new SearchError("invalid BRE: unclosed '\\('");
          }
          pos += 2;
          if (inner.node.type === "empty") needsVm = true;
          closedCaptures.add(index);
          atomNode = { type: "capture", child: inner.node, index };
          atomEre = `(${inner.ere})`;
        } else if (bre && esc === ")") {
          throw new SearchError("invalid BRE: unmatched '\\)'");
        } else if ((kind === "rg" || perl) && (esc === "A" || esc === "z")) {
          needsVm = true;
          hasCrossLinePotential = true;
          atomNode = { type: "assert", kind: esc === "A" ? "bol" : "eol", multiline: false };
          atomEre = "";
          quantifiable = false;
        } else if (perl && esc === "K") {
          needsVm = true;
          atomNode = { type: "reset" };
          atomEre = "";
          quantifiable = false;
        } else if ((kind === "rg" || perl) && (esc === "x" || !perl && (esc === "u" || esc === "U"))) {
          atomNode = { type: "literal", unicode, cp: readHexEscape(esc), insensitive };
          atomEre = "";
        } else if ((kind === "rg" || perl) && (esc === "p" || esc === "P")) {
          atomNode = { type: "class", negated: false, items: [readUnicodeProperty(esc === "P")], insensitive, multiline, unicode };
          atomEre = "";
        } else if (perl && esc === "Q") {
          needsVm = true;
          const literals: AstNode[] = [];
          while (pos < pattern.length && !pattern.startsWith("\\E", pos)) {
            const cp = pattern.codePointAt(pos)!;
            pos += String.fromCodePoint(cp).length;
            if (/\p{Uppercase}/u.test(String.fromCodePoint(cp))) hasUppercaseLiteral = true;
            if (cp === 10) {
              if (!multiline) throw new SearchError("unsupported ERE literal newline without --multiline (-U)");
              hasCrossLinePotential = true;
            }
            literals.push({ type: "literal", unicode, cp, insensitive });
          }
          if (pattern.startsWith("\\E", pos)) pos += 2;
          const last = literals.pop();
          if (!last) continue;
          for (const literal of literals) nodes.push(literal);
          atomNode = last;
          atomEre = "";
        } else if (perl && esc === "E") {
          continue;
        } else if (esc === "d") {
          atomNode = { type: "class", negated: false, items: [{ kind: "shorthand", id: "d", unicode: unicode && kind === "rg" }], insensitive: false, multiline, unicode };
          atomEre = "[0-9]";
        } else if (esc === "D") {
          hasCrossLinePotential = true;
          atomNode = { type: "class", negated: false, items: [{ kind: "shorthand", id: "D", unicode: unicode && kind === "rg" }], insensitive: false, multiline, unicode };
          atomEre = "[^0-9]";
        } else if (esc === "w") {
          atomNode = { type: "class", negated: false, items: [{ kind: "shorthand", id: "w", unicode: unicode && kind === "rg" }], insensitive: false, multiline, unicode };
          atomEre = "[[:alnum:]_]";
        } else if (esc === "W") {
          hasCrossLinePotential = true;
          atomNode = { type: "class", negated: false, items: [{ kind: "shorthand", id: "W", unicode: unicode && kind === "rg" }], insensitive: false, multiline, unicode };
          atomEre = "[^[:alnum:]_]";
        } else if (esc === "s") {
          hasCrossLinePotential = true;
          atomNode = { type: "class", negated: false, items: [{ kind: "shorthand", id: "s", unicode: unicode && kind === "rg" }], insensitive: false, multiline, unicode };
          atomEre = "[[:space:]]";
        } else if (esc === "S") {
          hasCrossLinePotential = true;
          atomNode = { type: "class", negated: false, items: [{ kind: "shorthand", id: "S", unicode: unicode && kind === "rg" }], insensitive: false, multiline, unicode };
          atomEre = "[^[:space:]]";
        } else if (esc === "b") {
          needsVm = true;
          atomNode = { type: "assert", kind: "wb", unicode: unicode && kind === "rg" };
          atomEre = "";
          quantifiable = false;
        } else if (esc === "B") {
          needsVm = true;
          atomNode = { type: "assert", kind: "nwb", unicode: unicode && kind === "rg" };
          atomEre = "";
          quantifiable = false;
        } else if (esc === "<") {
          needsVm = true;
          atomNode = { type: "assert", kind: "bow", unicode: unicode && kind === "rg" };
          atomEre = "";
          quantifiable = false;
        } else if (esc === ">") {
          needsVm = true;
          atomNode = { type: "assert", kind: "eow", unicode: unicode && kind === "rg" };
          atomEre = "";
          quantifiable = false;
        } else if (esc === "t") {
          atomNode = { type: "literal", unicode, cp: 9, insensitive: false };
          atomEre = "\t";
        } else if (esc === "r") {
          atomNode = { type: "literal", unicode, cp: 13, insensitive: false };
          atomEre = "\r";
        } else if (esc === "n") {
          if (!multiline && !(kind === "rg" && nullData) && !(kind === "grep" && perl)) throw new SearchError("unsupported ERE '\\n' escape without --multiline (-U)");
          needsVm = true;
          hasCrossLinePotential = true;
          atomNode = { type: "literal", unicode, cp: 10, insensitive: false };
          atomEre = "";
        } else {
          const cp = literalEscape(esc);
          if (/\p{Uppercase}/u.test(String.fromCodePoint(cp))) hasUppercaseLiteral = true;
          atomNode = { type: "literal", unicode, cp, insensitive };
          atomEre = escapeEreLiteral(String.fromCodePoint(cp));
        }
      } else {
        const cp = pattern.codePointAt(pos)!;
        const charStr = String.fromCodePoint(cp);
        if (cp === 10) {
          if (!multiline) throw new SearchError("unsupported ERE literal newline without --multiline (-U)");
          needsVm = true;
          hasCrossLinePotential = true;
        }
        pos += charStr.length;
        if (/\p{Uppercase}/u.test(String.fromCodePoint(cp))) hasUppercaseLiteral = true;
        // Raw UTF-8 literals remain exact byte sequences when Unicode is disabled.
        atomNode = { type: "literal", unicode: unicode || cp > 127, cp, insensitive: insensitive && (unicode || cp < 128) };
        atomEre = escapeEreLiteral(charStr);
      }

      if (atomNode.type === "literal") hasLiteral = true;

      // NUL record splitting must not hide consumed bytes or invent LF anchors.
      if (nullData && (atomNode.type === "dot"
        || atomNode.type === "literal" && atomNode.cp === 0
        || atomNode.type === "class" && evalClassNode(atomNode, 0)
        || atomNode.type === "assert" && (atomNode.kind === "bol" || atomNode.kind === "eol"))) {
        hasCrossLinePotential = true;
      }

      while (pos < pattern.length) {
        skipIgnored();
        let min = -1;
        let max = -1;
        let qEre = "";
        if (bre) {
          if (pattern[pos] === "*") {
            if (!quantifiable && ch === "^") break;
            pos++;
            min = 0; max = Infinity; qEre = "*";
          } else if (pos + 1 < pattern.length && pattern[pos] === "\\") {
            const next = pattern[pos + 1]!;
            if (next === "+") { pos += 2; min = 1; max = Infinity; qEre = "+"; }
            else if (next === "?") { pos += 2; min = 0; max = 1; qEre = "?"; }
            else if (next === "{") {
              pos += 2;
              const b = parseQuantifierBounds();
              min = b.min; max = b.max;
              qEre = `{${min}${max === min ? "" : max === Infinity ? "," : `,${max}`}}`;
            } else break;
          } else break;
        } else {
          const qch = pattern[pos]!;
          if (qch === "*") { pos++; min = 0; max = Infinity; qEre = "*"; }
          else if (qch === "+") { pos++; min = 1; max = Infinity; qEre = "+"; }
          else if (qch === "?") { pos++; min = 0; max = 1; qEre = "?"; }
          else if (qch === "{") {
            if (grepEre) {
              let end = pos + 1;
              while (pattern[end] !== undefined && pattern[end]! >= "0" && pattern[end]! <= "9") end++;
              if (pattern[end] === ",") {
                end++;
                while (pattern[end] !== undefined && pattern[end]! >= "0" && pattern[end]! <= "9") end++;
              }
              if (pattern[end] !== "}") break;
            }
            pos++;
            const b = parseQuantifierBounds();
            min = b.min; max = b.max;
            qEre = `{${min}${max === min ? "" : max === Infinity ? "," : `,${max}`}}`;
          } else break;
        }

        if (!quantifiable) {
          throw new SearchError("invalid ERE: assertion cannot be quantified");
        }
        skipIgnored();
        let lazy = ungreedy;
        if (!bre && !grepEre && pos < pattern.length && pattern[pos] === "?") {
          pos++;
          lazy = !lazy;
          needsVm = true;
        }
        atomEre = `${atomNode.type === "rep" ? `(${atomEre})` : atomEre}${qEre}`;
        atomNode = { type: "rep", child: atomNode, min, max, lazy };
        if (perl && pattern[pos] === "+") {
          pos++;
          needsVm = true;
          atomNode = { type: "atomic", child: atomNode };
        }
      }

      nodes.push(atomNode);
      eres.push(atomEre);
    }

    if (nodes.length === 0) return { node: { type: "empty" }, ere: "" };
    if (nodes.length === 1) return { node: nodes[0]!, ere: eres[0]! };
    return { node: { type: "seq", children: nodes }, ere: eres.join("") };
  }

  const parsed = parseAlternation(false);
  if (pos < pattern.length) {
    throw new SearchError("invalid ERE: unexpected trailing tokens");
  }
  for (const reference of references) {
    if (typeof reference === "number" ? reference > captureCount : !captureNames.has(reference)) {
      throw new SearchError("invalid PCRE group reference");
    }
  }
  if (multiline && hasCrossLinePotential) {
    needsVm = true;
  }
  return {
    ast: parsed.node,
    translatedEre: parsed.ere,
    needsVm,
    hasCrossLinePotential,
    hasLiteral,
    hasUppercaseLiteral,
    captureCount,
    captureNames,
  };
}

// Lookbehind lengths count Unicode scalars, while match offsets remain bytes.
function scalarLengthBounds(node: AstNode): { min: number; max: number } | undefined {
  switch (node.type) {
    case "empty": case "assert": case "look": return { min: 0, max: 0 };
    case "reset": case "backref": case "call": case "condition": return undefined;
    case "literal": case "dot": case "class": return { min: 1, max: 1 };
    case "atomic": case "capture": return scalarLengthBounds(node.child);
    case "seq": case "alt": {
      let min = node.type === "seq" ? 0 : Infinity;
      let max = 0;
      for (const child of node.type === "seq" ? node.children : node.branches) {
        const length = scalarLengthBounds(child);
        if (length === undefined) return undefined;
        min = node.type === "seq" ? min + length.min : Math.min(min, length.min);
        max = node.type === "seq" ? max + length.max : Math.max(max, length.max);
      }
      return Number.isSafeInteger(max) ? { min, max } : undefined;
    }
    case "rep": {
      const length = scalarLengthBounds(node.child);
      if (!length || !Number.isSafeInteger(node.max * length.max)) return undefined;
      return { min: length.min * node.min, max: length.max * node.max };
    }
  }
}

type NfaInst =
  | { readonly op: "atomic-start" | "atomic-end"; readonly out: number }
  | { readonly op: "call"; readonly target: number; readonly out: number }
  | { readonly op: "return" }
  | { readonly op: "condition"; readonly condition: number | "DEFINE" | "R" | AstNode; readonly out1: number; readonly out2: number }
  | { readonly op: "backref"; readonly index: number; readonly insensitive: boolean; readonly out: number }
  | { readonly op: "look"; readonly node: Extract<AstNode, { type: "look" }>; readonly out: number }
  | { readonly op: "reset"; readonly out: number }
  | { readonly op: "accept" }
  | { readonly op: "jump"; readonly out: number }
  | { readonly op: "split"; readonly out1: number; readonly out2: number }
  | { readonly op: "save"; readonly slot: number; readonly out: number }
  | { readonly op: "assert"; readonly unicode?: boolean | undefined; readonly crlf?: boolean | undefined; readonly multiline?: boolean | undefined; readonly kind: "bol" | "eol" | "wb" | "nwb" | "bow" | "eow" | "nonword-before" | "nonword-after"; readonly out: number }
  | { readonly op: "literal"; readonly unicode?: boolean | undefined; readonly cp: number; readonly insensitive: boolean; readonly out: number }
  | { readonly op: "dot"; readonly unicode?: boolean | undefined; readonly crlf?: boolean | undefined; readonly dotall: boolean; readonly nullData: boolean; readonly out: number }
  | { readonly op: "class"; readonly node: Extract<AstNode, { type: "class" }>; readonly out: number };

function compileAstToNfa(root: AstNode, groups: ReadonlyMap<number, AstNode>, names: ReadonlyMap<string, number>, budget: { remaining: number }): NfaInst[] {
  const insts: NfaInst[] = [{ op: "jump", out: 0 }];
  const routines = new Map<number, number>();

  function emit(inst: NfaInst): number {
    const id = insts.length;
    if (--budget.remaining < 0) throw new SearchError("PCRE compilation limit exceeded");
    insts.push(inst);
    return id;
  }

  function build(node: AstNode, next: number): number {
    if (--budget.remaining < 0) throw new SearchError("PCRE compilation limit exceeded");
    switch (node.type) {
      case "atomic": {
        const end = emit({ op: "atomic-end", out: next });
        return emit({ op: "atomic-start", out: build(node.child, end) });
      }
      case "call": {
        const index = typeof node.reference === "number" ? node.reference : names.get(node.reference)!;
        let target = routines.get(index);
        if (target === undefined) {
          target = emit({ op: "jump", out: 0 });
          routines.set(index, target);
        }
        return emit({ op: "call", target, out: next });
      }
      case "condition": {
        const condition = typeof node.condition === "string" && node.condition !== "DEFINE" && node.condition !== "R"
          ? names.get(node.condition)! : node.condition;
        return emit({ op: "condition", condition, out1: build(node.yes, next), out2: build(node.no, next) });
      }
      case "backref": {
        const index = typeof node.reference === "number" ? node.reference : names.get(node.reference)!;
        return emit({ op: "backref", index, insensitive: node.insensitive, out: next });
      }
      case "empty":
        return next;
      case "look":
        return emit({ op: "look", node, out: next });
      case "reset":
        return emit({ op: "reset", out: next });
      case "literal":
        return emit({ op: "literal", cp: node.cp, insensitive: node.insensitive, unicode: node.unicode, out: next });
      case "dot":
        return emit({ op: "dot", dotall: node.dotall, nullData: node.nullData, unicode: node.unicode, crlf: node.crlf, out: next });
      case "class":
        return emit({ op: "class", node, out: next });
      case "assert":
        return emit({ op: "assert", kind: node.kind, multiline: node.multiline, unicode: node.unicode, crlf: node.crlf, out: next });
      case "capture": {
        const end = emit({ op: "save", slot: node.index * 2 + 1, out: next });
        return emit({ op: "save", slot: node.index * 2, out: build(node.child, end) });
      }
      case "seq": {
        let cur = next;
        for (let i = node.children.length - 1; i >= 0; i--) {
          cur = build(node.children[i]!, cur);
        }
        return cur;
      }
      case "alt": {
        let cur = build(node.branches[node.branches.length - 1]!, next);
        for (let i = node.branches.length - 2; i >= 0; i--) {
          const bStart = build(node.branches[i]!, next);
          cur = emit({ op: "split", out1: bStart, out2: cur });
        }
        return cur;
      }
      case "rep": {
        const { child, min, max, lazy } = node;
        let tail = next;
        if (max === Infinity) {
          const splitPlaceholder = emit({ op: "jump", out: next });
          const bodyStart = build(child, splitPlaceholder);
          insts[splitPlaceholder] = lazy
            ? { op: "split", out1: next, out2: bodyStart }
            : { op: "split", out1: bodyStart, out2: next };
          tail = splitPlaceholder;
        } else {
          for (let k = 0; k < max - min; k++) {
            const bodyStart = build(child, tail);
            tail = emit(
              lazy
                ? { op: "split", out1: tail, out2: bodyStart }
                : { op: "split", out1: bodyStart, out2: tail },
            );
          }
        }
        for (let k = 0; k < min; k++) {
          tail = build(child, tail);
        }
        return tail;
      }
    }
  }

  const acceptId = emit({ op: "accept" });
  insts[0] = { op: "jump", out: build(root, acceptId) };
  // Calls share one compiled body, including recursive and forward references.
  for (const [index, target] of routines) {
    const body = groups.get(index);
    if (!body) throw new SearchError("invalid PCRE group reference");
    insts[target] = { op: "jump", out: build(body, emit({ op: "return" })) };
  }
  return insts;
}

interface VmBudget {
  remaining: number;
  depth: number;
  readonly ledger?: EreLedger | undefined;
  readonly signal?: AbortSignal | undefined;
}

function chargeVmWork(budget: VmBudget, amount: number): Promise<void> | undefined {
  budget.remaining -= amount;
  if (budget.remaining < 0) throw new SearchError("PCRE execution limit exceeded");
  budget.ledger?.chargeWork(amount, budget.signal);
  return budget.ledger?.checkpoint(budget.signal);
}

interface DecodedSubject {
  readonly bytes: Uint8Array;
  readonly cps: Int32Array;
  readonly widths: Uint8Array;
  readonly length: number;
}

function* decodeUtf8Subject(bytes: Uint8Array, binaryText: boolean, budget: VmBudget): Generator<Promise<void>, DecodedSubject> {
  // Empty matches may start at any byte; consuming matches must step across
  // complete UTF-8 scalars. Continuation and invalid bytes remain nonconsuming.
  const len = bytes.length;
  budget.ledger?.charge("allocationUnits", len * 2, budget.signal);
  const cps = new Int32Array(len);
  const widths = new Uint8Array(len);
  cps.fill(-1);
  widths.fill(1);
  let i = 0;
  while (i < len) {
    budget.ledger?.chargeWork(1, budget.signal);
    if (budget.ledger && i % 256 === 0) {
      const checkpoint = budget.ledger.checkpoint(budget.signal);
      if (checkpoint) yield checkpoint;
    }
    const b0 = bytes[i]!;
    const width = b0 < 0x80 ? 1 : b0 >= 0xc2 && b0 <= 0xdf ? 2
      : b0 >= 0xe0 && b0 <= 0xef ? 3 : b0 >= 0xf0 && b0 <= 0xf4 ? 4 : 0;
    let valid = width !== 0 && i + width <= len;
    for (let j = 1; valid && j < width; j++) {
      const byte = bytes[i + j]!;
      valid = byte >= 0x80 && byte <= 0xbf && !(j === 1 && (
        b0 === 0xe0 && byte < 0xa0 || b0 === 0xed && byte >= 0xa0
        || b0 === 0xf0 && byte < 0x90 || b0 === 0xf4 && byte >= 0x90
      ));
    }
    if (!valid) { if (binaryText) cps[i] = 0xfffd; i++; continue; }
    let cp = width === 1 ? b0 : b0 & (0x7f >> width);
    for (let j = 1; j < width; j++) cp = (cp << 6) | (bytes[i + j]! & 0x3f);
    cps[i] = cp;
    widths[i] = width;
    i += width;
  }
  return { cps, widths, length: len, bytes };
}

function extractLeadingLiteral(node: AstNode): { cp: number; insensitive: boolean } | undefined {
  if (node.type === "capture") return extractLeadingLiteral(node.child);
  if (node.type === "literal") {
    if (node.unicode === false) return undefined;
    return { cp: node.cp, insensitive: node.insensitive };
  }
  if (node.type === "seq") {
    for (const child of node.children) {
      if (child.type === "empty" || child.type === "assert") continue;
      return extractLeadingLiteral(child);
    }
  }
  if (node.type === "rep" && node.min >= 1) {
    return extractLeadingLiteral(node.child);
  }
  return undefined;
}

export class ErgonomicVmMatcher {
  private readonly insts: readonly NfaInst[];
  private readonly multiline: boolean;
  private readonly visited: Int32Array;
  private readonly clistStates: Int32Array;
  private readonly clistStarts: Int32Array;
  private readonly nlistStates: Int32Array;
  private readonly nlistStarts: Int32Array;
  private readonly clistPositions: Int32Array;
  private readonly nlistPositions: Int32Array;
  private readonly leadingLiteral: { cp: number; foldedCp: number; insensitive: boolean } | undefined;
  private stepStamp = 1;
  private readonly needsBacktracking: boolean;
  private readonly lookMatchers = new Map<number, ErgonomicVmMatcher>();
  private readonly groups: ReadonlyMap<number, AstNode>;

  constructor(rootAst: AstNode, multiline: boolean, private readonly captureCount = 0, private readonly captureNames: ReadonlyMap<string, number> = new Map(), private readonly binaryText = false, private readonly unicodeWord = false, private readonly longest = false, groups?: ReadonlyMap<number, AstNode>, private readonly compilationBudget = { remaining: 100_000 }) {
    if (!groups) {
      const captures = new Map<number, AstNode>([[0, rootAst]]);
      const pending = [rootAst];
      while (pending.length) {
        const node = pending.pop()!;
        if (node.type === "capture") captures.set(node.index, node);
        if ("child" in node) pending.push(node.child);
        else if (node.type === "seq") pending.push(...node.children);
        else if (node.type === "alt") pending.push(...node.branches);
        else if (node.type === "condition") {
          pending.push(node.yes, node.no);
          if (typeof node.condition === "object") pending.push(node.condition);
        }
      }
      groups = captures;
    }
    this.groups = groups;
    this.insts = compileAstToNfa(rootAst, groups, captureNames, this.compilationBudget);
    this.needsBacktracking = this.insts.some(inst => inst.op === "backref" || inst.op === "atomic-start" || inst.op === "call" || inst.op === "condition" || inst.op === "look");
    this.multiline = multiline;
    const n = this.insts.length;
    this.visited = new Int32Array(n);
    this.clistStates = new Int32Array(n);
    this.clistStarts = new Int32Array(n);
    this.nlistStates = new Int32Array(n);
    this.nlistStarts = new Int32Array(n);
    this.clistPositions = new Int32Array(n);
    this.nlistPositions = new Int32Array(n);
    const lead = extractLeadingLiteral(rootAst);
    this.leadingLiteral = lead
      ? { cp: lead.cp, foldedCp: foldCp(lead.cp), insensitive: lead.insensitive }
      : undefined;
  }

  private lookMatcher(state: number): ErgonomicVmMatcher {
    let matcher = this.lookMatchers.get(state);
    if (!matcher) {
      const inst = this.insts[state]!;
      const child = inst.op === "look" ? inst.node.child : inst.op === "condition" && typeof inst.condition === "object" ? inst.condition : undefined;
      if (!child) throw new SearchError("invalid PCRE assertion");
      matcher = new ErgonomicVmMatcher(child, this.multiline, this.captureCount, this.captureNames, this.binaryText, this.unicodeWord, false, this.groups, this.compilationBudget);
      this.lookMatchers.set(state, matcher);
    }
    return matcher;
  }

  private evalAssertion(
    kind: "bol" | "eol" | "wb" | "nwb" | "bow" | "eow" | "nonword-before" | "nonword-after",
    subject: DecodedSubject,
    pos: number,
    multiline = this.multiline,
    unicode = this.unicodeWord,
    crlf = false,
  ): boolean {
    const { cps, widths, length: len } = subject;
    if (kind === "bol") return pos === 0 || (multiline && (cps[pos - 1] === 10 || crlf && cps[pos - 1] === 13 && cps[pos] !== 10));
    if (kind === "eol") return pos === len || (multiline && (crlf ? cps[pos] === 13 || cps[pos] === 10 && cps[pos - 1] !== 13 : cps[pos] === 10));
    let previous = pos - 1;
    // Locate the preceding scalar without crossing an invalid UTF-8 byte.
    for (let distance = 1; unicode && previous >= 0 && cps[previous]! < 0 && distance < 4; distance++) previous--;
    if (unicode && previous >= 0 && previous + widths[previous]! > pos) return false;
    const prevW = previous >= 0 && (unicode ? previous + widths[previous]! === pos && isWordCp(cps[previous]!, true) : isAsciiWordCp(subject.bytes[previous]!));
    const nextW = pos < len && isWordCp(unicode ? cps[pos]! : subject.bytes[pos]!, unicode);
    switch (kind) {
      case "wb": {
        return prevW !== nextW;
      }
      case "nwb": {
        return prevW === nextW;
      }
      case "nonword-before": return !prevW;
      case "nonword-after": return !nextW;
      case "bow": {
        return !prevW && nextW;
      }
      case "eow": {
        return prevW && !nextW;
      }
    }
  }

  private *findNextBacktracking(
    subject: DecodedSubject, from: number, anchored: boolean, requiredEnd: number | undefined,
    budget: VmBudget, initialSlots: readonly number[] | undefined,
  ): Generator<Promise<void>, { start: number; end: number; slots: readonly number[] | undefined } | undefined> {
    const { cps, widths, length } = subject;
    // Capture-dependent states cannot use the NFA's state-only deduplication.
    // Bound all backtracking and scalar comparisons across the entire search.
    interface CallFrame {
      readonly target: number;
      readonly pos: number;
      readonly out: number;
      readonly slots: readonly number[];
    }
    interface Thread {
      state: number;
      pos: number;
      start: number;
      slots: readonly number[];
      calls: readonly CallFrame[];
      atomic: readonly number[];
    }
    for (let start = from; start <= length; start++) {
      const stack: Thread[] = [{ state: 0, pos: start, start, slots: initialSlots ?? [], calls: [], atomic: [] }];
      const visited = new Set<string>();
      let best: { start: number; end: number; slots: readonly number[] } | undefined;
      while (stack.length) {
        const threadCheckpoint = chargeVmWork(budget, 1);
        if (threadCheckpoint) yield threadCheckpoint;
        const thread = stack.pop()!;
        let { pos } = thread;
        const { state, slots } = thread;
        const units = slots.length + thread.atomic.length + thread.calls.reduce((work, call) => work + call.slots.length + 4, 0);
        const stateCheckpoint = chargeVmWork(budget, units);
        if (stateCheckpoint) yield stateCheckpoint;
        budget.ledger?.charge("allocationUnits", units + 16, budget.signal);
        budget.ledger?.charge("states", 1, budget.signal);
        const key = `${state}:${pos}:${thread.start}:${slots.join(",")}:${thread.calls.map(call => `${call.target},${call.pos},${call.out},${call.slots.join(",")}`).join(";")}:${thread.atomic.join(",")}`;
        if (visited.has(key)) continue;
        visited.add(key);
        const inst = this.insts[state]!;
        if (inst.op === "accept") {
          if (requiredEnd === undefined || pos === requiredEnd) {
            if (!this.longest) return { start: thread.start, end: pos, slots };
            if (!best || pos > best.end) best = { start: thread.start, end: pos, slots };
          }
          continue;
        }
        if (inst.op === "split") {
          stack.push({ ...thread, state: inst.out2 }, { ...thread, state: inst.out1 });
          continue;
        }
        if (inst.op === "atomic-start") {
          stack.push({ ...thread, state: inst.out, atomic: [...thread.atomic, stack.length] });
          continue;
        }
        if (inst.op === "atomic-end") {
          stack.length = thread.atomic[thread.atomic.length - 1]!;
          stack.push({ ...thread, state: inst.out, atomic: thread.atomic.slice(0, -1) });
          continue;
        }
        if (inst.op === "call") {
          if (thread.calls.length >= 256 || thread.calls.some(call => call.target === inst.target && call.pos === pos)) {
            throw new SearchError("PCRE recursion limit exceeded");
          }
          stack.push({ ...thread, state: inst.target, calls: [...thread.calls, { target: inst.target, pos, out: inst.out, slots }] });
          continue;
        }
        if (inst.op === "return") {
          const call = thread.calls[thread.calls.length - 1]!;
          stack.push({ ...thread, state: call.out, slots: call.slots, calls: thread.calls.slice(0, -1) });
          continue;
        }
        if (inst.op === "condition") {
          const condition = inst.condition;
          let found: { slots: readonly number[] | undefined } | undefined;
          const matched = typeof condition === "number" ? slots[condition * 2 + 1] !== undefined
            : condition === "DEFINE" ? false : condition === "R" ? thread.calls.length > 0
            : Boolean(found = yield* this.lookMatcher(state).findNext(subject, pos, true, undefined, budget, slots));
          stack.push({ ...thread, state: matched ? inst.out1 : inst.out2, slots: found?.slots ?? slots });
          continue;
        }
        let saved = slots;
        let matchStart = thread.start;
        if (inst.op === "save") {
          const updated = [...slots];
          updated[inst.slot] = pos;
          saved = updated;
        } else if (inst.op === "reset") {
          matchStart = pos;
        } else if (inst.op === "assert") {
          if (!this.evalAssertion(inst.kind, subject, pos, inst.multiline, inst.unicode, inst.crlf)) continue;
        } else if (inst.op === "look") {
          const behind = inst.node.behind;
          const starts = [pos];
          if (behind) {
            let lookStart = pos;
            for (let n = 0; n < behind.max && lookStart > 0; n++) {
              const checkpoint = chargeVmWork(budget, 1);
              if (checkpoint) yield checkpoint;
              lookStart--;
              while (lookStart >= 0 && cps[lookStart]! < 0) lookStart--;
              if (lookStart < 0) break;
              starts.push(lookStart);
            }
          }
          let found;
          for (let n = starts.length - 1; n >= (behind?.min ?? 0); n--) {
            found = yield* this.lookMatcher(state).findNext(subject, starts[n]!, true, behind ? pos : undefined, budget, slots);
            if (found) break;
          }
          if (Boolean(found) === inst.node.negative) continue;
          if (found?.slots && !inst.node.negative) saved = found.slots;
        } else if (inst.op === "backref") {
          const begin = slots[inst.index * 2], end = slots[inst.index * 2 + 1];
          if (begin === undefined || end === undefined) continue;
          let cursor = begin;
          while (cursor < end && pos < length) {
            const checkpoint = chargeVmWork(budget, 1);
            if (checkpoint) yield checkpoint;
            const a = cps[cursor]!, b = cps[pos]!;
            if (a < 0 || b < 0 || (inst.insensitive ? foldCp(a) !== foldCp(b) : a !== b)) break;
            cursor += widths[cursor]!;
            pos += widths[pos]!;
          }
          if (cursor !== end) continue;
        } else if (inst.op !== "jump") {
          const byteMode = inst.op === "class" ? inst.node.unicode === false : "unicode" in inst && inst.unicode === false;
          const cp = byteMode ? subject.bytes[pos] : cps[pos];
          if (cp === undefined || cp < 0) continue;
          if (inst.op === "literal" && (inst.insensitive ? foldCp(cp, inst.unicode) !== foldCp(inst.cp, inst.unicode) : cp !== inst.cp)) continue;
          if (inst.op === "dot" && ((!inst.dotall && (cp === 10 || inst.crlf && cp === 13)) || (!inst.nullData && !this.binaryText && cp === 0))) continue;
          if (inst.op === "class" && !evalClassNode(inst.node, cp)) continue;
          pos += byteMode ? 1 : widths[pos]!;
        }
        stack.push({ ...thread, state: inst.out, pos, start: matchStart, slots: saved });
      }
      if (best) return best;
      if (anchored) break;
    }
    return undefined;
  }

  private *findNext(
    subject: DecodedSubject,
    from: number,
    anchored = false,
    requiredEnd?: number,
    budget: VmBudget = { remaining: 100_000, depth: 0 },
    initialSlots?: readonly number[],
  ): Generator<Promise<void>, { start: number; end: number; slots: readonly number[] | undefined } | undefined> {
    budget.ledger?.charge("states", this.insts.length, budget.signal);
    budget.ledger?.charge("allocationUnits", this.insts.length * 7, budget.signal);
    if (this.needsBacktracking || initialSlots) {
      if (++budget.depth > 256) throw new SearchError("PCRE recursion limit exceeded");
      try { return yield* this.findNextBacktracking(subject, from, anchored, requiredEnd, budget, initialSlots); }
      finally { budget.depth--; }
    }
    const { cps, widths, length } = subject;
    const insts = this.insts;
    const visited = budget.ledger ? new Int32Array(insts.length) : this.visited;
    const clistStates = budget.ledger ? new Int32Array(insts.length) : this.clistStates;
    const clistStarts = budget.ledger ? new Int32Array(insts.length) : this.clistStarts;
    const nlistStates = budget.ledger ? new Int32Array(insts.length) : this.nlistStates;
    const nlistStarts = budget.ledger ? new Int32Array(insts.length) : this.nlistStarts;
    const clistPositions = budget.ledger ? new Int32Array(insts.length) : this.clistPositions;
    const nlistPositions = budget.ledger ? new Int32Array(insts.length) : this.nlistPositions;
    let clistLen = 0;
    let nlistLen = 0;
    const lead = this.leadingLiteral;

    let matchedStart = -1;
    let matchedEnd = -1;
    let matchedSlots: readonly number[] | undefined;
    const clistSlots: (readonly number[] | undefined)[] = [];
    const nlistSlots: (readonly number[] | undefined)[] = [];

    const addThread = (
      stateId: number,
      startPos: number,
      pos: number,
      stamp: number,
      slots?: readonly number[],
    ): boolean => {
      budget.ledger?.chargeWork(1, budget.signal);
      if (this.longest && matchedStart >= 0 && startPos > matchedStart) return false;
      if (visited[stateId] === stamp) return false;
      visited[stateId] = stamp;
      const inst = insts[stateId]!;
      if (inst.op === "reset") {
        return addThread(inst.out, pos, pos, stamp, slots);
      }
      if (inst.op === "jump") {
        return addThread(inst.out, startPos, pos, stamp, slots);
      }
      if (inst.op === "split") {
        if (addThread(inst.out1, startPos, pos, stamp, slots)) return true;
        return addThread(inst.out2, startPos, pos, stamp, slots);
      }
      if (inst.op === "save") {
        budget.ledger?.charge("allocationUnits", (slots?.length ?? 0) + 1, budget.signal);
        const saved = slots ? [...slots] : [];
        saved[inst.slot] = pos;
        return addThread(inst.out, startPos, pos, stamp, saved);
      }
      if (inst.op === "assert") {
        if (this.evalAssertion(inst.kind, subject, pos, inst.multiline, inst.unicode, inst.crlf)) {
          return addThread(inst.out, startPos, pos, stamp, slots);
        }
        return false;
      }
      if (inst.op === "accept") {
        if (requiredEnd !== undefined && pos !== requiredEnd) return false;
        if (!this.longest || matchedStart < 0 || startPos < matchedStart || startPos === matchedStart && pos > matchedEnd) {
          matchedStart = startPos;
          matchedEnd = pos;
          matchedSlots = slots;
        }
        return !this.longest;
      }
      nlistStates[nlistLen] = stateId;
      nlistStarts[nlistLen] = startPos;
      nlistPositions[nlistLen] = pos;
      if (this.captureCount) nlistSlots[nlistLen] = slots;
      nlistLen++;
      return false;
    };

    for (let pos = from; pos <= length; pos++) {
      budget.ledger?.chargeWork(1, budget.signal);
      const checkpoint = budget.ledger?.checkpoint(budget.signal);
      if (checkpoint) yield checkpoint;
      if (!anchored && clistLen === 0 && matchedStart < 0 && lead !== undefined && pos < length) {
        if (!lead.insensitive) {
          while (pos < length && cps[pos] !== lead.cp) {
            budget.ledger?.chargeWork(1, budget.signal);
            if (budget.ledger && pos % 256 === 0) {
              const checkpoint = budget.ledger.checkpoint(budget.signal);
              if (checkpoint) yield checkpoint;
            }
            pos++;
          }
        } else {
          while (pos < length && cps[pos] !== lead.cp && foldCp(cps[pos]!) !== lead.foldedCp) {
            budget.ledger?.chargeWork(1, budget.signal);
            if (budget.ledger && pos % 256 === 0) {
              const checkpoint = budget.ledger.checkpoint(budget.signal);
              if (checkpoint) yield checkpoint;
            }
            pos++;
          }
        }
        if (pos > length) break;
      }
      const stamp = ++this.stepStamp;
      if (this.stepStamp >= 0x7ffffff0) {
        visited.fill(0);
        this.stepStamp = 1;
      }
      nlistLen = 0;

      let acceptedAtPos = false;
      for (let i = 0; i < clistLen; i++) {
        if (clistPositions[i]! > pos) {
          nlistStates[nlistLen] = clistStates[i]!;
          nlistStarts[nlistLen] = clistStarts[i]!;
          nlistPositions[nlistLen] = clistPositions[i]!;
          if (this.captureCount) nlistSlots[nlistLen] = clistSlots[i];
          nlistLen++;
          continue;
        }
        if (addThread(clistStates[i]!, clistStarts[i]!, pos, stamp, clistSlots[i])) {
          acceptedAtPos = true;
          break;
        }
      }

      if (!acceptedAtPos && matchedStart < 0 && (!anchored || pos === from)) {
        addThread(0, pos, pos, stamp);
      }

      if (matchedStart >= 0 && nlistLen === 0) {
        return { start: matchedStart, end: matchedEnd, slots: matchedSlots };
      }
      if (pos === length || (requiredEnd !== undefined && pos === requiredEnd)) break;
      if (anchored && nlistLen === 0) break;

      clistLen = 0;
      for (let i = 0; i < nlistLen; i++) {
        budget.ledger?.chargeWork(1, budget.signal);
        const st = nlistStates[i]!;
        const startPos = nlistStarts[i]!;
        const inst = insts[st]!;
        const byteMode = inst.op === "class" ? inst.node.unicode === false : "unicode" in inst && inst.unicode === false;
        const cp = byteMode ? subject.bytes[pos]! : cps[pos]!;
        let nextOut = -1;
        const pendingPosition = nlistPositions[i]!;
        if (pendingPosition > pos) {
          nextOut = st;
        } else if (cp < 0) {
          continue;
        } else if (inst.op === "literal") {
          if (inst.insensitive ? foldCp(cp, inst.unicode) === foldCp(inst.cp, inst.unicode) : cp === inst.cp) nextOut = inst.out;
        } else if (inst.op === "dot") {
          if ((inst.dotall || cp !== 10 && (!inst.crlf || cp !== 13)) && (inst.nullData || this.binaryText || cp !== 0)) nextOut = inst.out;
        } else if (inst.op === "class") {
          if (evalClassNode(inst.node, cp)) nextOut = inst.out;
        }
        if (nextOut >= 0) {
          clistStates[clistLen] = nextOut;
          clistStarts[clistLen] = startPos;
          clistPositions[clistLen] = pendingPosition > pos ? pendingPosition : pos + (byteMode ? 1 : widths[pos]!);
          if (this.captureCount) clistSlots[clistLen] = nlistSlots[i];
          clistLen++;
        }
      }
      if (matchedStart >= 0 && clistLen === 0) {
        return { start: matchedStart, end: matchedEnd, slots: matchedSlots };
      }
    }

    return matchedStart >= 0 ? { start: matchedStart, end: matchedEnd, slots: matchedSlots } : undefined;
  }

  private *matchSteps(bytes: Uint8Array, all: boolean, ledger?: EreLedger, signal?: AbortSignal, maxMatches = Infinity): Generator<Promise<void>, Match[]> {
    const budget = { remaining: 100_000, depth: 0, ledger, signal };
    const subject = yield* decodeUtf8Subject(bytes, this.binaryText, budget);
    const matches: Match[] = [];
    let cursor = 0;
    let prevEnd = -1;
    while (cursor <= subject.length) {
      budget.remaining = 100_000;
      const found = yield* this.findNext(subject, cursor, false, undefined, budget);
      if (!found) break;
      if (found.start === found.end && found.start === prevEnd) {
        // Skip the prioritized empty match, without trying a lower-priority
        // alternative at the end of the preceding nonempty match.
        cursor = found.end + 1;
        continue;
      }
      if (matches.length >= maxMatches) throw new SearchError("bounded regex limit: match or result byte limit exceeded");
      ledger?.charge("allocationUnits", 4 + this.captureCount * 4 + this.captureNames.size * 2, signal);
      const captures = this.captureCount ? new Map<string | number, Match>() : undefined;
      if (found.slots && captures) {
        for (let index = 1; index <= this.captureCount; index++) {
          const start = found.slots[index * 2], end = found.slots[index * 2 + 1];
          if (start !== undefined && end !== undefined) captures.set(index, { start, end });
        }
        for (const [name, index] of this.captureNames) {
          const span = captures.get(index);
          if (span) captures.set(name, span);
        }
      }
      matches.push({
        start: found.start,
        end: found.end,
        ...(captures ? { captures } : {}),
      });
      if (!all) break;
      prevEnd = found.end;
      cursor = found.end > found.start ? found.end : found.end + 1;
    }
    return matches;
  }

  matchBytes(bytes: Uint8Array, all: boolean): Match[] {
    const execution = this.matchSteps(bytes, all);
    let step = execution.next();
    while (!step.done) step = execution.next();
    return step.value;
  }

  async batch(rows: readonly Row[], patterns: readonly string[], limits: Readonly<Required<BoundedRegexProviderOptions>>, signal: AbortSignal): Promise<Match[][]> {
    try {
      signal.throwIfAborted();
      if (patterns.length > limits.maxPatterns) throw new SearchError("bounded regex limit: pattern count limit exceeded");
      const patternBytes = patterns.reduce((bytes, pattern) => bytes + pattern.length, 0);
      if (patternBytes > limits.maxPatternBytes) throw new SearchError("bounded regex limit: aggregate pattern byte limit exceeded");
      if (rows.length > limits.maxRows) throw new SearchError("bounded regex limit: row count limit exceeded");
      const inputBytes = rows.reduce((bytes, row) => bytes + row.bytes.length, 0);
      if (inputBytes > limits.maxInputBytes) throw new SearchError("bounded regex limit: aggregate input byte limit exceeded");
      const ledger = new EreLedger({ maxExpansionBytes: Infinity, maxExpansionFields: Infinity }, {
        work: limits.maxWork, states: limits.maxStates, allocationUnits: limits.maxAllocationUnits,
      });
      ledger.chargeWork(patternBytes, signal);
      ledger.charge("allocationUnits", patternBytes + rows.length * 12 + this.insts.length * 7, signal);
      ledger.charge("states", this.insts.length, signal);
      const out: Match[][] = [];
      let total = 0;
      for (const row of rows) {
        const maxMatches = Math.min(limits.maxMatchesPerLine, limits.maxTotalMatches - total, Math.floor(limits.maxResultBytes / 16) - total);
        const execution = this.matchSteps(row.bytes, row.all, ledger, signal, maxMatches);
        let step = execution.next();
        while (!step.done) {
          await step.value;
          step = execution.next();
        }
        signal.throwIfAborted();
        total += step.value.length;
        out.push(step.value);
      }
      return out;
    } catch (error) {
      if (error instanceof EreProfileLimitError) throw new SearchError(error.message);
      throw error;
    }
  }

  batchSync(rows: readonly Row[]): Match[][] {
    const out: Match[][] = new Array(rows.length);
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      out[i] = this.matchBytes(row.bytes, row.all);
    }
    return out;
  }
}

function buildFixedAst(pattern: string, insensitive: boolean): AstNode {
  const children: AstNode[] = [];
  for (let i = 0; i < pattern.length;) {
    const cp = pattern.codePointAt(i)!;
    children.push({ type: "literal", cp, insensitive });
    i += String.fromCodePoint(cp).length;
  }
  if (children.length === 0) return { type: "empty" };
  if (children.length === 1) return children[0]!;
  return { type: "seq", children };
}

const preparedRegexCache = new Map<string, PreparedErgonomicRegex>();
const MAX_PREPARED_REGEX_CACHE = 256;

export function prepareErgonomicRegex(
  patterns: readonly string[],
  config: ErgonomicRegexConfig,
): PreparedErgonomicRegex {
  const cacheKey = JSON.stringify([config, patterns]);
  const cached = preparedRegexCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const multiline = Boolean(config.multiline);
  const dotall = Boolean(config.multilineDotall || config.kind === "grep" && !config.perl && config.nullData);
  const unicodeCase = config.caseMode !== "sensitive" && patterns.some(p => /[^\x00-\x7f]/u.test(p));
  const bre = config.kind === "grep" && !config.extended;
  const grepEre = config.kind === "grep" && !bre && !config.perl;

  if (patterns.length === 0) {
    return { mode: "delegated", patterns: [], extended: Boolean(config.extended) };
  }

  if (config.fixed) {
    const hasNewline = patterns.some(p => p.includes("\n"));
    if (!multiline && hasNewline) {
      throw new SearchError("literal newline in pattern requires --multiline (-U)");
    }
    if ((multiline && hasNewline) || config.binaryText || config.forceVm || unicodeCase) {
      const insensitive = config.caseMode === "insensitive"
        || (config.caseMode === "smart" && !patterns.some(p => /\p{Uppercase}/u.test(p)));
      const branches: AstNode[] = patterns.map(p => buildFixedAst(p, insensitive));
      let root: AstNode = branches.length === 1 ? branches[0]! : { type: "alt", branches };
      if (config.whole) root = { type: "seq", children: [{ type: "assert", kind: "bol" }, root, { type: "assert", kind: "eol" }] };
      else if (config.word) root = { type: "seq", children: [{ type: "assert", kind: "nonword-before" }, root, { type: "assert", kind: "nonword-after" }] };
      return { mode: "vm", vm: new ErgonomicVmMatcher(root, Boolean(multiline && hasNewline), 0, new Map(), Boolean(config.binaryText), config.kind === "rg", config.kind === "grep" && !config.perl), crossLine: Boolean(multiline && hasNewline) };
    }
    return { mode: "delegated", patterns, extended: Boolean(config.extended) };
  }

  const translated: string[] = [];
  const branches: AstNode[] = [];
  // Delegated ERE matching chooses the longest branch; Perl preserves branch order.
  let anyNeedsVm = Boolean(config.perl || config.captures || config.binaryText || config.forceVm || unicodeCase);
  let anyCrossLine = false;
  let captureCount = 0;
  const captureNames = new Map<string, number>();

  const provisionalInsensitive = config.caseMode === "insensitive";
  const parsed = patterns.map(pat => {
    const outcome = parsePattern(pat, config.kind, bre, grepEre, provisionalInsensitive, multiline, dotall, config.nullData, config.captures, captureCount, config.perl);
    captureCount = outcome.captureCount;
    return outcome;
  });
  // Smart case is shared by every pattern, but only parsed literals affect it.
  const effectiveInsensitive = config.caseMode === "insensitive"
    || (config.caseMode === "smart" && parsed.some(outcome => outcome.hasLiteral)
      && !parsed.some(outcome => outcome.hasUppercaseLiteral));
  captureCount = 0;
  for (const [index, firstParse] of parsed.entries()) {
    const outcome =
      effectiveInsensitive !== provisionalInsensitive
        ? parsePattern(patterns[index]!, config.kind, bre, grepEre, effectiveInsensitive, multiline, dotall, config.nullData, config.captures, captureCount, config.perl)
        : firstParse;
    captureCount = outcome.captureCount;
    for (const [name, index] of outcome.captureNames) {
      if (captureNames.has(name)) throw new SearchError("invalid ERE duplicate capture name");
      captureNames.set(name, index);
    }

    translated.push(outcome.translatedEre);
    branches.push(outcome.ast);
    if (outcome.needsVm) anyNeedsVm = true;
    if (outcome.hasCrossLinePotential) anyCrossLine = true;
  }

  let result: PreparedErgonomicRegex;
  if (!anyNeedsVm) {
    result = {
      mode: "delegated",
      patterns: translated,
      extended: true,
    };
  } else {
    let root: AstNode = branches.length === 1 ? branches[0]! : { type: "alt", branches };
    if (config.whole) {
      root = { type: "seq", children: [{ type: "assert", kind: "bol" }, root, { type: "assert", kind: "eol" }] };
    } else if (config.word) {
      root = { type: "seq", children: [{ type: "assert", kind: "nonword-before" }, root, { type: "assert", kind: "nonword-after" }] };
    }
    result = {
      mode: "vm",
      vm: new ErgonomicVmMatcher(root, multiline, config.captures || config.perl || grepEre || bre ? captureCount : 0, captureNames, Boolean(config.binaryText), config.kind === "rg", config.kind === "grep" && !config.perl),
      crossLine: multiline && anyCrossLine,
    };
  }
  if (preparedRegexCache.size >= MAX_PREPARED_REGEX_CACHE) {
    const firstKey = preparedRegexCache.keys().next().value;
    if (firstKey !== undefined) preparedRegexCache.delete(firstKey);
  }
  preparedRegexCache.set(cacheKey, result);
  return result;
}
