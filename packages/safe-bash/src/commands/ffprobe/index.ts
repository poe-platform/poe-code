import { createFfprobeCommand, type FfmpegCommandsOptions } from "safe-bash-command-ffmpeg-wasm";
import type { CommandDefinition, VirtualShellPlugin } from "../../contracts/index.js";
export { createFfprobeCommand } from "safe-bash-command-ffmpeg-wasm";
export type { FfmpegCommandsOptions as FfprobeCommandsOptions, FfmpegLimits as FfprobeLimits } from "safe-bash-command-ffmpeg-wasm";
export function createFfprobeCommands(options: FfmpegCommandsOptions = {}): readonly CommandDefinition[] {
  return [createFfprobeCommand(options)];
}
export function ffprobeCommands(options: FfmpegCommandsOptions = {}): VirtualShellPlugin {
  const commands = createFfprobeCommands(options);
  return { name: "ffprobe-commands", setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
