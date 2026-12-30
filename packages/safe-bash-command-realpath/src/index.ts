import { resolveFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { BytePath } from "@poe-code/safe-fs/contracts";
import type { CommandDefinition } from "safe-bash-contracts";
import { FsError, type CommandContext, type FuseStat } from "safe-bash-contracts";
import { codeOf, define, diagnostic, options, output, pathOf, requireOperands } from "safe-bash-io-engine/internal";
import { admitFilesystemModes } from "safe-bash-io-engine/commands/filesystem-requirements";
import { yieldTurn } from "safe-bash-contracts/yield";
import { canonicalizePath } from "safe-bash-io-engine/commands/canonicalize-existing-parent";
async function maybeStat(context: CommandContext, path: BytePath): Promise<FuseStat | undefined> {
  try { return await statFusePath(context.fs, path, { signal: context.signal }); }
  catch (error) {
    context.signal.throwIfAborted();
    const code = codeOf(error);
    if (
      code === "ENOENT"
      || ((code === "ENOTDIR" || code === "ELOOP") && await statFusePath(context.fs, path, { signal: context.signal, followFinal: false }).then(stat => stat.type === "symlink", () => false))
    ) {
      return undefined;
    }
    throw error;
  }
}
function splitPath(path: Uint8Array): Uint8Array[] {
  const parts: Uint8Array[] = [];
  let start = 0;
  for (let end = 0; end <= path.length; end++) {
    if (end !== path.length && path[end] !== 47) continue;
    parts.push(path.subarray(start, end));
    start = end + 1;
  }
  return parts;
}
function absolutePath(parts: readonly Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(parts.reduce((size, part) => size + part.length + 1, 0) || 1);
  bytes[0] = 47;
  let offset = 0;
  for (const part of parts) { bytes[offset++] = 47; bytes.set(part, offset); offset += part.length; }
  return bytes;
}
function isPathWithin(base: Uint8Array, path: Uint8Array): boolean {
  return base.every((byte, index) => byte === path[index])
    && (base.length === 1 || base.length === path.length || path[base.length] === 47);
}
function relativePath(from: Uint8Array, to: Uint8Array): Uint8Array {
  const left = splitPath(from).filter(part => part.length);
  const right = splitPath(to).filter(part => part.length);
  let common = 0;
  while (common < left.length && common < right.length && left[common]!.length === right[common]!.length
    && left[common]!.every((byte, index) => byte === right[common]![index])) common++;
  const parts = [...left.slice(common).map(() => Uint8Array.of(46, 46)), ...right.slice(common)];
  return parts.length ? absolutePath(parts).subarray(1) : Uint8Array.of(46);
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
      const arguments_ = getCommandArguments(context);
      const operands: Uint8Array[] = [];
      const relative = new Map<string, Uint8Array>();
      const parsed = options(context.args, "EemszLPq", {
        canonicalize: "E", "canonicalize-existing": "e", "canonicalize-missing": "m",
        "relative-to": "relative-to:", "relative-base": "relative-base:",
        logical: "L", physical: "P", quiet: "q", strip: "s", "no-symlinks": "s", zero: "z",
      }, context.env.POSIXLY_CORRECT !== undefined, index => operands.push(arguments_.bytes(index)!), (key, index, offset) => {
        relative.set(key, arguments_.bytes(index)!.subarray(offset));
      }, key => {
        if (key === "E" || key === "e" || key === "m") mode = key;
        if (key === "L" || key === "P") { traversal = key; strip = false; }
        if (key === "s") strip = true;
      });
      requireOperands(parsed.operands);
      let cwd: Uint8Array | undefined;
      const canonical = async (operand: Uint8Array): Promise<Uint8Array> => {
        if (!operand.length) throw new FsError("ENOENT");
        const cwdPath = pathOf(context, ".");
        let path = operand;
        if (operand[0] !== 47) {
          // Traversal flags apply to the operand, after resolving the physical cwd.
          cwd ??= await canonicalizePath(context, new BytePath(new TextEncoder().encode(cwdPath)), "e");
          const prefixLength = cwd.length === 1 ? 1 : cwd.length + 1;
          path = new Uint8Array(prefixLength + operand.length);
          path.set(cwd);
          path[prefixLength - 1] = 47;
          path.set(operand, prefixLength);
        }
        let fusePath = new BytePath(path);
        if (strip || traversal === "L") {
          const prefix: Uint8Array[] = [];
          const components = splitPath(path);
          for (let index = 1; index < components.length; index++) {
            context.signal.throwIfAborted();
            if (index % 32 === 0) await yieldTurn(context.signal);
            const component = components[index]!;
            if (!component.length && index < components.length - 1) continue;
            const dot = component.length === 1 && component[0] === 46;
            const dotdot = component.length === 2 && component[0] === 46 && component[1] === 46;
            if (!component.length || dot || dotdot) {
              if (mode !== "m") {
                const parentPath = new BytePath(absolutePath(prefix));
                const parent = !component.length && mode !== "e"
                  ? await maybeStat(context, parentPath)
                  : await statFusePath(context.fs, parentPath, { signal: context.signal });
                if (parent !== undefined && parent.type !== "directory") throw new FsError("ENOTDIR");
              }
              if (!component.length || dot) continue;
              prefix.pop();
            } else prefix.push(component);
            if (mode !== "m" && (mode === "e" || index < components.length - 1)) {
              const prefixPath = new BytePath(absolutePath(prefix));
              const stat = mode === "e" ? await statFusePath(context.fs, prefixPath, { signal: context.signal }) : await maybeStat(context, prefixPath);
              if (index < components.length - 1 && stat !== undefined && stat.type !== "directory") throw new FsError("ENOTDIR");
            }
          }
          path = absolutePath(prefix);
          fusePath = new BytePath(path);
          if (mode === "e") await statFusePath(context.fs, fusePath, { signal: context.signal });
          if (strip) {
            if (mode === "E") {
              admitFilesystemModes(context, "realpath", ["canonical"]);
              try { await canonicalizePath(context, fusePath, "e"); }
              catch (error) {
                context.signal.throwIfAborted();
                if (codeOf(error) !== "ENOENT" && codeOf(error) !== "ENOTDIR") throw error;
              }
            }
            return path;
          }
        }
        admitFilesystemModes(context, "realpath", ["canonical"]);
        if (mode === "m") {
          try {
            const entry = await resolveFusePath(context.fs, fusePath, { signal: context.signal });
            try { return entry.canonicalPath.bytes(); }
            finally { await entry.forget(); }
          } catch (error) {
            context.signal.throwIfAborted();
            if (!["ENOENT", "ENOTDIR", "ELOOP"].some(code => code === codeOf(error))) throw error;
          }
        }
        return canonicalizePath(context, fusePath, mode === "e" ? "e" : mode === "m" ? "m" : "f");
      };
      const baseOperand = relative.get("relative-base");
      const toOperand = relative.get("relative-to") ?? baseOperand;
      let base: Uint8Array | undefined;
      let to: Uint8Array | undefined;
      for (const operand of new Set([toOperand, baseOperand])) {
        if (operand === undefined) continue;
        try {
          const resolved = await canonical(operand);
          if (mode === "e" && (await statFusePath(context.fs, new BytePath(resolved), { signal: context.signal })).type !== "directory") {
            throw new FsError("ENOTDIR");
          }
          if (operand === toOperand) to = resolved;
          if (operand === baseOperand) base = resolved;
        } catch (error) {
          context.signal.throwIfAborted();
          await diagnostic(context, error, new TextDecoder("utf-8", { ignoreBOM: true }).decode(operand));
          return { exitCode: 1 };
        }
      }
      let exitCode = 0;
      for (const operand of operands) {
        context.signal.throwIfAborted();
        let resolved: Uint8Array;
        try { resolved = await canonical(operand); }
        catch (error) {
          context.signal.throwIfAborted();
          if (!parsed.flags.has("q")) await diagnostic(context, error, new TextDecoder("utf-8", { ignoreBOM: true }).decode(operand));
          exitCode = 1;
          continue;
        }
        const display = to !== undefined && (base === undefined || isPathWithin(base, to) && isPathWithin(base, resolved))
          ? relativePath(to, resolved) : resolved;
        const terminated = new Uint8Array(display.length + 1);
        terminated.set(display);
        terminated[display.length] = parsed.flags.has("z") ? 0 : 10;
        await output(context, terminated);
      }
      return { exitCode };
    }, 1, 1);
 return definition;
}
export function createRealpathCommands(options: RealpathCommandsOptions = {}): readonly CommandDefinition[] { return [createRealpathCommand(options)]; }
export function realpathCommands(options: RealpathCommandsOptions = {}): VirtualShellPlugin { const commands = createRealpathCommands(options); return { name: "realpath-commands", setup(host) { if (!options.replace) for (const command of commands) if (host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`); for (const command of commands) host.commands.register(command, {replace: options.replace ?? false}); } }; }

import { getCommandArguments } from "safe-bash-contracts";
import { shellValueByteLength } from "safe-bash-contracts/value";
