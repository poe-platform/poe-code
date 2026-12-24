import { loadMediaAssets, commandRuntimeIdentity, mediaWasmLimits, runMediaWasm, type MediaWasmLimits, type MediaWasmRuntime, type MediaWasmByteLoader } from 'safe-bash-media-wasm';
import type { CommandDefinition, VirtualShellPlugin } from 'safe-bash-contracts';

export type VipsLimits = MediaWasmLimits;
export interface VipsCommandsOptions {
  readonly limits?: Partial<VipsLimits>;
  readonly replace?: boolean;
}
let runtime: Promise<MediaWasmRuntime> | undefined;

/** Load trusted upstream assets before sealing host filesystem access. */
export function preloadVipsWasm(directory = new URL('./runtime/', import.meta.url), readWasm?: MediaWasmByteLoader): Promise<MediaWasmRuntime> {
  return runtime ??= loadMediaAssets(directory, 'vips', readWasm).then(assets => Object.assign(assets, { threaded: true }));
}

export function createVipsCommand(options: VipsCommandsOptions = {}): CommandDefinition {
  const limits = mediaWasmLimits(options.limits);
  return { name: 'vips', runtimeIdentity: commandRuntimeIdentity, description: 'Run upstream libvips WebAssembly',
    async execute(context) {
      context.signal.throwIfAborted();
      return runMediaWasm(context, await preloadVipsWasm(), limits);
    } };
}

export function createVipsCommands(options: VipsCommandsOptions = {}): readonly CommandDefinition[] {
  const command = createVipsCommand(options);
  return [command, ...['vipsheader', 'vipsthumbnail', 'vipsedit'].map(name => ({ ...command, name }))];
}

export function vipsCommands(options: VipsCommandsOptions = {}): VirtualShellPlugin {
  const commands = createVipsCommands(options);
  return { name: 'libvips-commands', setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
