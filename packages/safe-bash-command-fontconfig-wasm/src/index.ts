import type { CommandDefinition, VirtualShellPlugin } from 'safe-bash-contracts';
import {
  commandRuntimeIdentity, loadMediaAssets, mediaWasmLimits, runMediaWasm,
  type MediaWasmByteLoader, type MediaWasmRuntime, type MediaWasmLimits,
} from 'safe-bash-media-wasm';

export type FontconfigLimits = MediaWasmLimits;
export interface FontconfigCommandsOptions {
  readonly limits?: Partial<FontconfigLimits>;
  readonly replace?: boolean;
}

let runtime: Promise<MediaWasmRuntime> | undefined;

export function preloadFontconfigWasm(
  directory = new URL('./runtime/', import.meta.url),
  readWasm?: MediaWasmByteLoader,
): Promise<MediaWasmRuntime> {
  return runtime ??= loadMediaAssets(directory, 'fontconfig', readWasm).then(
    assets => ({ ...assets, threaded: false }),
  );
}

export function createFontconfigCommands(options: FontconfigCommandsOptions = {}): readonly CommandDefinition[] {
  const limits = mediaWasmLimits(options.limits, 128 * 1024 * 1024);
  return ['fc-list', 'fc-match', 'fc-scan', 'fc-query', 'fc-cache', 'fc-pattern'].map(name => ({
    name,
    runtimeIdentity: commandRuntimeIdentity,
    description: `Run upstream Fontconfig ${name}`,
    async execute(context) {
      return runMediaWasm(context, await preloadFontconfigWasm(), limits, [name, ...context.args]);
    },
  }));
}

export function fontconfigCommands(options: FontconfigCommandsOptions = {}): VirtualShellPlugin {
  return {
    name: 'fontconfig',
    setup(host) {
      for (const command of createFontconfigCommands(options)) host.commands.register(command, { replace: options.replace ?? false });
    },
  };
}
