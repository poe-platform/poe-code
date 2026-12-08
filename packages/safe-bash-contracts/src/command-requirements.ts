import type { CommandContext, CommandDefinition } from "./command.js";
import type { FuseFileSystem } from "./filesystem.js";
import { FsError } from "./errors.js";

export type FuseOperation = {
  [K in keyof FuseFileSystem]-?: NonNullable<FuseFileSystem[K]> extends (...args: never[]) => unknown ? K : never;
}[keyof FuseFileSystem];

export interface CommandFileSystemRequirement {
  readonly id: string;
  readonly description: string;
  readonly operations: readonly FuseOperation[];
  readonly anyOf?: readonly (readonly FuseOperation[])[];
  readonly mutates?: boolean;
}

export interface CommandModeSupport extends CommandFileSystemRequirement {
  readonly status: "supported" | "unsupported" | "unknown";
  readonly missing: readonly FuseOperation[];
  readonly unknown: readonly FuseOperation[];
}

export interface CommandSupport {
  readonly status: "supported" | "partial" | "unsupported";
  readonly declared: boolean;
  readonly modes: readonly CommandModeSupport[];
}

function evaluateMode(requirement: CommandFileSystemRequirement, fs: FuseFileSystem): CommandModeSupport {
  const missing = requirement.operations.filter(name => typeof fs[name] !== "function");
  // Method presence cannot promise support or permission for a particular inode,
  // mount, attribute or open handle. The actual operation decides that.
  const unknown = requirement.operations.filter(name => typeof fs[name] === "function");
  const alternatives = requirement.anyOf;
  if (alternatives?.length) {
    const possible = alternatives.filter(group => group.every(name => typeof fs[name] === "function"));
    if (possible.length) unknown.push(...possible.flat());
    else missing.push(...alternatives.flatMap(group => group.filter(name => typeof fs[name] !== "function")));
  }
  return {
    ...requirement,
    status: missing.length ? "unsupported" : unknown.length ? "unknown" : "supported",
    missing: [...new Set(missing)], unknown: [...new Set(unknown)],
  };
}

export function evaluateCommandSupport(
  command: Pick<CommandDefinition, "filesystemRequirements"> | CommandDefinition,
  fs: FuseFileSystem,
): CommandSupport {
  const modes = (command.filesystemRequirements ?? []).map(requirement => evaluateMode(requirement, fs));
  return {
    declared: command.filesystemRequirements !== undefined,
    status: command.filesystemRequirements !== undefined && modes.every(mode => mode.status === "supported") ? "supported"
      : modes.length && modes.every(mode => mode.status === "unsupported") ? "unsupported" : "partial",
    modes,
  };
}

export function assertCommandRequirements(
  context: Pick<CommandContext, "fs" | "command" | "signal">,
  requirements: readonly CommandFileSystemRequirement[],
  selected: readonly string[],
): void {
  context.signal.throwIfAborted();
  for (const id of selected) {
    const requirement = requirements.find(candidate => candidate.id === id);
    if (!requirement) throw new TypeError(`Unknown filesystem requirement mode: ${id}`);
    const support = evaluateMode(requirement, context.fs);
    if (support.status === "unsupported") throw new FsError("ENOTSUP", {
      syscall: context.command,
      message: `${requirement.description} requires unavailable filesystem operations: ${support.missing.join(", ")}`,
    });
  }
}
