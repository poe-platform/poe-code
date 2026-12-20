import type { CommandContext } from "safe-bash-contracts/command";
import { yieldTurn } from "safe-bash-contracts/yield";
import { iterateFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { encodeUtf8, type MediaBudgetTracker } from "@poe-code/mp4-ast";
import { resolvePath } from "./input-path.js";

export async function* imageGlobPaths(context: Pick<CommandContext, "fs" | "cwd" | "signal">, pattern: string, budget: MediaBudgetTracker): AsyncGenerator<string> {
  let paths = [pattern.startsWith("/") ? "/" : ""];
  let reserved = 0, visited = 0;
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  try {
    for (const component of pattern.split("/").filter(Boolean)) {
      const matches: string[] = [];
      for (const directory of paths) {
        context.signal.throwIfAborted();
        budget.checkCpu();
        if (component === "." || component === "..") {
          const path = directory + (directory && !directory.endsWith("/") ? "/" : "") + component;
          reserved += path.length * 2; budget.allocateMemory(path.length * 2);
          matches.push(path);
          continue;
        }
        try {
          for await (const entry of iterateFuseDirectory(context.fs, resolvePath(context.cwd, directory), { signal: context.signal })) {
            context.signal.throwIfAborted();
            budget.checkCpu();
            if (++visited % 256 === 0) await yieldTurn(context.signal);
            const name = decoder.decode(entry.name);
            if (name.startsWith(".") && !component.startsWith(".") && !component.startsWith("\\.")) continue;
            if (!matchesImageGlob(component, name, budget)) continue;
            const path = directory + (directory && !directory.endsWith("/") ? "/" : "") + name;
            budget.checkSamples(matches.length + 1);
            reserved += path.length * 2; budget.allocateMemory(path.length * 2);
            matches.push(path);
          }
        } catch (error) {
          context.signal.throwIfAborted();
          if (!["ENOENT", "ENOTDIR"].includes((error as { code?: string }).code ?? "")) throw error;
        } finally {
          context.signal.throwIfAborted();
          budget.checkCpu();
        }
      }
      paths = matches;
    }
    // UTF-8 byte order is code-point order, unlike JavaScript's UTF-16 sort.
    paths.sort((a, b) => {
      context.signal.throwIfAborted();
      budget.checkCpu();
      for (let i = 0, j = 0; i < a.length && j < b.length; i++, j++) {
        const left = a.codePointAt(i)!, right = b.codePointAt(j)!;
        if (left !== right) return left - right;
        if (left > 0xffff) i++;
        if (right > 0xffff) j++;
      }
      return a.length - b.length;
    });
    yield* paths;
  } finally { budget.releaseMemory(reserved); }
}

function matchesImageGlob(pattern: string, name: string, budget: MediaBudgetTracker): boolean {
  // C-locale glob tokens consume UTF-8 bytes, including literals and brackets.
  pattern = Array.from(encodeUtf8(pattern), byte => String.fromCharCode(byte)).join("");
  const characters = Array.from(encodeUtf8(name), byte => String.fromCharCode(byte));
  let positions = new Set([0]);
  for (let i = 0; i < pattern.length; i++) {
    budget.checkCpu();
    const token = pattern[i]!;
    const next = new Set<number>();
    if (token === "*") {
      let start = characters.length;
      for (const p of positions) start = Math.min(start, p);
      for (let p = start; p <= characters.length; p++) next.add(p);
    } else {
      let literal = token;
      let contents: string | undefined;
      if (token === "\\") literal = pattern[++i] ?? "\\";
      if (token === "[") {
        let end = i + 1;
        if (pattern[end] === "!" || pattern[end] === "^") end++;
        if (pattern[end] === "]") end++;
        while (end < pattern.length && pattern[end] !== "]") {
          if (pattern[end] === "\\" && end + 1 < pattern.length) end += 2;
          else if (pattern.startsWith("[:", end) && pattern.indexOf(":]", end + 2) !== -1) {
            end = pattern.indexOf(":]", end + 2) + 2;
          } else end++;
        }
        if (end < pattern.length) { contents = pattern.slice(i + 1, end); i = end; }
      }
      for (const p of positions) {
        budget.checkCpu();
        const character = characters[p];
        if (character === undefined) continue;
        let matches = token === "?" || character === literal;
        if (contents !== undefined) {
          const negated = contents[0] === "!" || contents[0] === "^";
          let included = false;
          for (let c = negated ? 1 : 0; c < contents.length; c++) {
            budget.checkCpu();
            if (contents.startsWith("[:", c)) {
              const end = contents.indexOf(":]", c + 2);
              if (end !== -1) {
                const lower = character >= "a" && character <= "z";
                const upper = character >= "A" && character <= "Z";
                const digit = character >= "0" && character <= "9";
                // POSIX character classes use the C locale, like byte-wise ranges.
                const classes: Record<string, boolean> = {
                  alnum: lower || upper || digit,
                  alpha: lower || upper,
                  blank: character === " " || character === "\t",
                  cntrl: character < " " || character === "\x7f",
                  digit,
                  graph: character >= "!" && character <= "~",
                  lower,
                  print: character >= " " && character <= "~",
                  punct: character >= "!" && character <= "~" && !lower && !upper && !digit,
                  space: " \t\n\r\v\f".includes(character),
                  upper,
                  xdigit: digit || (character >= "a" && character <= "f") || (character >= "A" && character <= "F")
                };
                const className = contents.slice(c + 2, end);
                if (!Object.hasOwn(classes, className)) return false;
                included ||= classes[className]!;
                c = end + 1;
                continue;
              }
            }
            let start = contents[c]!;
            if (start === "\\" && c + 1 < contents.length) start = contents[++c]!;
            if (contents[c + 1] === "-" && c + 2 < contents.length) {
              included ||= character >= start && character <= contents[c + 2]!;
              c += 2;
            } else included ||= character === start;
          }
          matches = negated ? !included : included;
        }
        if (matches) next.add(p + 1);
      }
    }
    positions = next;
    if (positions.size === 0) return false;
  }
  return positions.has(characters.length);
}
