import { createPopplerCommand, type PopplerCommandsOptions } from "safe-bash-command-poppler-wasm";
import type { CommandDefinition, VirtualShellPlugin } from "../../contracts/index.js";
export type { PopplerCommandsOptions as PdfseparateCommandOptions, PopplerCommandsOptions as PdfseparateCommandsOptions, PopplerLimits as PdfseparateLimits } from "safe-bash-command-poppler-wasm";
export const createPdfseparateCommand = createPopplerCommand.bind(undefined, "pdfseparate");
export function createPdfseparateCommands(options: PopplerCommandsOptions = {}): readonly CommandDefinition[] {
  return [createPdfseparateCommand(options)];
}
export function pdfseparateCommands(options: PopplerCommandsOptions = {}): VirtualShellPlugin {
  const commands = createPdfseparateCommands(options);
  return { name: "pdfseparate", setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
