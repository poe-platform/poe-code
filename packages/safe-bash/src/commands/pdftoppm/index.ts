import { createPopplerCommand, type PopplerCommandsOptions } from "safe-bash-command-poppler-wasm";
import type { CommandDefinition, VirtualShellPlugin } from "../../contracts/index.js";
export { preloadPopplerWasm } from "safe-bash-command-poppler-wasm";
export type { PopplerCommandsOptions as PdftoppmCommandOptions, PopplerCommandsOptions as PdftoppmCommandsOptions, PopplerLimits as PdftoppmLimits } from "safe-bash-command-poppler-wasm";
export const createPdftoppmCommand = createPopplerCommand.bind(undefined, "pdftoppm");
export const createPdftocairoCommand = createPopplerCommand.bind(undefined, "pdftocairo");
export function createPdftoppmCommands(options: PopplerCommandsOptions = {}): readonly CommandDefinition[] {
  return [createPdftoppmCommand(options), createPdftocairoCommand(options)];
}
export function pdftoppmCommands(options: PopplerCommandsOptions = {}): VirtualShellPlugin {
  const commands = createPdftoppmCommands(options);
  return { name: "pdftoppm", setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
export const pdftoppmPlugin = pdftoppmCommands;
