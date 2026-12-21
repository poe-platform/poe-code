import type { CommandDefinition, VirtualShellPlugin } from 'safe-bash-contracts';
import {
  commandRuntimeIdentity, loadMediaAssets, mediaWasmLimits, runMediaWasm,
  type MediaWasmByteLoader, type MediaWasmRuntime,
} from 'safe-bash-media-wasm';

let runtime: Promise<MediaWasmRuntime> | undefined;

export function preloadFontconfigWasm(
  directory = new URL('./runtime/', import.meta.url),
  readWasm?: MediaWasmByteLoader,
): Promise<MediaWasmRuntime> {
  return runtime ??= loadMediaAssets(directory, 'fontconfig', readWasm).then(
    assets => ({ ...assets, threaded: false }),
  );
}

export function createFontconfigCommands(): readonly CommandDefinition[] {
  const limits = mediaWasmLimits({
    memoryBytes: 128 * 1024 * 1024,
    maxInputBytes: 256 * 1024 * 1024,
  });
  return ['fc-list', 'fc-match', 'fc-scan', 'fc-query', 'fc-cache', 'fc-pattern'].map(name => ({
    name,
    runtimeIdentity: commandRuntimeIdentity,
    description: `Run upstream Fontconfig ${name}`,
    async execute(context) {
      return runMediaWasm(context, await preloadFontconfigWasm(), limits, [name, ...context.args]);
    },
  }));
}

export function fontconfigCommands(): VirtualShellPlugin {
  return {
    name: 'fontconfig',
    setup(host) {
      for (const command of createFontconfigCommands()) host.commands.register(command);
    },
  };
}
