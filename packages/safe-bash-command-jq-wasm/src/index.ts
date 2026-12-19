import { loadMediaAssets, commandRuntimeIdentity, mediaWasmLimits, runMediaWasm, type MediaWasmLimits, type MediaWasmRuntime, type MediaWasmByteLoader } from 'safe-bash-media-wasm';
import type { CommandDefinition, VirtualShellPlugin } from 'safe-bash-contracts';

export type JqLimits = MediaWasmLimits;
export interface JqCommandsOptions {
  readonly limits?: Partial<JqLimits>;
  readonly replace?: boolean;
}
let runtime: Promise<MediaWasmRuntime> | undefined;

/** Load trusted upstream assets before sealing host filesystem access. */
export function preloadJqWasm(directory = new URL('./runtime/', import.meta.url), readWasm?: MediaWasmByteLoader): Promise<MediaWasmRuntime> {
  return runtime ??= loadMediaAssets(directory, 'jq', readWasm).then(assets => Object.assign(assets, { threaded: false }));
}

export function createJqCommand(options: JqCommandsOptions = {}): CommandDefinition {
  const limits = mediaWasmLimits(options.limits);
  return { name: 'jq', runtimeIdentity: commandRuntimeIdentity, description: 'Run upstream jq WebAssembly',
    async execute(context) {
      context.signal.throwIfAborted();
      return runMediaWasm(context, await preloadJqWasm(), limits);
    } };
}

export function createJqCommands(options: JqCommandsOptions = {}): readonly CommandDefinition[] {
  return [createJqCommand(options)];
}
export function jqCommands(options: JqCommandsOptions = {}): VirtualShellPlugin {
  const commands = createJqCommands(options);
  return { name: 'jq-commands', setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
