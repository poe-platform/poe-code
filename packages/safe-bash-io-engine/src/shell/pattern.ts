import { unicodeClasses } from "safe-bash-regex-engine/text/regex";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { ValueReservation } from "safe-bash-contracts/value";
import { nextCodePointOffset, previousCodePointOffset, stringCheckpoint } from "./string-operations.js";
import type { StringWork } from "./string-operations.js";
type ExtglobOperator = "?" | "*" | "+" | "@" | "!";
type PatternToken =
  | { kind: "star" }
  | { kind: "any" }
  | { kind: "literal"; value: string }
  | { kind: "class"; expression: { test(character: string): boolean } }
  | { kind: "extglob"; operator: ExtglobOperator; branches: PatternToken[][] };

const characterClasses: Readonly<Record<string, string>> = {
  alnum: "a-zA-Z0-9", alpha: "a-zA-Z", ascii: "\\x00-\\x7f", blank: " \\t",
  cntrl: "\\x00-\\x1f\\x7f", digit: "0-9", graph: "\\x21-\\x7e", lower: "a-z",
  print: "\\x20-\\x7e", punct: "\\x21-\\x2f\\x3a-\\x40\\x5b-\\x60\\x7b-\\x7e",
  space: " \\t\\r\\n\\v\\f", upper: "A-Z", word: "a-zA-Z0-9_", xdigit: "a-fA-F0-9",
};

// libc's single-character lowercase mapping differs from JavaScript's full
// mapping for dotted I. Shell callers encode C/POSIX inputs as bytes before
// matching, so this code point occurs only in character-oriented patterns.
function lowerPatternCharacter(character: string): string {
  return character === "İ" ? "i" : character.toLowerCase();
}

function findExtglobClose(characters: readonly string[], openParenIndex: number): { closeIndex: number; splits: number[] } | undefined {
  let depth = 1;
  let inBracket = false;
  let bracketStart = -1;
  const splits: number[] = [];
  for (let cursor = openParenIndex + 1; cursor < characters.length; cursor++) {
    const ch = characters[cursor]!;
    if (ch === "\\" && cursor + 1 < characters.length) {
      cursor++;
      continue;
    }
    if (inBracket) {
      if (ch === "[" && [":", ".", "="].includes(characters[cursor + 1] ?? "")) {
        const marker = characters[cursor + 1];
        let end = cursor + 2;
        while (end + 1 < characters.length && !(characters[end] === marker && characters[end + 1] === "]")) end++;
        if (end + 1 < characters.length) cursor = end + 1;
      } else if (ch === "]" && cursor > bracketStart + 1) {
        inBracket = false;
      }
    } else {
      if (ch === "[") {
        inBracket = true;
        bracketStart = cursor + (["!", "^"].includes(characters[cursor + 1] ?? "") ? 1 : 0);
      } else if (ch === "(") {
        depth++;
      } else if (ch === ")") {
        depth--;
        if (depth === 0) return { closeIndex: cursor, splits };
      } else if (ch === "|" && depth === 1) {
        splits.push(cursor);
      }
    }
  }
  return undefined;
}

function hasExtglobTokens(patternTokens: readonly PatternToken[]): boolean {
  return patternTokens.some(t => t.kind === "extglob");
}

