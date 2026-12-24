import { loadMediaAssets, commandRuntimeIdentity, mediaWasmLimits, runMediaWasm, type MediaWasmLimits, type MediaWasmRuntime, type MediaWasmByteLoader } from 'safe-bash-media-wasm';
import type { CommandDefinition, VirtualShellPlugin } from 'safe-bash-contracts';

export type DuckdbLimits = MediaWasmLimits;
export interface DuckdbCommandsOptions {
  readonly limits?: Partial<DuckdbLimits>;
  readonly replace?: boolean;
}
let runtime: Promise<MediaWasmRuntime> | undefined;

/** Load the packaged upstream engine before restricting host asset access. */
export function preloadDuckdbWasm(directory = new URL('./runtime/', import.meta.url), readWasm?: MediaWasmByteLoader): Promise<MediaWasmRuntime> {
  return runtime ??= loadMediaAssets(directory, 'duckdb', readWasm).then(assets => Object.assign(assets, { threaded: false }));
}

export function createDuckdbCommand(options: DuckdbCommandsOptions = {}): CommandDefinition {
  const limits = mediaWasmLimits(options.limits);
  return { name: 'duckdb', runtimeIdentity: commandRuntimeIdentity, description: 'Run official DuckDB WebAssembly',
    async execute(context) {
      context.signal.throwIfAborted();
      return runMediaWasm(context, await preloadDuckdbWasm(), limits);
    } };
}

export function createDuckdbCommands(options: DuckdbCommandsOptions = {}): readonly CommandDefinition[] {
  return [createDuckdbCommand(options)];
}

export function duckdbCommands(options: DuckdbCommandsOptions = {}): VirtualShellPlugin {
  const commands = createDuckdbCommands(options);
  return { name: 'duckdb-wasm-commands', setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
