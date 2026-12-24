import { loadMediaAssets, commandRuntimeIdentity, mediaWasmLimits, runMediaWasm, type MediaWasmLimits, type MediaWasmRuntime, type MediaWasmByteLoader } from 'safe-bash-media-wasm';
import type { CommandDefinition, VirtualShellPlugin } from 'safe-bash-contracts';

export type SevenZipLimits = MediaWasmLimits;
export interface SevenZipCommandsOptions {
  readonly limits?: Partial<SevenZipLimits>;
  readonly replace?: boolean;
}
let runtime: Promise<MediaWasmRuntime> | undefined;

/** Load trusted upstream assets before sealing host filesystem access. */
export function preloadSevenZipWasm(directory = new URL('./runtime/', import.meta.url), readWasm?: MediaWasmByteLoader): Promise<MediaWasmRuntime> {
  return runtime ??= loadMediaAssets(directory, '7zz', readWasm).then(assets => Object.assign(assets, { threaded: false }));
}

export function createSevenZipCommand(options: SevenZipCommandsOptions = {}): CommandDefinition {
  const limits = mediaWasmLimits(options.limits);
  return { name: '7zz', runtimeIdentity: commandRuntimeIdentity, description: 'Run upstream 7-Zip WebAssembly',
    async execute(context) {
      context.signal.throwIfAborted();
      return runMediaWasm(context, await preloadSevenZipWasm(), limits);
    } };
}

export function createSevenZipCommands(options: SevenZipCommandsOptions = {}): readonly CommandDefinition[] {
  const command = createSevenZipCommand(options);
  return [command, { ...command, name: '7z' }];
}

export function sevenZipCommands(options: SevenZipCommandsOptions = {}): VirtualShellPlugin {
  const commands = createSevenZipCommands(options);
  return { name: '7zip-commands', setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
