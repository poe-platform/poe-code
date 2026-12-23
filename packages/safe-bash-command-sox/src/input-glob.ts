import { AudioMemory } from "./memory.js";
import { iterateFuseDirectory, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { resolvePath } from "safe-bash-contracts/path";
import { drainCooperativeSteps } from "safe-bash-contracts/yield";
import type { CommandContext } from "safe-bash-contracts";
import type { SoxLimits } from "./index.js";

// POSIX named classes use C-locale byte ranges, independent of the host locale.
function inCharacterClass(name: string, character: string): boolean | undefined {
  const code = character.charCodeAt(0);
  const digit = code >= 48 && code <= 57;
  const upper = code >= 65 && code <= 90;
  const lower = code >= 97 && code <= 122;
  switch (name) {
    case "alnum": return digit || upper || lower;
    case "alpha": return upper || lower;
    case "blank": return code === 9 || code === 32;
    case "cntrl": return code < 32 || code === 127;
    case "digit": return digit;
    case "graph": return code >= 33 && code <= 126;
    case "lower": return lower;
    case "print": return code >= 32 && code <= 126;
    case "punct": return code >= 33 && code <= 126 && !digit && !upper && !lower;
    case "space": return (code >= 9 && code <= 13) || code === 32;
    case "upper": return upper;
    case "xdigit": return digit || (code >= 65 && code <= 70) || (code >= 97 && code <= 102);
  }
}

// SoX's glob-enabled input path uses sorted matches and GLOB_NOCHECK.
export async function inputGlob(name: string, context: CommandContext, limits: SoxLimits, memory = new AudioMemory()): Promise<{
  names: string[]; bytes: number; work: number;
}> {
  if (!["*", "?", "[", "\\"].some(token => name.includes(token)))
    return { names: [name], bytes: 0, work: 0 };
  let bytes = 0, work = 0;
  function chargeWork(amount = 1): void {
    context.signal.throwIfAborted();
    work += amount;
    if (work > limits.maxWorkSamples) throw new Error("Audio work limit exceeded");
  }
  function chargeBytes(amount: number): void {
    bytes += amount;
    if (bytes > limits.maxInputBytes) throw new Error("Input byte limit exceeded");
    chargeWork(amount);
  }
  // Admit text before allocating path components or UTF-8 copies.
  if (name.length > limits.maxInputBytes) throw new Error("Input byte limit exceeded");
  memory.reserve(name.length * 8);
  chargeBytes(new TextEncoder().encode(name).length);
  function* classEnd(pattern: string, start: number): Generator<void, number | undefined, void> {
    if (pattern[start] !== "[" || pattern[start + 1] !== ":") return;
    for (let end = start + 2; end < pattern.length; end++) {
      chargeWork();
      if (work % 1024 === 0) yield;
      if (pattern[end] === ":" && pattern[end + 1] === "]") return end + 1;
      if (pattern[end] === "]") return;
    }
  }
  function* matches(pattern: string, candidate: string): Generator<void, boolean, void> {
    if (candidate.startsWith(".") && !pattern.startsWith(".") && !pattern.startsWith("\\.")) return false;
    let positions = new Set([0]);
    for (let i = 0; i < pattern.length; i++) {
      chargeWork();
      const token = pattern[i]!;
      let literal = token;
      let contents: string | undefined;
      if (token === "\\") literal = pattern[++i] ?? "\\";
      if (token === "[") {
        let end = i + 1;
        if (pattern[end] === "!" || pattern[end] === "^") end++;
        if (pattern[end] === "]") end++;
        while (end < pattern.length && pattern[end] !== "]") {
          chargeWork();
          if (work % 1024 === 0) yield;
          const namedEnd = yield* classEnd(pattern, end);
          if (namedEnd !== undefined) end = namedEnd;
          else if (pattern[end] === "\\") end++;
          end++;
        }
        if (end < pattern.length) { contents = pattern.slice(i + 1, end); i = end; }
      }
      const next = new Set<number>();
      if (token === "*" && positions.size) {
        let start = candidate.length;
        for (const position of positions) { chargeWork(); start = Math.min(start, position); }
        for (let position = start; position <= candidate.length; position++) {
          chargeWork();
          if (work % 1024 === 0) yield;
          next.add(position);
        }
      } else for (const position of positions) {
        chargeWork();
        if (work % 1024 === 0) yield;
        const character = candidate[position];
        if (character === undefined) continue;
        let included = token === "?" || character === literal;
        if (contents !== undefined) {
          const negated = contents.startsWith("!") || contents.startsWith("^");
          included = false;
          for (let c = Number(negated); c < contents.length; c++) {
            chargeWork();
            if (work % 1024 === 0) yield;
            const namedEnd = yield* classEnd(contents, c);
            if (namedEnd !== undefined) {
              const member = inCharacterClass(contents.slice(c + 2, namedEnd - 1), character);
              if (member === undefined) return false;
              included ||= member;
              c = namedEnd;
              continue;
            }
            let start = contents[c]!;
            if (start === "\\" && c + 1 < contents.length) start = contents[++c]!;
            if (contents[c + 1] === "-" && c + 2 < contents.length) {
              let end = contents[c += 2]!;
              if (end === "\\" && c + 1 < contents.length) end = contents[++c]!;
              included ||= character >= start && character <= end;
            } else included ||= character === start;
          }
          if (negated) included = !included;
        }
        if (included) next.add(position + 1);
      }
      positions = next;
      if (!positions.size) return false;
    }
    return positions.has(candidate.length);
  }
  const parts = name.split("/").filter(Boolean);
  let paths = [name.startsWith("/") ? "/" : context.cwd];
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for (const [index, pattern] of parts.entries()) {
    const next: string[] = [];
    const last = index === parts.length - 1;
    function add(path: string): void {
      if (last && next.length >= limits.maxFiles) throw new Error("Input file limit exceeded");
      if (path.length > limits.maxInputBytes - bytes) throw new Error("Input byte limit exceeded");
      memory.reserve(path.length * 8 + 64);
      chargeBytes(new TextEncoder().encode(path).length);
      next.push(path);
    }
    for (const directory of paths) {
      chargeWork();
      try {
        if (!["*", "?", "[", "\\"].some(token => pattern.includes(token))) {
          const path = resolvePath(directory, pattern);
          if (last) await statFusePath(context.fs, path, { signal: context.signal });
          add(path);
          continue;
        }
        for await (const entry of iterateFuseDirectory(context.fs, directory, {
          signal: context.signal,
          maxEntries: limits.maxWorkSamples - work,
          maxBytes: limits.maxInputBytes - bytes
        })) {
          chargeBytes(entry.name.length);
          // Two matcher position sets plus decoded text, before either is built.
          const releaseCandidate = memory.reserve((entry.name.length + 1) * 64);
          try {
            const candidate = decoder.decode(entry.name);
            if (await drainCooperativeSteps(matches(pattern, candidate), context.signal))
              add(resolvePath(directory, candidate));
          } finally { releaseCandidate(); }
        }
      } catch (error) {
        context.signal.throwIfAborted();
        if (error instanceof Error && "code" in error && ["ENOENT", "ENOTDIR"].includes(String(error.code))) continue;
        throw error;
      }
    }
    paths = next;
  }
  paths.sort((a, b) => {
    chargeWork(a.length + b.length);
    return a < b ? -1 : a > b ? 1 : 0;
  });
  return { names: paths.length ? paths : [name], bytes, work };
}