async function tokens(pattern: string, work: StringWork, ignoreCase = false, extglob = false, reserveTop = true, locale?: { unicode: boolean; equivalent?: (a: string, b: string) => number }): Promise<{ patternTokens: PatternToken[]; reservation: ValueReservation | undefined }> {
  const admission = stringCheckpoint(work, pattern.length);
  if (admission) await admission;
  const reservation = reserveTop ? work.allocation?.reserve(128 + pattern.length * 64, 0) : undefined;
  try {
    const result: PatternToken[] = [];
    const characters = Array.from(pattern);
    const lastClosingBracket = characters.lastIndexOf("]");
    let steps = 0;
    const tick = (): Promise<void> | undefined => {
      if (--work.remaining < 0) work.exhausted();
      if (++steps % 1024 === 0) return yieldTurn(work.signal);
      return undefined;
    };
    for (let index = 0; index < characters.length; index++) {
      const pending = tick();
      if (pending) await pending;
      const character = characters[index]!;
      if (character === "\\" && index + 1 < characters.length) result.push({ kind: "literal", value: characters[++index]! });
      else if (extglob && "?*+@!".includes(character) && characters[index + 1] === "(") {
        const closed = findExtglobClose(characters, index + 1);
        if (closed) {
          const branches: PatternToken[][] = [];
          let start = index + 2;
          for (const splitIndex of [...closed.splits, closed.closeIndex]) {
            const subPattern = characters.slice(start, splitIndex).join("");
            const sub = await tokens(subPattern, work, ignoreCase, true, false, locale);
            branches.push(sub.patternTokens);
            start = splitIndex + 1;
          }
          result.push({ kind: "extglob", operator: character as ExtglobOperator, branches });
          index = closed.closeIndex;
          continue;
        }
        if (character === "*") {
          if (result.at(-1)?.kind !== "star") result.push({ kind: "star" });
        } else if (character === "?") result.push({ kind: "any" });
        else result.push({ kind: "literal", value: character });
      }
      else if (character === "*") {
        if (result.at(-1)?.kind !== "star") result.push({ kind: "star" });
      } else if (character === "?") result.push({ kind: "any" });
      else if (character === "[" && index < lastClosingBracket) {
        let cursor = index + 1;
        const negated = ["!", "^"].includes(characters[cursor] ?? "");
        if (negated) cursor++;
        let contents = "";
        const predicates: ((character: string) => boolean)[] = [];
        let valid = true;
        const startIndex = cursor;
        for (; cursor < characters.length && (cursor === startIndex || characters[cursor] !== "]"); cursor++) {
          const pending = tick();
          if (pending) await pending;
          const member = characters[cursor]!;
          if (member === "[" && characters[cursor + 1] === ":") {
            let end = cursor + 2;
            while (end < characters.length && characters[end] !== ":" && characters[end] !== "]") {
              const pending = tick();
              if (pending) await pending;
              end++;
            }
            if (characters[end] === ":" && characters[end + 1] === "]") {
              const name = characters.slice(cursor + 2, end).join("");
              valid &&= characterClasses[name] !== undefined;
              if (locale?.unicode && unicodeClasses[name]) predicates.push(unicodeClasses[name]!);
              else contents += characterClasses[name] ?? "";
              cursor = end + 1;
              continue;
            }
          }
          let firstChar = member === "\\" && cursor + 1 < characters.length ? characters[++cursor]! : member;
          if (member === "[" && [".", "="].includes(characters[cursor + 1] ?? "")) {
            const marker = characters[cursor + 1]!;
            const element = characters[cursor + 2];
            if (element !== undefined && characters[cursor + 3] === marker && characters[cursor + 4] === "]") {
              firstChar = element;
              cursor += 4;
              if (marker === "=" && locale?.equivalent) {
                predicates.push(character => locale.equivalent!(character, element) === 0);
                continue;
              }
            } else valid = false;
          }
          if (
            characters[cursor + 1] === "-" &&
            cursor + 2 < characters.length &&
            characters[cursor + 2] !== "]" &&
            !(characters[cursor + 2] === "[" && characters[cursor + 3] === ":")
          ) {
            cursor += 2;
            let secondChar = characters[cursor] === "\\" && cursor + 1 < characters.length ? characters[++cursor]! : characters[cursor]!;
            if (secondChar === "[" && characters[cursor + 1] === "." && characters[cursor + 3] === "." && characters[cursor + 4] === "]") {
              secondChar = characters[cursor + 2]!;
              cursor += 4;
            }
            const startCp = firstChar.codePointAt(0)!;
            const endCp = secondChar.codePointAt(0)!;
            if (startCp <= endCp) {
              contents += `\\u{${startCp.toString(16)}}-\\u{${endCp.toString(16)}}`;
            }
          } else {
            contents += `\\u{${firstChar.codePointAt(0)!.toString(16)}}`;
          }
        }
        if (cursor < characters.length && cursor > startIndex) {
          let expression: RegExp;
          if (!valid) {
            expression = /(?!)/u;
          } else if (contents === "") {
            expression = negated ? /^[\s\S](?![\s\S])/u : /(?!)/u;
          } else {
            try {
              if (ignoreCase) {
                // JS Unicode regexp folding omits the libc İ/i equivalence.
                // Extend the positive set before negation, including ranges.
                const members = new RegExp(`^[${contents}]$`, "iu");
                if (members.test("i") || members.test("İ")) contents += "\\u{69}\\u{130}";
              }
              expression = new RegExp(`^[${negated ? "^" : ""}${contents}](?![\\s\\S])`, ignoreCase ? "iu" : "u");
            }
            catch { expression = /(?!)/u; }
          }
          if (valid && predicates.length) {
            const literals = contents ? new RegExp(`^[${contents}]$`, ignoreCase ? "iu" : "u") : undefined;
            result.push({ kind: "class", expression: { test(character) {
              work.signal.throwIfAborted();
              work.remaining -= predicates.length;
              if (work.remaining < 0) work.exhausted();
              return (Boolean(literals?.test(character)) || predicates.some(test => test(character))) !== negated;
            } } });
          } else result.push({ kind: "class", expression });
          index = cursor;
        } else result.push({ kind: "literal", value: character });
      } else result.push({ kind: "literal", value: character });
    }
    return { patternTokens: result, reservation };
  } catch (error) {
    reservation?.release();
    throw error;
  }
}

