import { Shell, CommandRegistry, createMemoryFuseFileSystem } from "@poe-platform/safe-bash";
import { createFfmpegCommand, createFfprobeCommand, createFfmpegCommands, ffmpegCommands, cloudflareWorkerLimits, type FfmpegCommandsOptions, type FfmpegLimits, type MediaAstPlugin } from "@poe-platform/safe-bash/commands/ffmpeg";

const limits: FfmpegLimits = cloudflareWorkerLimits();
const options: FfmpegCommandsOptions = { limits, features: { videoTranscode: true } };
const asts: readonly MediaAstPlugin[] | undefined = options.asts;
const pair = createFfmpegCommands(options);
const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry([createFfmpegCommand(options), createFfprobeCommand(options)]) });
shell.use(ffmpegCommands({ ...options, replace: true }));
void pair.ffmpeg;
void pair.ffprobe;
void asts;
