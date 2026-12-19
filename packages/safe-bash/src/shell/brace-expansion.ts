import { shellValueByteLength } from "../contracts/value.js";
import type { ShellValue } from "../contracts/value.js";
import { yieldTurn } from "../contracts/yield.js";
import type { Word, WordPart } from "./parser.js";
import { expansionSpellings, parseBraceWord } from "./parser.js";
import { ShellSyntaxError } from "./types.js";
import type { Budget } from "./runtime.js";
const intToStr = (n: number): string => String(n);

type Node = { count: number; bytes: number } & (
  | { kind: "part"; part: WordPart }
  | { kind: "product"; children: Node[] }
  | { kind: "choice"; children: Node[]; ends: number[] | undefined }
  | { kind: "range"; start: bigint; step: bigint; width: number; numeric: boolean }
);

interface Frame {
  branches: Node[][];
  sequence?: boolean;
}

export class BraceExpansionFailure extends Error {}

export interface CachedBraceProduct {
  readonly words: readonly { word: Word; bytes: number }[];
  readonly expansionBytes: number;
  readonly allocationBytes: number;
  readonly parseUnits: number;
}

function isSimpleUnpaddedInt(s: string): boolean {
  const len = s.length;
  if (len === 0 || len > 10) return false;
  let start = 0;
  if (s.charCodeAt(0) === 45) {
    if (len === 1) return false;
    start = 1;
  }
  if (len - start > 1 && s.charCodeAt(start) === 48) return false;
  for (let i = start; i < len; i++) {
    const c = s.charCodeAt(i);
    if (c < 48 || c > 57) return false;
  }
  return true;
}

// Only unquoted unit ranges with inert affixes can bypass later expansion.
export function parseNumericBraceRange(word: Word): {
  start: number; step: number; count: number; prefix: string; suffix: string; maxTermBytes: number;
} | undefined {
  if (word.parts.length !== 1) return undefined;
  const part = word.parts[0]!;
  if (part.kind !== "text" || part.quoted || part.byteValue) {
    return undefined;
  }
  const text = part.value;
  const open = text.indexOf("{");
  if (open < 0) {
    return undefined;
  }
  const close = text.indexOf("}", open + 1);
  if (close < 0) {
    return undefined;
  }
  for (let i = 0; i < text.length; i++) {
    if (i === open || i === close) continue;
    const c = text.charCodeAt(i);
    if (
      c === 123 || c === 125 || c === 44 || c === 92 || c === 126 ||
      c === 40 || c === 42 || c === 63 || c === 91 || c === 32 || c === 9 || c === 10
    ) {
      return undefined;
    }
  }
  const inner = text.slice(open + 1, close);
  const dot = inner.indexOf("..");
  if (dot <= 0) {
    return undefined;
  }
  const stepDot = inner.indexOf("..", dot + 2);
  if (stepDot >= 0) {
    const stride = inner.slice(stepDot + 2);
    // Range direction comes from the endpoints, including for signed strides.
    if (stride !== "1" && stride !== "-1" && stride !== "+1") {
      return undefined;
    }
  }
  const startStr = inner.slice(0, dot);
  const endStr = inner.slice(dot + 2, stepDot < 0 ? undefined : stepDot);
  if (!isSimpleUnpaddedInt(startStr) || !isSimpleUnpaddedInt(endStr)) {
    return undefined;
  }
  const start = Number(startStr);
  const end = Number(endStr);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
    return undefined;
  }
  const count = Math.abs(end - start) + 1;
  const prefix = text.slice(0, open);
  const suffix = text.slice(close + 1);
  const prefixBytes = shellValueByteLength(prefix);
  const suffixBytes = shellValueByteLength(suffix);
  const maxTermBytes = prefixBytes + suffixBytes + Math.max(startStr.length, endStr.length);
  return { start, step: start <= end ? 1 : -1, count, prefix, suffix, maxTermBytes };
}

export interface CachedBraceRange {
  readonly values: readonly string[];
  readonly totalCharLen: number;
  readonly maxTermBytes: number;
}

