import { createSoxiCommand, type SoxCommandsOptions } from "safe-bash-command-sox-wasm";
import type { CommandDefinition, VirtualShellPlugin } from "../../contracts/index.js";
export { createSoxiCommand } from "safe-bash-command-sox-wasm";
export type { SoxCommandsOptions as SoxiCommandsOptions, SoxLimits as SoxiLimits } from "safe-bash-command-sox-wasm";
export function createSoxiCommands(options: SoxCommandsOptions = {}): readonly CommandDefinition[] {
  return [createSoxiCommand(options)];
}
export function soxiCommands(options: SoxCommandsOptions = {}): VirtualShellPlugin {
  const commands = createSoxiCommands(options);
  return { name: "soxi-commands", setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
