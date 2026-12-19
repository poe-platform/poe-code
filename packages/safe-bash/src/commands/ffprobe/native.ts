import { createFfprobeCommand, type FfmpegCommandsOptions } from "safe-bash-command-ffmpeg-wasm";
import { lazyCommandPlugin } from "../../plugins/lazy-command.js";
import type { CommandDefinition } from "../../contracts/index.js";

export { createFfprobeCommand } from "safe-bash-command-ffmpeg-wasm";
export type { FfmpegCommandsOptions as FfprobeCommandsOptions, FfmpegLimits as FfprobeLimits } from "safe-bash-command-ffmpeg-wasm";

export function createFfprobeCommands(options: FfmpegCommandsOptions = {}): readonly CommandDefinition[] {
  return [createFfprobeCommand(options)];
}
export function ffprobeCommands(options: FfmpegCommandsOptions = {}) {
  return lazyCommandPlugin("ffprobe-commands", createFfprobeCommands(options), options.replace ?? false);
}
