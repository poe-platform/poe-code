import { createPopplerCommand, type PopplerCommandsOptions } from "safe-bash-command-poppler-wasm";
import type { CommandDefinition, VirtualShellPlugin } from "../../contracts/index.js";
export type { PopplerCommandsOptions as PdfinfoCommandOptions, PopplerCommandsOptions as PdfinfoCommandsOptions, PopplerLimits as PdfinfoLimits } from "safe-bash-command-poppler-wasm";
export const createPdfinfoCommand = createPopplerCommand.bind(undefined, "pdfinfo");
export const createPdfuniteCommand = createPopplerCommand.bind(undefined, "pdfunite");
export const createPdfseparateCommand = createPopplerCommand.bind(undefined, "pdfseparate");
export const createPdffontsCommand = createPopplerCommand.bind(undefined, "pdffonts");
export const createPdfdetachCommand = createPopplerCommand.bind(undefined, "pdfdetach");
export function createPdfinfoCommands(options: PopplerCommandsOptions = {}): readonly CommandDefinition[] {
  return [createPdfinfoCommand(options), createPdfuniteCommand(options), createPdfseparateCommand(options), createPdffontsCommand(options), createPdfdetachCommand(options)];
}
export function pdfinfoCommands(options: PopplerCommandsOptions = {}): VirtualShellPlugin {
  const commands = createPdfinfoCommands(options);
  return { name: "pdfinfo", setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
export { createPdfuniteCommands, pdfuniteCommands } from "../pdfunite/index.js";
export { createPdfseparateCommands, pdfseparateCommands } from "../pdfseparate/index.js";
export { createPdftocairoCommand } from "../pdftoppm/index.js";
