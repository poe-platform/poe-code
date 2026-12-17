import type { VirtualShellPlugin } from "safe-bash-contracts";
import { createStatCommand, type StatCommandsOptions } from "./command.js";
export * from "./command.js";
export type { MetadataLimits as StatLimits } from "safe-bash-metadata-engine";
export function createStatCommands(options: StatCommandsOptions = {}) { return [createStatCommand(options)]; }
export function statCommands(options: StatCommandsOptions = {}): VirtualShellPlugin {
  const commands = createStatCommands(options);
  return { name: "stat-commands", setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
