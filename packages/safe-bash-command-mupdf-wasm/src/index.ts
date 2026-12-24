import { loadMediaAssets, commandRuntimeIdentity, mediaWasmLimits, runMediaWasm, type MediaWasmLimits, type MediaWasmRuntime, type MediaWasmByteLoader } from 'safe-bash-media-wasm';
import type { CommandDefinition, VirtualShellPlugin } from 'safe-bash-contracts';

export type MupdfLimits = MediaWasmLimits;
export interface MupdfCommandsOptions {
  readonly limits?: Partial<MupdfLimits>;
  readonly replace?: boolean;
}
let runtime: Promise<MediaWasmRuntime> | undefined;

/** Load the packaged upstream engine before restricting host asset access. */
export function preloadMupdfWasm(directory = new URL('./runtime/', import.meta.url), readWasm?: MediaWasmByteLoader): Promise<MediaWasmRuntime> {
  return runtime ??= loadMediaAssets(directory, 'mutool', readWasm).then(assets => Object.assign(assets, { threaded: false }));
}

export function createMupdfCommand(options: MupdfCommandsOptions = {}): CommandDefinition {
  const limits = mediaWasmLimits(options.limits);
  return { name: 'mutool', runtimeIdentity: commandRuntimeIdentity, description: 'Run upstream MuPDF WebAssembly',
    async execute(context) {
      context.signal.throwIfAborted();
      return runMediaWasm(context, await preloadMupdfWasm(), limits);
    } };
}

export function createMupdfCommands(options: MupdfCommandsOptions = {}): readonly CommandDefinition[] {
  return [createMupdfCommand(options)];
}

export function mupdfCommands(options: MupdfCommandsOptions = {}): VirtualShellPlugin {
  const commands = createMupdfCommands(options);
  return { name: 'mupdf-commands', setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