function acceptsSingleChar(token: Exclude<PatternToken, { kind: "star" | "extglob" }>, ch: string, ignoreCase: boolean, pathname = false): boolean {
  if (token.kind === "any") return !pathname || ch !== "/";
  if (token.kind === "literal") {
    return token.value === ch || (ignoreCase && lowerPatternCharacter(token.value) === lowerPatternCharacter(ch));
  }
  return token.expression.test(ch);
}

function createExtglobEvaluator(value: string, work: StringWork, ignoreCase: boolean, pathname = false, explicitPeriod = false, start = 0, end = value.length) {
  work.signal.throwIfAborted();
  // Upper bound per UTF-16 unit: array slot, character string and sliced input.
  const characterReservation = work.allocation?.reserve(64 + (end - start) * 48, 0);
  let chars: string[];
  try { chars = Array.from(value.slice(start, end)); }
  catch (error) { characterReservation?.release(); throw error; }
  const N = chars.length;
  const rows = new Map<Uint8Array, ValueReservation | undefined>();
  const allocateRow = async (): Promise<Uint8Array> => {
    const initialized = stringCheckpoint(work, N + 1);
    if (initialized) await initialized;
    // Include row and ownership/memo map entries as well as the payload.
    const reservation = work.allocation?.reserve(128 + N + 1, 0);
    try {
      const row = new Uint8Array(N + 1);
      rows.set(row, reservation);
      return row;
    } catch (error) { reservation?.release(); throw error; }
  };
  const releaseRow = (row: Uint8Array): void => {
    rows.get(row)?.release();
    rows.delete(row);
  };
  const branchMemo = new Map<PatternToken, Map<number, Uint8Array>>();

  const unionBranchesAt = async (token: Extract<PatternToken, { kind: "extglob" }>, p: number): Promise<Uint8Array> => {
    const pending = stringCheckpoint(work);
    if (pending) await pending;
    let byPos = branchMemo.get(token);
    if (!byPos) {
      byPos = new Map();
      branchMemo.set(token, byPos);
    }
    const cached = byPos.get(p);
    if (cached) return cached;
    const union = await allocateRow();
    for (const branch of token.branches) {
      const branchReach = await allEnds(branch, p);
      for (let q = p; q <= N; q++) {
        const pending = stringCheckpoint(work);
        if (pending) await pending;
        if (branchReach[q]) union[q] = 1;
      }
      releaseRow(branchReach);
    }
    byPos.set(p, union);
    return union;
  };

  const allEnds = async (seq: readonly PatternToken[], startCp: number): Promise<Uint8Array> => {
    const pending = stringCheckpoint(work);
    if (pending) await pending;
    let cur = await allocateRow();
    cur[startCp] = 1;
    for (let tIdx = 0; tIdx < seq.length; tIdx++) {
      const token = seq[tIdx]!;
      const next = await allocateRow();
      if (token.kind === "star") {
        let seen = 0;
        for (let p = startCp; p <= N; p++) {
          const pending = stringCheckpoint(work);
          if (pending) await pending;
          if (cur[p] && (!explicitPeriod || p !== 0)) seen = 1;
          if (seen) next[p] = 1;
          // Bash's terminal star accepts the remainder, including slashes.
          if (pathname && tIdx + 1 < seq.length && chars[p] === "/") seen = 0;
        }
      } else if (token.kind === "extglob") {
        for (let p = startCp; p <= N; p++) {
          const pending = stringCheckpoint(work);
          if (pending) await pending;
          if (!cur[p] || explicitPeriod && p === 0 && token.operator === "!") continue;
          const u = await unionBranchesAt(token, p);
          if (token.operator === "@" || token.operator === "?") {
            if (token.operator === "?") next[p] = 1;
            for (let q = p; q <= N; q++) {
              const pending = stringCheckpoint(work);
              if (pending) await pending;
              if (u[q]) next[q] = 1;
            }
          } else if (token.operator === "+" || token.operator === "*") {
            const plus = await allocateRow();
            for (let q = p; q <= N; q++) {
              const pending = stringCheckpoint(work);
              if (pending) await pending;
              plus[q] = u[q]!;
            }
            for (let q = p + 1; q <= N; q++) {
              const pending = stringCheckpoint(work);
              if (pending) await pending;
              if (!plus[q]) continue;
              const more = await unionBranchesAt(token, q);
              for (let r = q + 1; r <= N; r++) {
                const pending = stringCheckpoint(work);
                if (pending) await pending;
                if (more[r]) plus[r] = 1;
              }
            }
            if (token.operator === "*") next[p] = 1;
            for (let q = p; q <= N; q++) {
              const pending = stringCheckpoint(work);
              if (pending) await pending;
              if (plus[q]) next[q] = 1;
            }
            releaseRow(plus);
          } else if (token.operator === "!") {
            for (let q = p; q <= N; q++) {
              const pending = stringCheckpoint(work);
              if (pending) await pending;
              if (!u[q]) next[q] = 1;
            }
          }
        }
      } else {
        for (let p = startCp; p < N; p++) {
          const pending = stringCheckpoint(work);
          if (pending) await pending;
          if (cur[p] && (!explicitPeriod || p !== 0 || token.kind === "literal") && acceptsSingleChar(token, chars[p]!, ignoreCase, pathname)) {
            next[p + 1] = 1;
          }
        }
      }
      releaseRow(cur);
      cur = next;
    }
    work.signal.throwIfAborted();
    return cur;
  };

  return {
    allEnds, releaseRow, chars, N,
    dispose() {
      branchMemo.clear();
      for (const reservation of rows.values()) reservation?.release();
      rows.clear();
      chars.length = 0;
      characterReservation?.release();
    },
  };
}

