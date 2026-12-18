import { readFile } from 'node:fs/promises';
import { commandRuntimeIdentity, mediaWasmLimits, runMediaWasm, type MediaWasmLimits, type MediaWasmRuntime } from 'safe-bash-media-wasm';
import type { CommandDefinition, VirtualShellPlugin } from 'safe-bash-contracts';

export type QpdfLimits = MediaWasmLimits;
export interface QpdfCommandsOptions {
  readonly limits?: Partial<QpdfLimits>;
  readonly replace?: boolean;
}
let runtime: Promise<MediaWasmRuntime> | undefined;

/** Load trusted upstream assets before sealing host filesystem access. */
export function preloadQpdfWasm(directory = new URL('./runtime/', import.meta.url)): Promise<MediaWasmRuntime> {
  return runtime ??= Promise.all([
    readFile(new URL('qpdf.cjs', directory), 'utf8'), readFile(new URL('qpdf.wasm', directory)),
  ]).then(async ([source, bytes]) => ({ source, module: await WebAssembly.compile(bytes), threaded: false }));
}

export function createQpdfCommand(options: QpdfCommandsOptions = {}): CommandDefinition {
  const limits = mediaWasmLimits(options.limits);
  return { name: 'qpdf', runtimeIdentity: commandRuntimeIdentity, description: 'Run upstream qpdf WebAssembly',
    async execute(context) {
      context.signal.throwIfAborted();
      return runMediaWasm(context, await preloadQpdfWasm(), limits);
    } };
}

export function createQpdfCommands(options: QpdfCommandsOptions = {}): readonly CommandDefinition[] {
  return [createQpdfCommand(options)];
}
export function qpdfCommands(options: QpdfCommandsOptions = {}): VirtualShellPlugin {
  const commands = createQpdfCommands(options);
  return { name: 'qpdf-commands', setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