export function tryFastExpandBraceRange(
  word: Word,
  budget: Budget,
  reserveBytes?: (bytes: number, objects: number) => void,
): string[] | undefined;
export function tryFastExpandBraceRange(
  word: Word,
  budget: Budget,
  reserveBytes: ((bytes: number, objects: number) => void) | undefined,
  signal: AbortSignal,
): string[] | Promise<string[]> | undefined;
export function tryFastExpandBraceRange(
  word: Word,
  budget: Budget,
  reserveBytes?: (bytes: number, objects: number) => void,
  signal?: AbortSignal,
): string[] | Promise<string[]> | undefined {
  // Parsed words can outlive the execution in the global eval cache.
  const cache = budget.braceRanges ??= new WeakMap();
  const cached = cache.get(word);
  if (cached !== undefined) {
    if (cached === null) return undefined;
    if (cached.values.length > budget.limits.maxExpansionFields || cached.values.length * cached.maxTermBytes > budget.limits.maxExpansionBytes) {
      return undefined;
    }
    budget.cpuCheckpoint();
    reserveBytes?.(cached.values.length * 32 + cached.totalCharLen * 2, 0);
    return cached.values as string[];
  }
  const range = parseNumericBraceRange(word);
  if (!range) { cache.set(word, null); return undefined; }
  const { start, step, count, prefix, suffix, maxTermBytes } = range;
  // Synchronous callers must defer large ranges without poisoning the cache.
  if (!signal && count > 16384) return undefined;
  if (count > budget.limits.maxExpansionFields || count * maxTermBytes > budget.limits.maxExpansionBytes) return undefined;
  budget.cpuCheckpoint();
  reserveBytes?.(count * 32, 0);
  const out: string[] = [];
  let index = 0;
  let cur = start;
  let totalCharLen = 0;
  const fill = (end: number): void => {
    budget.cpuCheckpoint();
    let charLen = 0;
    if (prefix.length === 0 && suffix.length === 0) {
      for (; index < end; index++, cur += step) {
        const s = intToStr(cur);
        charLen += s.length;
        out[index] = s;
      }
    } else {
      for (; index < end; index++, cur += step) {
        const s = `${prefix}${cur}${suffix}`;
        charLen += s.length;
        out[index] = s;
      }
    }
    reserveBytes?.(charLen * 2, 0);
    totalCharLen += charLen;
  };
  const finish = (): string[] => {
    cache.set(word, { values: out, totalCharLen, maxTermBytes });
    return out;
  };
  if (!signal || count <= 1024) {
    fill(count);
    return finish();
  }
  return (async () => {
    while (index < count) {
      fill(Math.min(index + 1024, count));
      if (index < count) await yieldTurn(signal);
    }
    return finish();
  })();
}

async function integer(text: string, checkpoint: () => Promise<void>): Promise<bigint | undefined> {
  let offset = text.startsWith("-") || text.startsWith("+") ? 1 : 0;
  if (offset === text.length) return undefined;
  while (text[offset] === "0") { if (offset % 1024 === 0) await checkpoint(); offset++; }
  if (text.length - offset > 19) return undefined;
  for (let index = offset; index < text.length; index++) if (text[index]! < "0" || text[index]! > "9") return undefined;
  const value = BigInt(text.slice(offset) || "0") * (text.startsWith("-") ? -1n : 1n);
  return value < -9223372036854775808n || value > 9223372036854775807n ? undefined : value;
}