export async function compilePattern(pattern: string, work: StringWork, ignoreCase = false, extglob = false, pathname = false, explicitPeriod = false, unicode = false): Promise<(value: string, start?: number, end?: number) => boolean | Promise<boolean>> {
  work.signal.throwIfAborted();
  const { patternTokens } = await tokens(pattern, work, ignoreCase, extglob, true, { unicode });
  if (hasExtglobTokens(patternTokens)) {
    return async (value, start = 0, end = value.length) => {
      const evaluator = createExtglobEvaluator(value, work, ignoreCase, pathname, explicitPeriod, start, end);
      try { return (await evaluator.allEnds(patternTokens, 0))[evaluator.N] === 1; }
      finally { evaluator.dispose(); }
    };
  }
  if (explicitPeriod && (patternTokens[0]?.kind !== "literal" || patternTokens[0].value !== ".")) return () => false;
  return (value, start = 0, end = value.length) => matchTokens(patternTokens, value, work, start, end, ignoreCase, pathname);
}

const defaultArrayFrom = Array.from;
const syncPatternRegexCache = new Map<string, RegExp | null>();

function getCompiledSyncPatternRegex(pattern: string): RegExp | null {
  const cached = syncPatternRegexCache.get(pattern);
  if (cached !== undefined) return cached;
  if (syncPatternRegexCache.size >= 256) {
    syncPatternRegexCache.delete(syncPatternRegexCache.keys().next().value!);
  }
  let regexBody = "^";
  let starCount = 0;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern.charCodeAt(i);
    if (c >= 128) {
      syncPatternRegexCache.set(pattern, null);
      return null;
    }
    if (c === 92) {
      if (i + 1 >= pattern.length) {
        syncPatternRegexCache.set(pattern, null);
        return null;
      }
      const nextCh = pattern[++i]!;
      if (nextCh.charCodeAt(0) >= 128) {
        syncPatternRegexCache.set(pattern, null);
        return null;
      }
      if (".+^${}()|[]*?-\\".includes(nextCh)) regexBody += `\\${nextCh}`;
      else regexBody += nextCh;
      continue;
    }
    if (c === 42) {
      // Consume only adjacent wildcard tokens; an escaped star is a literal.
      if (++starCount > 4) {
        syncPatternRegexCache.set(pattern, null);
        return null;
      }
      regexBody += "[\\s\\S]*";
      while (pattern.charCodeAt(i + 1) === 42) i++;
      continue;
    }
    if (c === 63) {
      regexBody += "[\\s\\S]";
      continue;
    }
    if (c === 91) {
      let cursor = i + 1;
      let contents = "";
      const firstBr = pattern.charCodeAt(cursor);
      if (firstBr === 33 || firstBr === 94) {
        contents = "^";
        cursor++;
      }
      // Bash treats a closing bracket at the start of a class as a member.
      if (pattern.charCodeAt(cursor) === 93) {
        if (pattern.charCodeAt(cursor + 1) === 45) {
          syncPatternRegexCache.set(pattern, null);
          return null;
        }
        contents += "\\]";
        cursor++;
      }
      if (cursor >= pattern.length) {
        syncPatternRegexCache.set(pattern, null);
        return null;
      }
      let closed = false;
      for (; cursor < pattern.length; cursor++) {
        const mc = pattern.charCodeAt(cursor);
        if (mc === 93) {
          closed = true;
          break;
        }
        if (mc >= 128 || mc === 92 || mc === 91 || mc === 94) {
          syncPatternRegexCache.set(pattern, null);
          return null;
        }
        if (pattern.charCodeAt(cursor + 1) === 45 && cursor + 2 < pattern.length && pattern.charCodeAt(cursor + 2) !== 93 && mc > pattern.charCodeAt(cursor + 2)) {
          syncPatternRegexCache.set(pattern, null);
          return null;
        }
        contents += pattern[cursor]!;
      }
      if (!closed || contents.length === 0 || contents === "^") {
        syncPatternRegexCache.set(pattern, null);
        return null;
      }
      regexBody += `[${contents}]`;
      i = cursor;
      continue;
    }
    const ch = pattern[i]!;
    if (".+^${}()|]".includes(ch)) regexBody += `\\${ch}`;
    else regexBody += ch;
  }
  regexBody += "$";
  let compiled: RegExp | null;
  try {
    compiled = new RegExp(regexBody, "su");
  } catch {
    compiled = null;
  }
  syncPatternRegexCache.set(pattern, compiled);
  return compiled;
}

