import { readFile } from 'node:fs/promises';
import { commandRuntimeIdentity, mediaWasmLimits, runMediaWasm, type MediaWasmLimits, type MediaWasmRuntime } from 'safe-bash-media-wasm';
import type { CommandDefinition, VirtualShellPlugin } from 'safe-bash-contracts';

export type SoxLimits = MediaWasmLimits;
export interface SoxCommandsOptions {
  readonly limits?: Partial<SoxLimits>;
  readonly replace?: boolean;
}
let runtime: Promise<MediaWasmRuntime> | undefined;

/** Load trusted upstream assets before sealing host filesystem access. */
export function preloadSoxWasm(directory = new URL('./runtime/', import.meta.url)): Promise<MediaWasmRuntime> {
  return runtime ??= Promise.all([
    readFile(new URL('sox.cjs', directory), 'utf8'), readFile(new URL('sox.wasm', directory)),
  ]).then(async ([source, bytes]) => ({ source, module: await WebAssembly.compile(bytes), threaded: false }));
}

export function createSoxCommand(options: SoxCommandsOptions = {}): CommandDefinition {
  const limits = mediaWasmLimits(options.limits);
  return { name: 'sox', runtimeIdentity: commandRuntimeIdentity, description: 'Run upstream sox WebAssembly',
    async execute(context) {
      context.signal.throwIfAborted();
      return runMediaWasm(context, await preloadSoxWasm(), limits);
    } };
}

export function createSoxiCommand(options: SoxCommandsOptions = {}): CommandDefinition {
  const limits = mediaWasmLimits(options.limits);
  return { name: 'soxi', runtimeIdentity: commandRuntimeIdentity, description: 'Run upstream soxi WebAssembly',
    async execute(context) {
      context.signal.throwIfAborted();
      return runMediaWasm(context, await preloadSoxWasm(), limits);
    } };
}

export function createSoxCommands(options: SoxCommandsOptions = {}): readonly CommandDefinition[] {
  return [createSoxCommand(options), createSoxiCommand(options)];
}
export function soxCommands(options: SoxCommandsOptions = {}): VirtualShellPlugin {
  const commands = createSoxCommands(options);
  return { name: 'sox-commands', setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
