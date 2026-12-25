import { createByteDirectoryReader } from "safe-bash-io-engine/commands/directory-admission";
import { latin1Text } from "safe-bash-io-engine/byte-encoding";
import { BytePath } from "@poe-code/safe-fs/core";
import { resolveFusePath, statFusePath, isFsError, type FuseFileSystem, type FusePath } from "@poe-code/safe-fs/runtime-core";
import { assertCommandRequirements, type CommandContext } from "safe-bash-contracts";
import { concatShellValues, shellValueBytes, shellValueFromBytes, shellValueText, type ShellValue } from "safe-bash-contracts/value";
import { diagnostic, lines, pathOf, UsageError, type ParsedOptions } from "safe-bash-io-engine/internal";
import { matchesPattern } from "safe-bash-io-engine/shell/pattern";
import { grepRequirements, requiredFileInput } from "safe-bash-io-engine/commands/search/requirements";

const bufferLimit = Infinity;

export interface GrepFile { name: ShellValue; nested: boolean; size?: bigint }

export function grepPath(context: CommandContext, name: ShellValue): FusePath {
  const path = pathOf(context, shellValueText(name));
  if (typeof name === "string") return path;
  const bytes = shellValueBytes(name);
  return new BytePath(bytes[0] === 47 ? bytes : shellValueBytes(concatShellValues([context.cwd, "/", name])));
}

export async function indexedGrepFiles(context: CommandContext, directory: ShellValue, text: string, caseSensitive: boolean): Promise<{ targets: GrepFile[]; complete: boolean }> {
  const fs: FuseFileSystem = context.fs;
  if (!fs.searchCandidates) throw new UsageError("--indexed is not supported by this filesystem");
  assertCommandRequirements(context, grepRequirements, ["metadata"]);
  const root = await resolveFusePath(fs, grepPath(context, directory), { signal: context.signal, maxSymlinks: 0 });
  try {
    if (root.attr.type !== "directory") throw new UsageError("--indexed requires one directory");
    const result = await fs.searchCandidates(root.ino, { text, caseSensitive, limit: 100 }, { signal: context.signal });
    if (!result || typeof result.complete !== "boolean" || !Array.isArray(result.paths) || result.paths.length > 100) throw new UsageError("invalid indexed candidate response");
    const names = new Set<string>();
    const targets: GrepFile[] = [];
    for (const bytes of result.paths) {
      if (!(bytes instanceof Uint8Array)) throw new UsageError("invalid indexed candidate path");
      // Indexed candidates require UTF-8 names.
      const name = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      if (name.includes("\0") || name.split("/").some(part => !part || part === "." || part === "..") || names.has(name)) throw new UsageError("invalid indexed candidate path");
      names.add(name);
    }
    let complete = result.complete;
    const base = shellValueBytes(directory);
    let end = base.length;
    while (end > 0 && base[end - 1] === 47) end--;
    for (const name of names) {
      const label = concatShellValues([shellValueFromBytes(base.subarray(0, end)), "/", name]);
      try {
        const entry = await resolveFusePath(fs, name, { root: root.ino, signal: context.signal, maxSymlinks: 0 });
        try {
          if (entry.attr.type !== "file") throw new UsageError("indexed candidate is not a regular file");
          targets.push({ name: label, nested: true, size: entry.attr.size });
        } finally { await entry.forget(); }
      } catch (error) {
        context.signal.throwIfAborted();
        if (!isFsError(error, "ENOENT")) throw error;
        complete = false;
        await diagnostic(context, error, shellValueText(label));
      }
    }
    return { targets, complete };
  } finally { await root.forget(); }
}

function trimTrailingSlashes(name: string): string {
  let end = name.length;
  while (end > 1 && name[end - 1] === "/") end--;
  return name.slice(0, end);
}