export async function* expandBraces(word: Word, budget: Budget, signal: AbortSignal): AsyncGenerator<Word> {
  const allocation = budget.values.scope();
  let work = 0;
  let changed = false;
  let parseUnits = 0;
  let allocationBytes = 0;
  const checkpoint = async (): Promise<void> => {
    budget.cpuCheckpoint();
    signal.throwIfAborted();
    if (++work % 128 === 0) await yieldTurn(signal);
  };
  const admit = (bytes = 64): void => {
    budget.parsing.admit();
    parseUnits++;
    allocation.reserveBytes(bytes);
    allocationBytes += bytes;
  };
  const sum = (left: number, right: number, limit: "maxExpansionFields" | "maxExpansionBytes"): number => {
    if (right > budget.limits[limit] - left) budget.fail(limit);
    return left + right;
  };
  const multiply = (left: number, right: number, limit: "maxExpansionFields" | "maxExpansionBytes"): number => {
    if (left !== 0 && right > Math.floor(budget.limits[limit] / left)) budget.fail(limit);
    return left * right;
  };
  const partNode = (part: WordPart): Node => {
    admit();
    return { kind: "part", part, count: 1, bytes: part.kind === "text" ? shellValueByteLength(part.byteValue ?? part.value) : 0 };
  };
  const textNode = (value: string): Node => {
    admit(value.length * 2);
    return partNode({ kind: "text", value, quoted: false });
  };
  const product = async (children: Node[]): Promise<Node> => {
    admit();
    let count = 1;
    let bytes = 0;
    for (const child of children) {
      await checkpoint();
      bytes = sum(multiply(bytes, child.count, "maxExpansionBytes"), multiply(child.bytes, count, "maxExpansionBytes"), "maxExpansionBytes");
      count = multiply(count, child.count, "maxExpansionFields");
    }
    return { kind: "product", children, count, bytes };
  };
  const sequence = async (children: Node[]): Promise<Node | undefined> => {
    if (children.length !== 1 || children[0]!.kind !== "part") return undefined;
    const part = children[0]!.part;
    if (part.kind !== "text" || part.quoted || part.byteValue) return undefined;
    admit(32);
    const pieces: string[] = [];
    let startOffset = 0;
    for (let offset = 0; offset < part.value.length; offset++) {
      if (offset % 1024 === 0) await checkpoint();
      if (part.value[offset] !== "." || part.value[offset + 1] !== ".") continue;
      if (pieces.length === 2) return undefined;
      admit(16 + (offset - startOffset) * 2);
      pieces.push(part.value.slice(startOffset, offset));
      startOffset = offset + 2;
      offset++;
    }
    if (!pieces.length) return undefined;
    admit(16 + (part.value.length - startOffset) * 2);
    pieces.push(part.value.slice(startOffset));
    const first = pieces[0]!;
    const last = pieces[1]!;
    admit(256);
    let start = await integer(first, checkpoint);
    let end = await integer(last, checkpoint);
    const numeric = start !== undefined && end !== undefined;
    if (!numeric) {
      const alphabetic = (value: string): boolean => value.length === 1 && (value >= "a" && value <= "z" || value >= "A" && value <= "Z");
      if (!alphabetic(first) || !alphabetic(last)) return undefined;
      start = BigInt(first.charCodeAt(0));
      end = BigInt(last.charCodeAt(0));
    }
    let step = pieces.length === 3 ? await integer(pieces[2]!, checkpoint) : 1n;
    // Bash cannot represent the magnitude of the minimum signed 64-bit stride.
    if (step === undefined || step === -9223372036854775808n) return undefined;
    if (step < 0n) step = -step;
    if (step === 0n) step = 1n;
    const distance = end! - start!;
    const cardinality = (distance < 0n ? -distance : distance) / step + 1n;
    if (budget.limits.maxExpansionFields !== Infinity && cardinality > BigInt(budget.limits.maxExpansionFields)) budget.fail("maxExpansionFields");
    const padded = (value: string): boolean => value.length > 1 && value.startsWith("0") || value.length > 2 && value.startsWith("-0");
    const width = numeric && (padded(first) || padded(last)) ? Math.max(first.length, last.length) : 0;
    const count = Number(cardinality);
    const termBytes = numeric ? Math.max(width, start!.toString().length, end!.toString().length) : 1;
    const bytes = multiply(count, termBytes, "maxExpansionBytes");
    admit();
    return { kind: "range", start: start!, step: distance < 0n ? -step : step, width, numeric, count, bytes };
  };
  try {
    const cached = budget.braceProducts?.get(word);
    if (cached) {
      await checkpoint();
      if (cached.words.length > budget.limits.maxExpansionFields) budget.fail("maxExpansionFields");
      if (cached.expansionBytes > budget.limits.maxExpansionBytes) budget.fail("maxExpansionBytes");
      budget.parsing.admit(cached.parseUnits);
      allocation.reserveBytes(cached.allocationBytes);
      for (const expanded of cached.words) {
        await checkpoint();
        const materialized = budget.values.scope();
        try {
          materialized.reserveBytes(expanded.bytes);
          yield expanded.word;
        } finally { materialized.close(); }
      }
      return;
    }
    admit();
    const frames: Frame[] = [{ branches: [[]] }];
    const append = (node: Node): void => { frames.at(-1)!.branches.at(-1)!.push(node); };
    // Brace expansion balances literal braces inside ${...}, whereas parameter
    // parsing ends at the first unquoted }. Keep the remaining closers in this
    // alternative instead of letting them close an enclosing brace list.
    let parameterBraces = 0;
    const parameterOperand = async (operand: Word): Promise<void> => {
      for (const part of operand.parts) {
        await checkpoint();
        if (part.quoted) continue;
        if (part.kind === "text") {
          for (let offset = 0; offset < part.value.length; offset++) {
            if (offset % 1024 === 0) await checkpoint();
            if (part.value[offset] === "{") parameterBraces++;
            else if (part.value[offset] === "}" && parameterBraces) parameterBraces--;
          }
        } else if (part.kind === "variable") {
          if (part.alternate) await parameterOperand(part.alternate);
          if (part.replacement) await parameterOperand(part.replacement);
        }
      }
    };
    for (const part of word.parts) {
      await checkpoint();
      if (part.kind === "variable" && !part.quoted) {
        if (part.alternate) await parameterOperand(part.alternate);
        if (part.replacement) await parameterOperand(part.replacement);
      }
      if (part.kind !== "text" || part.quoted || part.byteValue) { append(partNode(part)); continue; }
      let start = 0;
      for (let offset = 0; offset < part.value.length; offset++) {
        if (offset % 1024 === 0) { budget.parsing.admit(); parseUnits++; await checkpoint(); }
        const character = part.value[offset]!;
        if (parameterBraces) {
          if (character === "{") parameterBraces++;
          else if (character === "}") parameterBraces--;
          continue;
        }
        if (character === "." && part.value[offset + 1] === "." && part.value[offset + 2] !== "}") frames.at(-1)!.sequence = true;
        if (character !== "{" && character !== "}" && character !== ",") continue;
        if (frames.length === 1 && character !== "{") continue;
        if (start < offset) {
          admit((offset - start) * 2);
          append(textNode(part.value.slice(start, offset)));
        }
        start = offset + 1;
        if (character === "{") { admit(); frames.push({ branches: [[]] }); }
        else if (character === "," && frames.length > 1) { admit(); frames.at(-1)!.branches.push([]); }
        else if (character === "}" && frames.length > 1) {
          // A top-level candidate keeps early closers as text until a comma or
          // sequence makes it expandable. Nested braces still balance normally.
          if (frames.length === 2 && frames[1]!.branches.length === 1 && !frames[1]!.sequence) {
            append(textNode("}"));
            continue;
          }
          const frame = frames.pop()!;
          if (frame.branches.length > 1) {
            admit(frame.branches.length * 8);
            const children: Node[] = [];
            for (const branch of frame.branches) children.push(await product(branch));
            let count = 0;
            let bytes = 0;
            let uniform = true;
            for (const child of children) {
              await checkpoint();
              count = sum(count, child.count, "maxExpansionFields");
              bytes = sum(bytes, child.bytes, "maxExpansionBytes");
              uniform &&= child.count === children[0]!.count;
            }
            // Equal-sized alternatives need only division; uneven alternatives
            // retain exclusive end ranks for binary search during materialization.
            let ends: number[] | undefined;
            if (!uniform) {
              admit(children.length * 8);
              ends = [];
              let end = 0;
              for (const child of children) {
                await checkpoint();
                end += child.count;
                ends.push(end);
              }
            }
            append({ kind: "choice", children, ends, count, bytes });
            changed = true;
          } else {
            const children = frame.branches[0]!;
            const range = await sequence(children);
            if (range) { append(range); changed = true; }
            else { append(textNode("{")); append(await product(children)); append(textNode("}")); }
          }
        } else append(textNode(character));
      }
      if (start < part.value.length) {
        if (start === 0) append(partNode(part));
        else { admit((part.value.length - start) * 2); append(textNode(part.value.slice(start))); }
      }
    }
    while (frames.length > 1) {
      await checkpoint();
      const frame = frames.pop()!;
      append(textNode("{"));
      for (let index = 0; index < frame.branches.length; index++) {
        if (index) append(textNode(","));
        append(await product(frame.branches[index]!));
      }
    }
    if (!changed) { yield word; return; }
    const root = await product(frames[0]!.branches[0]!);
    // Bound both each product and the execution's cache. Only literal syntax is
    // retained; pathname/tilde expansion still runs on every yielded word.
    const literal = word.parts.length === 1 ? word.parts[0] : undefined;
    const reusable = literal?.kind === "text" && !literal.quoted && !literal.byteValue &&
      literal.value.length <= 1024 && !literal.value.includes("..") &&
      root.count <= 1024 && root.bytes <= 16 * 1024 && (budget.braceProducts?.size ?? 0) < 16;
    const words: { word: Word; bytes: number }[] | undefined = reusable ? [] : undefined;
    for (let rank = 0; rank < root.count; rank++) {
      await checkpoint();
      const materialized = budget.values.scope();
      let materializedBytes = 0;
      const reserve = (bytes: number): void => {
        materialized.reserveBytes(bytes);
        materializedBytes += bytes;
      };
      try {
        reserve(64);
        const parts: WordPart[] = [];
        const generatedSyntax = new WeakSet<WordPart>();
        let textFragments: string[] | undefined;
        let textLength = 0;
        const flushText = (): void => {
          if (!textFragments) return;
          reserve(textLength * 2);
          parts[parts.length - 1] = { kind: "text", value: textFragments.join(""), quoted: false };
          textFragments = undefined;
          textLength = 0;
        };
        const pending = [{ node: root, rank }];
        while (pending.length) {
          await checkpoint();
          const current = pending.pop()!;
          const node = current.node;
          if (node.kind === "product") {
            reserve(node.children.length * 32);
            let divisor = 1;
            for (let index = node.children.length - 1; index >= 0; index--) {
              await checkpoint();
              const child = node.children[index]!;
              pending.push({ node: child, rank: Math.floor(current.rank / divisor) % child.count });
              divisor *= child.count;
            }
          } else if (node.kind === "choice") {
            let index: number;
            let rank: number;
            if (node.ends) {
              let low = 0;
              let high = node.ends.length - 1;
              while (low < high) {
                await checkpoint();
                const middle = Math.floor((low + high) / 2);
                if (current.rank < node.ends[middle]!) high = middle;
                else low = middle + 1;
              }
              index = low;
              rank = current.rank - (index === 0 ? 0 : node.ends[index - 1]!);
            } else {
              const size = node.children[0]!.count;
              index = Math.floor(current.rank / size);
              rank = current.rank % size;
            }
            reserve(32);
            pending.push({ node: node.children[index]!, rank });
          } else {
            reserve(64);
            let part: WordPart;
            if (node.kind === "part") part = node.part;
            else {
              const value = node.start + BigInt(current.rank) * node.step;
              reserve(Math.max(node.width, 32) * 2);
              const digits = node.numeric ? (value < 0n ? -value : value).toString() : String.fromCharCode(Number(value));
              const text = node.numeric ? (value < 0n ? "-" : "") + digits.padStart(node.width - Number(value < 0n), "0") : digits;
              part = { kind: "text", value: text, quoted: false };
              if (!node.numeric && (text === "\\" || text === "`")) { reserve(32); generatedSyntax.add(part); }
            }
            const previous = parts.at(-1);
            if (part.kind === "text" && !part.quoted && !part.byteValue && !generatedSyntax.has(part) && previous?.kind === "text" && !previous.quoted && !previous.byteValue && !generatedSyntax.has(previous)) {
              // Keep fragment references as scratch, then reserve the joined
              // string once instead of retaining every intermediate prefix.
              if (!textFragments) {
                reserve(32);
                textFragments = [previous.value];
                textLength = previous.value.length;
              }
              reserve(32);
              textFragments.push(part.value);
              textLength += part.value.length;
            } else { flushText(); parts.push(part); }
          }
        }
        flushText();
        for (let index = 0; index < parts.length; index++) {
          await checkpoint();
          const part = parts[index]!;
          if (!generatedSyntax.has(part) || part.kind !== "text") continue;
          reserve(128);
          const fragments: string[] = [];
          const opaque = new Map<number, ShellValue>();
          let length = 0;
          for (let position = index; position < parts.length; position++) {
            await checkpoint();
            const current = parts[position]!;
            const spelling = expansionSpellings.get(current);
            reserve(32);
            let fragment: string;
            if (current.kind === "text" && current.byteValue) {
              reserve(64);
              opaque.set(length + 1, current.byteValue);
              fragment = "'\0'";
            } else if (current.kind === "text" && spelling?.ansi) {
              reserve(current.value.length * 8 + 4);
              fragment = "'" + current.value.replaceAll("'", "'\\''") + "'";
            } else if (spelling && (current.kind !== "text" || current.quoted)) {
              reserve((spelling.end - spelling.start) * 2);
              fragment = spelling.source.slice(spelling.start, spelling.end);
            } else if (current.kind === "text") fragment = current.value;
            else throw new BraceExpansionFailure("Missing lexical provenance in brace expansion");
            length = sum(length, fragment.length, "maxExpansionBytes");
            fragments.push(fragment);
          }
          reserve(length * 2);
          let replayed: Word;
          try { replayed = parseBraceWord(fragments.join(""), opaque, budget.parsing); }
          catch (error) {
            if (!(error instanceof ShellSyntaxError)) throw error;
            throw new BraceExpansionFailure(error.reason);
          }
          reserve(replayed.parts.length * 32);
          parts.length = index;
          for (const replayedPart of replayed.parts) parts.push(replayedPart);
          break;
        }
        const expanded = { parts, offset: word.offset };
        words?.push({ word: expanded, bytes: materializedBytes });
        yield expanded;
      } finally { materialized.close(); }
    }
    // Interrupted consumers must never publish a partial product. Parsed words
    // can outlive execution in the eval cache, so keep these on the budget.
    if (words && (budget.braceProducts?.size ?? 0) < 16) (budget.braceProducts ??= new Map()).set(word, {
      words, expansionBytes: root.bytes, allocationBytes, parseUnits,
    });
  } finally { allocation.close(); }
}
