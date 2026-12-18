import { readFile } from 'node:fs/promises';
import { commandRuntimeIdentity, mediaWasmLimits, runMediaWasm, type MediaWasmLimits, type MediaWasmRuntime } from 'safe-bash-media-wasm';
import type { CommandDefinition, VirtualShellPlugin } from 'safe-bash-contracts';

export type JqLimits = MediaWasmLimits;
export interface JqCommandsOptions {
  readonly limits?: Partial<JqLimits>;
  readonly replace?: boolean;
}
let runtime: Promise<MediaWasmRuntime> | undefined;

/** Load trusted upstream assets before sealing host filesystem access. */
export function preloadJqWasm(directory = new URL('./runtime/', import.meta.url)): Promise<MediaWasmRuntime> {
  return runtime ??= Promise.all([
    readFile(new URL('jq.cjs', directory), 'utf8'), readFile(new URL('jq.wasm', directory)),
  ]).then(async ([source, bytes]) => ({ source, module: await WebAssembly.compile(bytes), threaded: false }));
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
