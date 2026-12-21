import { loadMediaAssets, commandRuntimeIdentity, mediaWasmLimits, runMediaWasm, type MediaWasmLimits, type MediaWasmRuntime, type MediaWasmByteLoader } from 'safe-bash-media-wasm';
import type { CommandDefinition, VirtualShellPlugin } from 'safe-bash-contracts';

export type XmllintLimits = MediaWasmLimits;
export interface XmllintCommandsOptions {
  readonly limits?: Partial<XmllintLimits>;
  readonly replace?: boolean;
}
let runtime: Promise<MediaWasmRuntime> | undefined;

/** Load trusted upstream assets before sealing host filesystem access. */
export function preloadXmllintWasm(directory = new URL('./runtime/', import.meta.url), readWasm?: MediaWasmByteLoader): Promise<MediaWasmRuntime> {
  return runtime ??= loadMediaAssets(directory, 'xmllint', readWasm).then(assets => Object.assign(assets, { threaded: false }));
}

export function createXmllintCommand(options: XmllintCommandsOptions = {}): CommandDefinition {
  const limits = mediaWasmLimits(options.limits);
  return { name: 'xmllint', runtimeIdentity: commandRuntimeIdentity, description: 'Run upstream xmllint WebAssembly',
    async execute(context) {
      context.signal.throwIfAborted();
      return runMediaWasm(context, await preloadXmllintWasm(), limits);
    } };
}

export function createXmllintCommands(options: XmllintCommandsOptions = {}): readonly CommandDefinition[] {
  return [createXmllintCommand(options)];
}
export function xmllintCommands(options: XmllintCommandsOptions = {}): VirtualShellPlugin {
  const commands = createXmllintCommands(options);
  return { name: 'xmllint-commands', setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
