import { createFfprobeCommand, type FfprobeCommandsOptions } from "../ffprobe/index.js";
import { createSoxCommand, type SoxCommandsOptions } from "../sox/index.js";
import { createSoxiCommand } from "../soxi/index.js";
import { lazyCommandPlugin } from "../../plugins/lazy-command.js";
import type { CommandDefinition } from "../../contracts/index.js";

export * from "../ffprobe/index.js";
export { createSoxCommand, createSoxCommands, soxCommands, type SoxCommandsOptions, type SoxLimits } from "../sox/index.js";
export * from "../soxi/index.js";

export interface AudioCommandsOptions {
  readonly replace?: boolean;
  readonly ffprobe?: FfprobeCommandsOptions;
  readonly sox?: SoxCommandsOptions;
}
export function createAudioCommands(options: AudioCommandsOptions = {}): readonly CommandDefinition[] {
  return [createFfprobeCommand(options.ffprobe), createSoxCommand(options.sox), createSoxiCommand(options.sox)];
}
export function createAudioCommand(options: AudioCommandsOptions = {}, name: "ffprobe" | "sox" | "soxi" = "sox"): CommandDefinition {
  const command = createAudioCommands(options).find(command => command.name === name);
  if (!command) throw new TypeError(`Audio command not configured: ${name}`);
  return command;
}
export function audioCommands(options: AudioCommandsOptions = {}) {
  return lazyCommandPlugin("audio-commands", createAudioCommands(options), options.replace ?? false);
}
