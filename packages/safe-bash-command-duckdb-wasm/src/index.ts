import { loadMediaAssets, commandRuntimeIdentity, mediaWasmLimits, runMediaWasm, type MediaWasmLimits, type MediaWasmRuntime, type MediaWasmByteLoader } from 'safe-bash-media-wasm';
import type { CommandDefinition, VirtualShellPlugin } from 'safe-bash-contracts';

export type DuckdbLimits = MediaWasmLimits;
export interface DuckdbCommandsOptions {
  readonly limits?: Partial<DuckdbLimits>;
  readonly replace?: boolean;
}
let runtime: MediaWasmRuntime | undefined;
let preload: Promise<MediaWasmRuntime> | undefined;

/** Load the packaged upstream engine before restricting host asset access. */
export function preloadDuckdbWasm(directory = new URL('./runtime/', import.meta.url), readWasm?: MediaWasmByteLoader): Promise<MediaWasmRuntime> {
  if (runtime) return Promise.resolve(runtime);
  return preload ??= loadMediaAssets(directory, 'duckdb', readWasm)
    .then(assets => runtime = Object.assign(assets, { threaded: false }))
    .finally(() => { preload = undefined; });
}

export function createDuckdbCommand(options: DuckdbCommandsOptions = {}): CommandDefinition {
  const limits = mediaWasmLimits(options.limits);
  return { name: 'duckdb', runtimeIdentity: commandRuntimeIdentity, description: 'Run official DuckDB WebAssembly',
    async execute(context) {
      context.signal.throwIfAborted();
      context.checkBudget?.();
      // Pinned engine/glue bytes plus loading and worker copies; checked at build time.
      const releaseAssets = context.memoryBudget?.reserve(192 * 1024 * 1024);
      try {
        return await runMediaWasm(context, async signal => {
          if (runtime) return runtime;
          // Each cold caller owns its reads. Never share a caller's cancellation.
          const assets = await loadMediaAssets(new URL('./runtime/', import.meta.url), 'duckdb', undefined, signal);
          signal.throwIfAborted();
          return runtime ??= Object.assign(assets, { threaded: false });
        }, limits);
      } finally { releaseAssets?.(); }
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
