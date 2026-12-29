import { runMagickFiles } from './script-files.js';
import { loadMediaAssets, readCompressedMediaBytes, commandRuntimeIdentity, mediaWasmLimits, runMediaWasm, type MediaWasmLimits, type MediaWasmRuntime, type MediaWasmByteLoader } from 'safe-bash-media-wasm';
import type { CommandDefinition, VirtualShellPlugin } from 'safe-bash-contracts';

export type ImagemagickLimits = MediaWasmLimits;
export interface ImageMagickCommandOptions {
  readonly limits?: Partial<ImagemagickLimits>;
  readonly replace?: boolean;
}
export type ImagemagickCommandsOptions = ImageMagickCommandOptions;
let runtime: Promise<MediaWasmRuntime> | undefined;

/** Load trusted runtime assets before a host seals filesystem access. */
export function preloadImageMagickWasm(directory = new URL('./runtime/', import.meta.url), readWasm?: MediaWasmByteLoader): Promise<MediaWasmRuntime> {
  return runtime ??= loadMediaAssets(directory, 'magick', (_url, signal) =>
    readCompressedMediaBytes(new URL('magick.wasm.br', directory), readWasm, signal)).then(assets => Object.assign(assets, { threaded: false }));
}

function command(name: string, options: ImageMagickCommandOptions): CommandDefinition {
  const limits = mediaWasmLimits(options.limits, 512 * 1024 * 1024);
  return { name, runtimeIdentity: commandRuntimeIdentity, description: `Run upstream ImageMagick ${name} in WebAssembly`,
    async execute(context) {
      context.signal.throwIfAborted();
      const engine = await preloadImageMagickWasm();
      // Subcommands retain their own comparison statuses and synchronization rules.
      const subcommand = name === 'magick' && ['compare', 'composite', 'identify', 'mogrify', 'montage'].includes(context.args[0] ?? '');
      const run = name === 'convert' || name === 'magick' && !subcommand ? runMagickFiles : runMediaWasm;
      return run({ ...context, command: name,
        env: { ...context.env, MAGICK_CONFIGURE_PATH: '/.media-runtime' } }, engine, limits);
    } };
}
export const createMagickCommand = (options: ImageMagickCommandOptions = {}): CommandDefinition => command('magick', options);
export const createImagemagickCommand = createMagickCommand;
export const createConvertCommand = (options: ImageMagickCommandOptions = {}): CommandDefinition => command('convert', options);
export const createIdentifyCommand = (options: ImageMagickCommandOptions = {}): CommandDefinition => command('identify', options);
export const createMogrifyCommand = (options: ImageMagickCommandOptions = {}): CommandDefinition => command('mogrify', options);
export const createMontageCommand = (options: ImageMagickCommandOptions = {}): CommandDefinition => command('montage', options);
export const createCompositeCommand = (options: ImageMagickCommandOptions = {}): CommandDefinition => command('composite', options);
export const createCompareCommand = (options: ImageMagickCommandOptions = {}): CommandDefinition => command('compare', options);

export function createImagemagickCommands(options: ImagemagickCommandsOptions = {}): readonly CommandDefinition[] {
  return ['magick', 'convert', 'identify', 'mogrify', 'montage', 'composite', 'compare'].map(name => command(name, options));
}
export function imagemagickCommands(options: ImagemagickCommandsOptions = {}): VirtualShellPlugin {
  const commands = createImagemagickCommands(options);
  return { name: 'imagemagick', setup(host) {
    for (const definition of commands) host.commands.register(definition, { replace: options.replace ?? false });
  } };
}
