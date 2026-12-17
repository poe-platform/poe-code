import { realpathFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import type { CommandDefinition } from "safe-bash-contracts";
import { basename, dirname, FsError, isPathWithin, joinPath, normalizePath, relativePath, type CommandContext, type FuseStat } from "safe-bash-contracts";
import { codeOf, define, diagnostic, options, output, pathOf, requireOperands } from "safe-bash-io-engine/internal";
import { admitFilesystemModes } from "safe-bash-io-engine/commands/filesystem-requirements";
import { yieldTurn } from "safe-bash-contracts/yield";
import { canonicalizeReadlinkMissing } from "safe-bash-io-engine/commands/readlink-missing";
import { canonicalizeExistingParent } from "safe-bash-io-engine/commands/canonicalize-existing-parent";
async function maybeStat(context: CommandContext, path: string, follow = true, allowNonDirectory = false): Promise<FuseStat | undefined> {
  try { return await statFusePath(context.fs, path, { signal: context.signal, followFinal: follow }); }
  catch (error) {
    context.signal.throwIfAborted();
    const code = codeOf(error);
    if (
      code === "ENOENT"
      || (allowNonDirectory && code === "ENOTDIR")
      || (follow && (code === "ENOTDIR" || code === "ELOOP") && await statFusePath(context.fs, path, { signal: context.signal, followFinal: false }).then(stat => stat.type === "symlink", () => false))
    ) {
      return undefined;
    }
    throw error;
  }
}
async function canonicalMissing(
  context: CommandContext, path: string, mode: "copy" | "preflight" | "realpath" = "copy",
): Promise<string> {
  // Copy-target resolution folds missing suffixes lexically. Missing-mode
  // canonicalization must instead resume symlink traversal after each '..'.
  if (mode === "realpath" && (path.split("/").includes("..") || path !== "/" && path.endsWith("/"))) {
    return canonicalizeReadlinkMissing(context, path);
  }
  const originalPath = path;
  const suffix: string[] = [];
  let canonical: string;
  while (true) {
    if (mode === "realpath") {
      context.signal.throwIfAborted();
      if (suffix.length > 0 && suffix.length % 32 === 0) await yieldTurn(context.signal);
    }
    try { canonical = await realpathFusePath(context.fs, path, { signal: context.signal }); break; }
    catch (error) {
      context.signal.throwIfAborted();
      if (mode === "realpath" && codeOf(error) === "ELOOP") return canonicalizeReadlinkMissing(context, originalPath);
      if (codeOf(error) !== "ENOENT" && !(mode === "realpath" && codeOf(error) === "ENOTDIR") || path === "/") throw error;
      const link = await maybeStat(context, path, false, mode === "realpath");
      if (link?.type === "symlink") {
        if (mode === "realpath") return canonicalizeReadlinkMissing(context, originalPath);
        throw error;
      }
      suffix.push(basename(path));
      path = dirname(path);
    }
  }
  for (let index = suffix.length - 1; index >= 0; index--) {
    if (mode === "realpath") {
      context.signal.throwIfAborted();
      if ((suffix.length - index) % 32 === 0) await yieldTurn(context.signal);
    }
    canonical = joinPath(canonical, suffix[index]!);
  }
  return canonical;
}
import type { VirtualShellPlugin } from "safe-bash-contracts";
export interface RealpathLimits { readonly maxArgumentBytes: number; }
export interface RealpathCommandsOptions { readonly replace?: boolean; readonly limits?: Partial<RealpathLimits>; }
export function createRealpathCommand(configuration: RealpathCommandsOptions = {}): CommandDefinition {
 const max = configuration.limits?.maxArgumentBytes ?? Infinity; if (max !== Infinity && (!Number.isSafeInteger(max) || max < 1)) throw new RangeError("maxArgumentBytes must be positive");
 const definition = define("realpath", async context => {
  if (max !== Infinity) { let bytes = 0; for (const value of getCommandArguments(context).values) { bytes += shellValueByteLength(value); if (bytes > max) throw new FsError("EFBIG", { message: "argument byte limit exceeded" }); } }
      let mode = "E";
      let traversal = "P";
      let strip = false;
      const parsed = options(context.args, "EemszLPq", {
        canonicalize: "E", "canonicalize-existing": "e", "canonicalize-missing": "m",
        "relative-to": "relative-to:", "relative-base": "relative-base:",
        logical: "L", physical: "P", quiet: "q", strip: "s", "no-symlinks": "s", zero: "z",
      }, false, undefined, undefined, key => {
        if (key === "E" || key === "e" || key === "m") mode = key;
        if (key === "L" || key === "P") { traversal = key; strip = false; }
        if (key === "s") strip = true;
      });
      requireOperands(parsed.operands);
      const canonical = async (operand: string): Promise<string> => {
        let path = pathOf(context, operand);
        if (strip || traversal === "L") {
          context.signal.throwIfAborted();
          const lexical = normalizePath(path);
          if (mode !== "m") {
            let prefix = "/";
            const components = path.split("/");
            for (let index = 1; index < components.length; index++) {
              const component = components[index]!;
              if (!component && index < components.length - 1) continue;
              if (!component || component === ".." || component === ".") {
                const parent = !component && mode !== "e"
                  ? await maybeStat(context, prefix)
                  : await statFusePath(context.fs, prefix, { signal: context.signal });
                if (parent !== undefined && parent.type !== "directory") throw new FsError("ENOTDIR", { path: prefix });
                if (!component || component === ".") continue;
              }
              prefix = normalizePath(component, prefix);
              if (mode === "e" || index < components.length - 1) {
                const stat = mode === "e" ? await statFusePath(context.fs, prefix, { signal: context.signal }) : await maybeStat(context, prefix);
                if (index < components.length - 1 && stat !== undefined && stat.type !== "directory") throw new FsError("ENOTDIR", { path: prefix });
              }
            }
            if (mode === "e") await statFusePath(context.fs, lexical, { signal: context.signal });
          }
          if (strip) return lexical;
          path = lexical;
        }
        admitFilesystemModes(context, "realpath", ["canonical"]);
        if (mode === "m") {
          try { await maybeStat(context, path, false, true); }
          catch (error) {
            context.signal.throwIfAborted();
            if (codeOf(error) !== "ELOOP") throw error;
            return canonicalizeReadlinkMissing(context, path);
          }
        }
        return mode === "m" ? await canonicalMissing(context, path, "realpath")
          : await canonicalizeExistingParent(context, path, mode === "e");
      };
      const baseOperand = parsed.values.get("relative-base")?.at(-1);
      const toOperand = parsed.values.get("relative-to")?.at(-1) ?? baseOperand;
      let base: string | undefined;
      let to: string | undefined;
      for (const operand of new Set([toOperand, baseOperand])) {
        if (operand === undefined) continue;
        try {
          const resolved = await canonical(operand);
          if (mode === "e" && (await statFusePath(context.fs, resolved, { signal: context.signal })).type !== "directory") {
            throw new FsError("ENOTDIR", { path: resolved });
          }
          if (operand === toOperand) to = resolved;
          if (operand === baseOperand) base = resolved;
        } catch (error) {
          context.signal.throwIfAborted();
          await diagnostic(context, error, operand);
          return { exitCode: 1 };
        }
      }
      let exitCode = 0;
      for (const operand of parsed.operands) {
        context.signal.throwIfAborted();
        let resolved: string;
        try { resolved = await canonical(operand); }
        catch (error) {
          context.signal.throwIfAborted();
          if (!parsed.flags.has("q")) await diagnostic(context, error, operand);
          exitCode = 1;
          continue;
        }
        const display = to !== undefined && (base === undefined || isPathWithin(base, to) && isPathWithin(base, resolved))
          ? relativePath(to, resolved) || "." : resolved;
        await output(context, display + (parsed.flags.has("z") ? "\0" : "\n"));
      }
      return { exitCode };
    }, 1, 1);
 return definition;
}
export function createRealpathCommands(options: RealpathCommandsOptions = {}): readonly CommandDefinition[] { return [createRealpathCommand(options)]; }
export function realpathCommands(options: RealpathCommandsOptions = {}): VirtualShellPlugin { const commands = createRealpathCommands(options); return { name: "realpath-commands", setup(host) { if (!options.replace) for (const command of commands) if (host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`); for (const command of commands) host.commands.register(command, {replace: options.replace ?? false}); } }; }

import { getCommandArguments } from "safe-bash-contracts";
import { shellValueByteLength } from "safe-bash-contracts/value";
