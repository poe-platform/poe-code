import { readFuseFileStream } from "@poe-code/safe-fs/runtime-core";
import {
  basename,
  FsError,
  iterateFuseDirectory,
  joinPath,
  pathOf,
  readBytes,
  statFusePath,
  type CommandContext
} from "safe-bash-contracts";
import { yieldTurn } from "safe-bash-contracts/yield";
import { UsageError } from "safe-bash-graphviz-engine/common";
import { Pattern } from "safe-bash-regex-engine";
import { Budget } from "safe-bash-regex-engine/text/budget";
import type { SvgoLimits } from "./index.js";

export async function isDirectory(context: CommandContext, path: string): Promise<boolean> {
  if (path === "-") return false;
  try {
    return (
      (
        await statFusePath(context.fs, pathOf(context, path), {
          signal: context.signal,
          followFinal: false
        })
      ).type === "directory"
    );
  } catch (error) {
    if (!(error instanceof FsError) || error.code !== "ENOENT") throw error;
    return path.endsWith("/");
  }
}

export async function collectInputs(
  context: CommandContext,
  inputs: readonly string[],
  outputs: readonly string[],
  folder: string | undefined,
  recursive: boolean,
  exclusions: readonly string[],
  limits: SvgoLimits,
  announce: (folder: string) => Promise<void>
): Promise<{ input: string; output: string }[]> {
  const budget = new Budget(context, { maxSteps: Math.max(1, limits.maxLayoutCost) });
  const patterns = exclusions.map((source) => {
    context.checkBudget?.();
    // SVGO uses JavaScript character classes and word boundaries, not jq Unicode rules.
    // Expand only unescaped shorthand tokens, including tokens within classes.
    let translated = "", bracket = false;
    for (let offset = 0; offset < source.length; offset++) {
      budget.step();
      const character = source[offset]!;
      if (character === "\\" && offset + 1 < source.length) {
        const escaped = source[++offset]!;
        if (escaped === "x" || escaped === "u") {
          const width = escaped === "x" ? 2 : 4;
          const digits = source.slice(offset + 1, offset + 1 + width);
          if (digits.length === width && [...digits].every(digit => "0123456789abcdefABCDEF".includes(digit))) {
            budget.step(width);
            const literal = String.fromCharCode(parseInt(digits, 16));
            translated += "\\^$.*+?()[]{}|-".includes(literal) ? "\\" + literal : literal;
            offset += width;
          } else {
            // Without a Unicode flag, incomplete escapes are identity escapes.
            translated += escaped;
          }
        } else if (escaped === "d" || escaped === "D") {
          // JavaScript digit shorthands are ASCII, unlike jq's Unicode digits.
          const ranges = escaped === "d" ? "0-9" : "\0-/:-\uffff";
          translated += bracket ? ranges : `[${ranges}]`;
        } else if (escaped === "s" || escaped === "S") {
          const ranges = escaped === "s"
            ? "\t-\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
            : "\0-\b\u000e-\u001f!-\u009f\u00a1-\u167f\u1681-\u1fff\u200b-\u2027\u202a-\u202e\u2030-\u205e\u2060-\u2fff\u3001-\ufefe\uff00-\uffff";
          translated += bracket ? ranges : `[${ranges}]`;
        } else if (escaped === "w" || escaped === "W") {
          const ranges = escaped === "w" ? "A-Za-z0-9_"
            : "\0-/:-@[-^`{-\uffff";
          translated += bracket ? ranges : `[${ranges}]`;
        } else if (!bracket && (escaped === "b" || escaped === "B")) {
          // Zero-width assertions preserve captures and use the same work budget.
          const word = "[A-Za-z0-9_]";
          translated += escaped === "b"
            ? `(?:(?<=${word})(?!${word})|(?<!${word})(?=${word}))`
            : `(?:(?<=${word})(?=${word})|(?<!${word})(?!${word}))`;
        } else if (bracket && escaped === "b") translated += "\b";
        else translated += character + escaped;
      } else {
        if (character === "[") bracket = true;
        else if (character === "]") bracket = false;
        translated += character;
      }
    }
    return new Pattern(translated, true, false, "jq-utf16", "", {
      maxPatternInstructions: limits.maxLayoutCost
    });
  });
  const jobs: { input: string; output: string }[] = [];
  let entries = 0;
  const admit = () => {
    context.checkBudget?.();
    if (++entries > limits.maxEntries) throw new UsageError("directory entry limit exceeded");
  };
  const folders: { input: string; output: string }[] = [];
  if (folder !== undefined) folders.push({ input: folder, output: outputs[0] ?? folder });
  const outputDirectory = outputs.length === 1 && (await isDirectory(context, outputs[0]!));
  for (let i = 0; i < inputs.length; i++) {
    admit();
    const input = inputs[i]!;
    const directory = await isDirectory(context, input);
    const output =
      outputDirectory && input !== "-"
        ? directory
          ? input
          : joinPath(outputs[0]!, basename(input))
        : (outputs[i] ?? input);
    (directory ? folders : jobs).push({ input, output });
  }
  for (const root of folders) {
    await announce(root.input);
    const pending = [root];
    const before = jobs.length;
    while (pending.length) {
      const current = pending.pop()!;
      context.checkBudget?.();
      await yieldTurn(context.signal);
      for await (const entry of iterateFuseDirectory(context.fs, pathOf(context, current.input), {
        signal: context.signal,
        maxEntries: limits.maxEntries - entries,
        maxBytes: limits.maxInputBytes
      })) {
        admit();
        await yieldTurn(context.signal);
        const name = new TextDecoder("utf-8", { fatal: true }).decode(entry.name);
        const next = {
          input: joinPath(pathOf(context, current.input), name),
          output: joinPath(current.output, name)
        };
        if (entry.type === "directory") {
          if (recursive) pending.push(next);
        } else if (entry.type === "file" || entry.type === "symlink") {
          if (!name.toLowerCase().endsWith(".svg")) continue;
          let excluded = false;
          for (const pattern of patterns) {
            if (await pattern.find(name, budget)) {
              excluded = true;
              break;
            }
          }
          if (!excluded) jobs.push(next);
        }
      }
    }
    if (jobs.length === before)
      throw new UsageError(`No SVG files have been found in '${root.input}' directory.`);
  }
  return jobs;
}