export function tryMatchesPatternSync(pattern: string, value: string, work: StringWork, ignoreCase = false, extglob = false): boolean | undefined {
  if (Array.from !== defaultArrayFrom || ignoreCase || pattern.length >= 128) return undefined;
  let hasBracketOrQmark = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern.charCodeAt(i);
    if (extglob && c === 40) return undefined;
    if (c === 91 || c === 63 || c === 92) hasBracketOrQmark = true;
  }
  work.signal.throwIfAborted();
  const firstStar = pattern.indexOf("*");
  const nextStar = firstStar < 0 ? -1 : pattern.indexOf("*", firstStar + 1);
  const needsRegex = hasBracketOrQmark || (nextStar >= 0 && !(firstStar === 0 && nextStar === pattern.length - 1));
  const re = needsRegex ? getCompiledSyncPatternRegex(pattern) : undefined;
  if (needsRegex && !re) return undefined;
  work.remaining -= pattern.length + value.length + 1;
  if (work.remaining < 0) work.exhausted();
  if (re) return re.test(value);
  if (pattern === "*") return true;
  if (firstStar < 0) return value === pattern;
  if (nextStar < 0) {
    if (firstStar === 0) return value.endsWith(pattern.slice(1));
    if (firstStar === pattern.length - 1) return value.startsWith(pattern.slice(0, -1));
    const prefix = pattern.slice(0, firstStar);
    const suffix = pattern.slice(firstStar + 1);
    return value.length >= prefix.length + suffix.length && value.startsWith(prefix) && value.endsWith(suffix);
  }
  return value.includes(pattern.slice(1, -1));
}

