import { BytePath, type FusePath } from "@poe-code/safe-fs/contracts";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "safe-bash-contracts";
import { compile, matches, type Pattern } from "./pattern.js";
import { TreeLimitError, type WalkBudget } from "./io.js";

export interface IgnoreRule {
  readonly base: Uint8Array;
  readonly pattern: Pattern;
  readonly basename: boolean;
  readonly negate: boolean;
}

export interface InfoComment {
  readonly base: Uint8Array;
  readonly patterns: readonly Pattern[];
  readonly lines: readonly string[];
}

export async function readMetadata(path: FusePath, budget: WalkBudget): Promise<string | undefined> {
  budget.text(typeof path === "string" ? path : path.bytes());
  try {
    const maxBytes = budget.remainingMetadataBytes;
    const bytes = await budget.fs(() => readFuseFile(budget.context.fs, path, {
      signal: budget.context.signal, ...(Number.isFinite(maxBytes) ? { maxBytes } : {}),
    }));
    budget.metadataBytes(bytes.length);
    budget.step(bytes.length + 1);
    return new TextDecoder().decode(bytes);
  } catch (error) {
    budget.context.signal.throwIfAborted();
    if (error instanceof FsError && (error.code === "ENOENT" || error.code === "ENOTDIR")) return undefined;
    if (error instanceof FsError && error.code === "EFBIG") throw new TreeLimitError("metadata", budget.limits.maxMetadataBytes);
    throw error;
  }
}

function trimLine(line: string): string {
  if (line.endsWith("\r")) line = line.slice(0, -1);
  while (line.endsWith(" ") && !line.endsWith("\\ ")) line = line.slice(0, -1);
  return line;
}

export function ignoreRules(text: string, base: Uint8Array, budget: WalkBudget): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (let line of text.split("\n")) {
    line = trimLine(line);
    if (!line || line.startsWith("#")) continue;
    const negate = line.startsWith("!");
    if (negate) line = line.slice(1);
    if (!line) continue;
    const basename = !(line.endsWith("/") ? line.slice(0, -1) : line).includes("/");
    if (line.startsWith("/")) line = line.slice(1);
    rules.push({ base, pattern: compile(line, budget), basename, negate });
  }
  return rules;
}

export function ignored(rules: readonly IgnoreRule[], path: BytePath, name: Uint8Array, directory: boolean, budget: WalkBudget): boolean {
  let excluded = false;
  // tree's ignore files collect exclusions and exceptions separately: an
  // exception can retain a matching entry regardless of rule/file order.
  for (const rule of rules) {
    budget.step();
    const relative = path.bytes().subarray(rule.base.length + (rule.base.length === 1 && rule.base[0] === 47 ? 0 : 1));
    if (!matches(rule.pattern, rule.basename ? name : relative, budget, directory)) continue;
    if (rule.negate) return false;
    excluded = true;
  }
  return excluded;
}

export function infoComments(text: string, base: Uint8Array, budget: WalkBudget): InfoComment[] {
  const comments: InfoComment[] = [];
  let patterns: Pattern[] = [], lines: string[] = [];
  for (let line of text.split("\n")) {
    line = trimLine(line);
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("\t")) lines.push(line.slice(1));
    else {
      if (lines.length) {
        if (patterns.length) comments.push({ base, patterns, lines });
        patterns = []; lines = [];
      }
      patterns.push(compile(line.startsWith("/") ? line.slice(1) : line, budget));
    }
  }
  if (patterns.length && lines.length) comments.push({ base, patterns, lines });
  return comments;
}
