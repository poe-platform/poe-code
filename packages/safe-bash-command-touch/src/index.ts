import type { CommandDefinition } from "safe-bash-contracts";
import { resolveFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { preflightOperands, maybeStat } from "safe-bash-io-engine/commands/filesystem-operands";
import { FsError } from "safe-bash-contracts";
import { define, eachOperand, options, pathOf, requireOperands, UsageError, value } from "safe-bash-io-engine/internal";
import { admitFilesystemModes } from "safe-bash-io-engine/commands/filesystem-requirements";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { touchTimes } from "safe-bash-io-engine/commands/touch-times";
import { touchTarget } from "safe-bash-io-engine/commands/touch-target";
const TOUCH_LONG_OPTIONS = Object.freeze({ "no-create": "c", "no-dereference": "h", reference: "r", date: "d", time: "time:" } as const);
import type { VirtualShellPlugin } from "safe-bash-contracts";
export interface TouchLimits { readonly maxArgumentBytes: number; }
export interface TouchCommandsOptions { readonly replace?: boolean; readonly limits?: Partial<TouchLimits>; }
export function createTouchCommand(configuration: TouchCommandsOptions = {}): CommandDefinition {
 const max = configuration.limits?.maxArgumentBytes ?? Infinity; if (max !== Infinity && (!Number.isSafeInteger(max) || max < 1)) throw new RangeError("maxArgumentBytes must be positive");
 const definition = define("touch", async context => {
  if (max !== Infinity) { let bytes = 0; for (const value of getCommandArguments(context).values) { bytes += shellValueByteLength(value); if (bytes > max) throw new FsError("EFBIG", { message: "argument byte limit exceeded" }); } }
      const parsed = options(context.args, "cafhmr:d:t:", TOUCH_LONG_OPTIONS);
      const selection = value(parsed, "time");
      if (selection !== undefined) {
        if (["atime", "access", "use"].includes(selection)) parsed.flags.add("a");
        else if (["mtime", "modify"].includes(selection)) parsed.flags.add("m");
        else throw new UsageError(`invalid argument '${selection}' for '--time'`);
      }
      requireOperands(parsed.operands);
      const follow = !parsed.flags.has("h");
      const reference = value(parsed, "r");
      const date = value(parsed, "d"), timestamp = value(parsed, "t");
      if (timestamp !== undefined && (date !== undefined || reference !== undefined)) {
        throw new PublicDiagnostic("cannot specify times from more than one source");
      }
      const now = BigInt(Date.now()) * 1000000n;
      const explicit = reference !== undefined || date !== undefined || timestamp !== undefined;
      const base = reference === undefined ? { atimeNs: now, mtimeNs: now }
        : await statFusePath(context.fs, pathOf(context, reference), { followFinal: follow, signal: context.signal });
      if (base.atimeNs === undefined || base.mtimeNs === undefined) throw new FsError("ENOTSUP", { syscall: "touch", message: "reference timestamps are unavailable" });
      const parsedTimes = date === undefined && timestamp === undefined ? undefined
        : touchTimes(date, timestamp, context.env.TZ ?? "UTC", { atimeMs: Number(base.atimeNs) / 1000000, mtimeMs: Number(base.mtimeNs) / 1000000 });
      const times = parsedTimes === undefined ? base : {
        atimeNs: BigInt(Math.trunc(parsedTimes.atimeMs)) * 1000000n + BigInt(Math.round((parsedTimes.atimeMs % 1) * 1000000)),
        mtimeNs: BigInt(Math.trunc(parsedTimes.mtimeMs)) * 1000000n + BigInt(Math.round((parsedTimes.mtimeMs % 1) * 1000000)),
      };
      const operandPath = (operand: string) => {
        if (operand !== "-") return pathOf(context, operand);
        if (!context.stdoutFile) throw new FsError("ENOTSUP", { syscall: "touch", message: "standard output has no filesystem target" });
        return context.stdoutFile.path;
      };
      await preflightOperands(context, parsed.operands, async operand => {
        const path = operandPath(operand);
        const existing = await maybeStat(context, path, follow);
        if (operand === "-" && !existing) throw new FsError("ENOENT", { syscall: "touch", path });
        const modes = existing ? ["existing"] : parsed.flags.has("c") ? ["no-create"]
          : explicit ? ["create", "existing"] : ["create"];
        if (!existing && follow && !parsed.flags.has("c")) await touchTarget(context, path);
        await admitFilesystemModes(context, "touch", modes);
      });
      return eachOperand(context, parsed.operands, async operand => {
        let path = operandPath(operand);
        let existing = await maybeStat(context, path, follow);
        if (operand === "-" && !existing) throw new FsError("ENOENT", { syscall: "touch", path });
        if (!existing) {
          if (parsed.flags.has("c")) return;
          if (follow) path = await touchTarget(context, path);
          await admitFilesystemModes(context, "touch", explicit ? ["create", "existing"] : ["create"]);
          if (explicit && !context.fs.setattr) throw new FsError("ENOTSUP", { syscall: "touch", path });
          await writeFuseFile(context.fs, path, new Uint8Array(), { flag: "wx", signal: context.signal });
          if (!explicit) return;
          existing = await statFusePath(context.fs, path, { signal: context.signal });
        }
        if (!context.fs.setattr) throw new FsError("ENOTSUP", { syscall: "touch", path });
        await admitFilesystemModes(context, "touch", ["existing"]);
        const accessOnly = parsed.flags.has("a") && !parsed.flags.has("m");
        const modifyOnly = parsed.flags.has("m") && !parsed.flags.has("a");
        const entry = await resolveFusePath(context.fs, path, { followFinal: follow, signal: context.signal });
        try {
          await context.fs.setattr(entry.ino, {
            ...modifyOnly ? {} : { atimeNs: times.atimeNs! },
            ...accessOnly ? {} : { mtimeNs: times.mtimeNs! },
          }, undefined, { signal: context.signal });
        } finally { await entry.forget(); }
      });
    });
 return definition;
}
export function createTouchCommands(options: TouchCommandsOptions = {}): readonly CommandDefinition[] { return [createTouchCommand(options)]; }
export function touchCommands(options: TouchCommandsOptions = {}): VirtualShellPlugin { const commands = createTouchCommands(options); return { name: "touch-commands", setup(host) { if (!options.replace) for (const command of commands) if (host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`); for (const command of commands) host.commands.register(command, {replace: options.replace ?? false}); } }; }

import { getCommandArguments } from "safe-bash-contracts";
import { shellValueByteLength } from "safe-bash-contracts/value";