export async function matchesPattern(pattern: string, value: string, work: StringWork, ignoreCase = false, extglob = false, locale?: { collate: string; ctype: string }): Promise<boolean> {
  const fast = tryMatchesPatternSync(pattern, value, work, ignoreCase, extglob);
  if (fast !== undefined) return fast;
  const unicode = locale !== undefined && !["C", "POSIX"].includes(locale.ctype);
  let equivalent: ((a: string, b: string) => number) | undefined;
  if (locale && !["C", "POSIX", "C.UTF-8", "C.utf8"].includes(locale.collate)) {
    if (locale.collate.length > 128) throw new RangeError("collation locale name too long");
    const pending = stringCheckpoint(work, 64 + locale.collate.length);
    if (pending) await pending;
    const language = locale.collate.split(".")[0]!.split("@")[0]!.split("_").join("-");
    if (!Intl.Collator.supportedLocalesOf(language).length) throw new RangeError(`unsupported collation locale ${locale.collate}`);
    equivalent = new Intl.Collator(language, { sensitivity: "base" }).compare;
  }
  const { patternTokens, reservation } = await tokens(pattern, work, ignoreCase, extglob, true,
    { unicode, ...(equivalent ? { equivalent } : {}) });
  try {
    if (hasExtglobTokens(patternTokens)) {
      const evaluator = createExtglobEvaluator(value, work, ignoreCase);
      try { return (await evaluator.allEnds(patternTokens, 0))[evaluator.N] === 1; }
      finally { evaluator.dispose(); }
    }
    return await matchTokens(patternTokens, value, work, 0, value.length, ignoreCase);
  }
  finally { reservation?.release(); }
}

export async function compilePatternBoundaries(pattern: string, work: StringWork, ignoreCase = false, extglob = false, unicode = false): Promise<(value: string, shortest?: boolean, suffix?: boolean, acceptEnd?: (offset: number) => boolean) => Promise<Float64Array>> {
  work.signal.throwIfAborted();
  const { patternTokens } = await tokens(pattern, work, ignoreCase, extglob, true, { unicode });
  if (hasExtglobTokens(patternTokens)) {
    return async (value, shortest = false, suffix = false, acceptEnd) => {
      const resultSize = value.length + 1;
      const initialized = stringCheckpoint(work, resultSize);
      if (initialized) await initialized;
      const evaluator = createExtglobEvaluator(value, work, ignoreCase);
      let resultReservation: ValueReservation | undefined;
      let offsetReservation: ValueReservation | undefined;
      try {
        const N = evaluator.N;
        resultReservation = work.allocation?.reserve(64 + resultSize * 8, 0);
        const ends = new Float64Array(resultSize).fill(-1);
        offsetReservation = work.allocation?.reserve(64 + (N + 1) * 8, 0);
        const utf16Offsets = new Float64Array(N + 1);
        for (let cp = 0; cp < N; cp++) {
          const pending = stringCheckpoint(work);
          if (pending) await pending;
          utf16Offsets[cp + 1] = utf16Offsets[cp]! + evaluator.chars[cp]!.length;
        }
        for (let startCp = 0; startCp <= N; startCp++) {
          const pending = stringCheckpoint(work);
          if (pending) await pending;
          const reach = await evaluator.allEnds(patternTokens, startCp);
          const startOffset = utf16Offsets[startCp]!;
          if (suffix) {
            ends[startOffset] = reach[N] === 1 && (!acceptEnd || acceptEnd(value.length)) ? value.length : -1;
          } else if (shortest) {
            for (let endCp = startCp; endCp <= N; endCp++) {
              const pending = stringCheckpoint(work);
              if (pending) await pending;
              if (reach[endCp] === 1 && (!acceptEnd || acceptEnd(utf16Offsets[endCp]!))) {
                ends[startOffset] = utf16Offsets[endCp]!;
                break;
              }
            }
          } else {
            for (let endCp = N; endCp >= startCp; endCp--) {
              const pending = stringCheckpoint(work);
              if (pending) await pending;
              if (reach[endCp] === 1 && (!acceptEnd || acceptEnd(utf16Offsets[endCp]!))) {
                ends[startOffset] = utf16Offsets[endCp]!;
                break;
              }
            }
          }
          evaluator.releaseRow(reach);
        }
        work.signal.throwIfAborted();
        return ends;
      } catch (error) {
        resultReservation?.release();
        throw error;
      } finally {
        offsetReservation?.release();
        evaluator.dispose();
      }
    };
  }
  return async (value, shortest = false, suffix = false, acceptEnd) => {
    let rowReservation: ValueReservation | undefined;
    let resultReservation: ValueReservation | undefined;
    try {
      const rowSize = patternTokens.length + 1;
      const resultSize = value.length + 1;
      const initialized = stringCheckpoint(work, rowSize + resultSize);
      if (initialized) await initialized;
      rowReservation = work.allocation?.reserve(64 + rowSize * 8, 0);
      resultReservation = work.allocation?.reserve(64 + resultSize * 8, 0);
      const row = new Float64Array(rowSize).fill(-1);
      const ends = new Float64Array(resultSize).fill(-1);
      let position = value.length;
      while (true) {
        const advanced = stringCheckpoint(work);
        if (advanced) await advanced;
        const character = position < value.length ? String.fromCodePoint(value.codePointAt(position)!) : undefined;
        let diagonal = row[patternTokens.length]!;
        row[patternTokens.length] = (!suffix || position === value.length) && (!acceptEnd || acceptEnd(position)) ? position : -1;
        for (let index = patternTokens.length - 1; index >= 0; index--) {
          const pending = stringCheckpoint(work);
          if (pending) await pending;
          const previous = row[index]!;
          const token = patternTokens[index]!;
          if (token.kind === "star") {
            const skip = row[index + 1]!;
            const consume = character === undefined ? -1 : previous;
            row[index] = skip < 0 ? consume : consume < 0 ? skip : shortest ? Math.min(skip, consume) : Math.max(skip, consume);
          } else {
            const accepts = character !== undefined && token.kind !== "extglob" && acceptsSingleChar(token, character, ignoreCase);
            row[index] = accepts ? diagonal : -1;
          }
          diagonal = previous;
        }
        ends[position] = row[0]!;
        if (position === 0) break;
        position = previousCodePointOffset(value, position);
      }
      work.signal.throwIfAborted();
      return ends;
    } catch (error) {
      resultReservation?.release();
      throw error;
    } finally { rowReservation?.release(); }
  };
}