export async function* grepFiles(context: CommandContext, parsed: Omit<ParsedOptions, "operands"> & { readonly operands: readonly ShellValue[] }, filters: readonly { key: string; pattern: string }[], report: () => void | Promise<void>, directoriesOverride?: string): AsyncGenerator<GrepFile> {
  const directories = directoriesOverride ?? parsed.values.get("d")?.at(-1) ?? (parsed.flags.has("r") || parsed.flags.has("R") ? "recurse" : "read");
  const devices = parsed.values.get("D")?.at(-1) ?? "read";
  if (!["read", "skip", "recurse"].includes(directories)) throw new UsageError(`invalid argument '${directories}' for 'directories'`);
  if (!["read", "skip"].includes(devices)) throw new UsageError(`invalid argument '${devices}' for 'devices'`);
  const work = { signal: context.signal, remaining: Infinity, exhausted() { throw new UsageError("file filter work limit exceeded"); } };
  const rules: { pattern: string; include: boolean }[] = [];
  for (const { key, pattern } of filters) {
    if (key === "include" || key === "exclude") rules.push({ pattern, include: key === "include" });
    if (key === "exclude-from") {
      for await (const line of lines(requiredFileInput(context, grepRequirements, "pattern-file", pattern, bufferLimit))) rules.push({ pattern: new TextDecoder().decode(line.bytes), include: false });
    }
  }
  const excludedDirectories = (parsed.values.get("exclude-dir") ?? []).map(trimTrailingSlashes);
  const initialInclude = !rules[0]?.include;
  async function matchesFile(pattern: string, name: string, explicit: boolean): Promise<boolean> {
    // Command-line operands match suffixes at path boundaries; descendants match only basenames.
    let start = explicit ? 0 : name.lastIndexOf("/") + 1;
    do {
      if (await matchesPattern(pattern, name.slice(start), work)) return true;
      if (!explicit) break;
      start = name.indexOf("/", start) + 1;
    } while (start > 0);
    return false;
  }
  async function* visit(name: ShellValue, ancestors: Set<string>, depth: number, explicit: boolean): AsyncGenerator<GrepFile> {
    context.signal.throwIfAborted();
    const text = shellValueText(name);
    if (text === "-") { yield { name: "-", nested: false }; return; }
    try {
      let size: bigint | undefined;
      // Keep plain searches usable on read-only adapters without metadata.
      if (rules.length > 0 || directories !== "read" || parsed.flags.has("r") || parsed.flags.has("R") || devices === "skip" || parsed.flags.has("T") && (parsed.flags.has("n") || parsed.flags.has("b"))) {
        assertCommandRequirements(context, grepRequirements, ["metadata"]);
        const path = grepPath(context, name);
        const stat = await (explicit || parsed.flags.has("R") ? statFusePath(context.fs, path, { signal: context.signal }) : statFusePath(context.fs, path, { signal: context.signal, followFinal: false }));
        if (stat.type === "symlink" && !explicit && !parsed.flags.has("R")) return;
        if (stat.type === "directory") {
          if (directories === "skip") return;
          if (directories === "read") { yield { name, nested: depth > 0 }; return; }
          const directory = trimTrailingSlashes(text);
          for (const pattern of excludedDirectories) if (await matchesFile(pattern, directory, explicit)) return;
          assertCommandRequirements(context, grepRequirements, ["directory"]);
          const resolved = await resolveFusePath(context.fs, path, { signal: context.signal });
          let canonical: string;
          try { canonical = latin1Text(resolved.canonicalPath.bytes()); }
          finally { await resolved.forget(); }
          if (ancestors.has(canonical)) throw new UsageError(`${text}: recursive directory loop`);
          const next = new Set(ancestors).add(canonical);
          using entries = await createByteDirectoryReader()({
            fs: context.fs, signal: context.signal,
            ...(context.memoryBudget === undefined ? {} : { memoryBudget: context.memoryBudget }),
            ...(context.checkBudget === undefined ? {} : { checkBudget: () => context.checkBudget!() }),
          }, path, true);
          for (const entry of entries) {
            const child = depth === 0 && parsed.operands.length === 0
              ? shellValueFromBytes(entry.name)
              : concatShellValues([name, text.endsWith("/") ? "" : "/", shellValueFromBytes(entry.name)]);
            yield* visit(child, next, depth + 1, false);
          }
          return;
        }
        if (stat.type !== "file" && devices === "skip") return;
        if (stat.type === "file") size = stat.size;
      }
      let included = initialInclude;
      for (const rule of rules) if (await matchesFile(rule.pattern, text, explicit)) included = rule.include;
      if (included) yield { name, nested: depth > 0, ...(size === undefined ? {} : { size }) };
    } catch (error) {
      context.signal.throwIfAborted();
      await report();
      if (!parsed.flags.has("s")) await diagnostic(context, error, text);
    }
  }
  const names = parsed.operands.length ? parsed.operands : [directories === "recurse" ? "." : "-"];
  for (const name of names) {
    if (name === "-") {
      context.signal.throwIfAborted();
      yield { name: "-", nested: false };
      continue;
    }
    yield* visit(name, new Set(), 0, true);
  }
}
