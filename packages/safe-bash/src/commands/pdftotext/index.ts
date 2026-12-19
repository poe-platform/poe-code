import { createPopplerCommand, type PopplerCommandsOptions } from "safe-bash-command-poppler-wasm";
import type { CommandDefinition, VirtualShellPlugin } from "../../contracts/index.js";
export type { PopplerCommandsOptions as PdftotextCommandOptions, PopplerCommandsOptions as PdftotextCommandsOptions, PopplerLimits as PdftotextLimits } from "safe-bash-command-poppler-wasm";
export const createPdftotextCommand = createPopplerCommand.bind(undefined, "pdftotext");
export const createPdftohtmlCommand = createPopplerCommand.bind(undefined, "pdftohtml");
export function createPdftotextCommands(options: PopplerCommandsOptions = {}): readonly CommandDefinition[] {
  return [createPdftotextCommand(options), createPdftohtmlCommand(options)];
}
export function pdftotextCommands(options: PopplerCommandsOptions = {}): VirtualShellPlugin {
  const commands = createPdftotextCommands(options);
  return { name: "pdftotext", setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