function matchTokens(patternTokens: PatternToken[], value: string, work: StringWork, start: number, end: number, ignoreCase = false, pathname = false): boolean | Promise<boolean> {
  work.signal.throwIfAborted();
  let position = start;
  let tokenIndex = 0;
  let star = -1;
  let retry = start;
  while (position < end) {
    const pending = stringCheckpoint(work);
    if (pending) return matchTokensAsync(patternTokens, value, work, end, ignoreCase, pathname, position, tokenIndex, star, retry, pending);
    work.signal.throwIfAborted();
    const token = patternTokens[tokenIndex];
    const point = value.codePointAt(position)!;
    if (token?.kind === "star") { star = tokenIndex++; retry = position; }
    else if (token && token.kind !== "extglob" && acceptsSingleChar(token, String.fromCodePoint(point), ignoreCase, pathname)) {
      position += point > 0xffff ? 2 : 1;
      tokenIndex++;
    } else if (star !== -1 && (!pathname || star === patternTokens.length - 1 || value[retry] !== "/")) { tokenIndex = star + 1; retry = nextCodePointOffset(value, retry); position = retry; }
    else return false;
  }
  work.signal.throwIfAborted();
  while (patternTokens[tokenIndex]?.kind === "star") tokenIndex++;
  return tokenIndex === patternTokens.length;
}

async function matchTokensAsync(
  patternTokens: PatternToken[],
  value: string,
  work: StringWork,
  end: number,
  ignoreCase: boolean,
  pathname: boolean,
  position: number,
  tokenIndex: number,
  star: number,
  retry: number,
  initialPending: Promise<void>,
): Promise<boolean> {
  await initialPending;
  while (position < end) {
    work.signal.throwIfAborted();
    const token = patternTokens[tokenIndex];
    const point = value.codePointAt(position)!;
    if (token?.kind === "star") { star = tokenIndex++; retry = position; }
    else if (token && token.kind !== "extglob" && acceptsSingleChar(token, String.fromCodePoint(point), ignoreCase, pathname)) {
      position += point > 0xffff ? 2 : 1;
      tokenIndex++;
    } else if (star !== -1 && (!pathname || star === patternTokens.length - 1 || value[retry] !== "/")) { tokenIndex = star + 1; retry = nextCodePointOffset(value, retry); position = retry; }
    else return false;
    const pending = stringCheckpoint(work);
    if (pending) await pending;
  }
  work.signal.throwIfAborted();
  while (patternTokens[tokenIndex]?.kind === "star") tokenIndex++;
  return tokenIndex === patternTokens.length;
}
