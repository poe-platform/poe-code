import { createPopplerCommand, type PopplerCommandsOptions } from "safe-bash-command-poppler-wasm";
import type { CommandDefinition, VirtualShellPlugin } from "../../contracts/index.js";
export type { PopplerCommandsOptions as PdfimagesCommandOptions, PopplerCommandsOptions as PdfimagesCommandsOptions, PopplerLimits as PdfimagesLimits } from "safe-bash-command-poppler-wasm";
export const createPdfimagesCommand = createPopplerCommand.bind(undefined, "pdfimages");
export function createPdfimagesCommands(options: PopplerCommandsOptions = {}): readonly CommandDefinition[] {
  return [createPdfimagesCommand(options)];
}
export function pdfimagesCommands(options: PopplerCommandsOptions = {}): VirtualShellPlugin {
  const commands = createPdfimagesCommands(options);
  return { name: "pdfimages", setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
export const pdfimagesPlugin = pdfimagesCommands;
