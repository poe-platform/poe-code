import { loadMediaAssets, readMediaBytes, readCompressedMediaBytes, commandRuntimeIdentity, mediaWasmLimits, runMediaWasm, type MediaWasmLimits, type MediaWasmRuntime, type MediaWasmByteLoader } from 'safe-bash-media-wasm';
import type { CommandDefinition, VirtualShellPlugin } from 'safe-bash-contracts';
import { writeBytes } from 'safe-bash-contracts/io';
import { softwareVulkanArgs } from './software-vulkan.js';
import { restoreWasm } from './wasm-patch.js';

export type FfmpegLimits = MediaWasmLimits;
export interface FfmpegCommandsOptions {
  readonly limits?: Partial<FfmpegLimits>;
  readonly replace?: boolean;
}
let runtimes: Promise<readonly [MediaWasmRuntime, MediaWasmRuntime]> | undefined;

/** Load trusted runtime assets before a host seals filesystem access. */
export function preloadFfmpegWasm(directory = new URL('./runtime/', import.meta.url), readWasm?: MediaWasmByteLoader): Promise<readonly [MediaWasmRuntime, MediaWasmRuntime]> {
  if (runtimes) return runtimes;
  const read = readWasm ?? readMediaBytes;
  const base = readCompressedMediaBytes(new URL('ffmpeg.wasm.br', directory), read);
  const probe = Promise.all([base, Promise.resolve().then(() => read(new URL('ffprobe.wasm.patch.gz', directory)))])
    .then(([bytes, patch]) => restoreWasm(bytes, patch));
  return runtimes = Promise.all(['ffmpeg', 'ffprobe'].map(async (name, index) =>
    Object.assign(await loadMediaAssets(directory, name, () => index ? probe : base), { threaded: true })
  )) as Promise<[MediaWasmRuntime, MediaWasmRuntime]>;
}

export function createFfmpegCommand(options: FfmpegCommandsOptions = {}): CommandDefinition {
  const limits = mediaWasmLimits({ memoryBytes: 512 * 1024 * 1024, ...options.limits });
  return { name: 'ffmpeg', runtimeIdentity: commandRuntimeIdentity, description: 'Process media with upstream FFmpeg WebAssembly',
    async execute(context) {
      context.signal.throwIfAborted();
      const [runtime] = await preloadFfmpegWasm();
      const software = softwareVulkanArgs(context.args);
      const result = await runMediaWasm({ ...context, env: { ...context.env, FONTCONFIG_FILE: context.env.FONTCONFIG_FILE ?? '/.media-runtime/fonts.conf' } }, runtime, limits, software.args);
      if (result.exitCode === 0 && software.warning) await writeBytes(context.stderr, new TextEncoder().encode(software.warning), context.signal);
      // FFmpeg returns negative errno: Emscripten and Linux use different numbers.
      switch (result.exitCode) {
        case 228: return { ...result, exitCode: 234 }; // EINVAL: 28 → 22.
        case 204: return { ...result, exitCode: 218 }; // ENOSYS: 52 → 38.
        default: return result;
      }
    } };
}

export function createFfprobeCommand(options: FfmpegCommandsOptions = {}): CommandDefinition {
  const limits = mediaWasmLimits(options.limits);
  return { name: 'ffprobe', runtimeIdentity: commandRuntimeIdentity, description: 'Inspect media with upstream FFprobe WebAssembly',
    async execute(context) {
      context.signal.throwIfAborted();
      const [, runtime] = await preloadFfmpegWasm();
      return runMediaWasm(context, runtime, limits, ['-v', 'error', ...context.args]);
    } };
}

export type FfmpegCommandPair = readonly [CommandDefinition, CommandDefinition] & {
  readonly ffmpeg: CommandDefinition;
  readonly ffprobe: CommandDefinition;
};
export function createFfmpegCommands(options: FfmpegCommandsOptions = {}): FfmpegCommandPair {
  const ffmpeg = createFfmpegCommand(options), ffprobe = createFfprobeCommand(options);
  return Object.assign([ffmpeg, ffprobe] as const, { ffmpeg, ffprobe });
}
export function ffmpegCommands(options: FfmpegCommandsOptions = {}): VirtualShellPlugin {
  const commands = createFfmpegCommands(options);
  return { name: 'ffmpeg-commands', setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
