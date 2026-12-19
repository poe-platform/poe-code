import { createPopplerCommand, type PopplerCommandsOptions } from "safe-bash-command-poppler-wasm";
import type { CommandDefinition, VirtualShellPlugin } from "../../contracts/index.js";
export type { PopplerCommandsOptions as PdfuniteCommandOptions, PopplerCommandsOptions as PdfuniteCommandsOptions, PopplerLimits as PdfuniteLimits } from "safe-bash-command-poppler-wasm";
export const createPdfuniteCommand = createPopplerCommand.bind(undefined, "pdfunite");
export function createPdfuniteCommands(options: PopplerCommandsOptions = {}): readonly CommandDefinition[] {
  return [createPdfuniteCommand(options)];
}
export function pdfuniteCommands(options: PopplerCommandsOptions = {}): VirtualShellPlugin {
  const commands = createPdfuniteCommands(options);
  return { name: "pdfunite", setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
