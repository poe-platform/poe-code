import { Shell, CommandRegistry, createMemoryFuseFileSystem } from "@poe-platform/safe-bash";
import { createFfmpegCommand, createFfprobeCommand, createFfmpegCommands, ffmpegCommands, type FfmpegCommandsOptions, type FfmpegLimits } from "@poe-platform/safe-bash/commands/ffmpeg";

const limits: Partial<FfmpegLimits> = { memoryBytes: 512 * 1024 * 1024 };
const options: FfmpegCommandsOptions = { limits };
const pair = createFfmpegCommands(options);
const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry([createFfmpegCommand(options), createFfprobeCommand(options)]) });
shell.use(ffmpegCommands({ ...options, replace: true }));
void pair.ffmpeg;
void pair.ffprobe;