// One bounded buffer avoids retaining a separate allocation for every stdin chunk.
export function inputReader(context: CommandContext, limits: SvgoLimits, reserve: (bytes: number) => void) {
  let total = 0;
  return async (name: string | undefined, literal?: string): Promise<string> => {
    context.signal.throwIfAborted();
    context.checkBudget?.();
    const remaining = limits.maxInputBytes - total;
    // Input buffer, decoded UTF-16 string, and one filesystem read chunk overlap.
    reserve(remaining * 3 + 65536);
    const buffer = new Uint8Array(remaining);
    let size = 0;
    if (literal !== undefined) {
      const encoded = new TextEncoder().encodeInto(literal, buffer);
      if (encoded.read !== literal.length) throw new UsageError("input byte limit exceeded");
      size = encoded.written;
      total += size;
      context.inputBudget?.check(total);
    } else {
      const source = name === undefined ? readBytes(context.stdin, context.signal)
        : readFuseFileStream(context.fs, pathOf(context, name), { signal: context.signal, maxBytes: remaining, chunkSize: 65536 });
      for await (const bytes of source) {
        context.signal.throwIfAborted();
        context.checkBudget?.();
        total += bytes.length;
        context.inputBudget?.check(total);
        if (total > limits.maxInputBytes) throw new UsageError("input byte limit exceeded");
        for (let offset = 0; offset < bytes.length; offset += 65536) {
          context.checkBudget?.();
          buffer.set(bytes.subarray(offset, offset + 65536), size + offset);
        }
        size += bytes.length;
      }
    }
    context.checkBudget?.();
    try { return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size)); }
    catch (error) {
      if (error instanceof TypeError) throw new UsageError("input is not valid UTF-8");
      throw error;
    }
  };
}
