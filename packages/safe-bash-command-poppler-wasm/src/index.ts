import { readFile } from 'node:fs/promises';
import { commandRuntimeIdentity, mediaWasmLimits, runMediaWasm, type MediaWasmLimits, type MediaWasmRuntime } from 'safe-bash-media-wasm';
import type { CommandDefinition, VirtualShellPlugin } from 'safe-bash-contracts';

export type PopplerLimits = MediaWasmLimits;
export interface PopplerCommandsOptions {
  readonly limits?: Partial<PopplerLimits>;
  readonly replace?: boolean;
}
const names = ["pdftotext", "pdftoppm", "pdfinfo", "pdfunite", "pdfseparate", "pdfimages", "pdftohtml", "pdftops", "pdfdetach", "pdfattach", "pdffonts"] as const;
let runtime: Promise<MediaWasmRuntime> | undefined;

/** Load trusted upstream assets before sealing host filesystem access. */
export function preloadPopplerWasm(directory = new URL('./runtime/', import.meta.url)): Promise<MediaWasmRuntime> {
  return runtime ??= Promise.all([
    readFile(new URL('poppler.cjs', directory), 'utf8'), readFile(new URL('poppler.wasm', directory)),
  ]).then(async ([source, bytes]) => ({ source, module: await WebAssembly.compile(bytes), threaded: false }));
}

export function createPopplerCommand(name: typeof names[number] = 'pdftotext', options: PopplerCommandsOptions = {}): CommandDefinition {
  const limits = mediaWasmLimits(options.limits);
  return { name, runtimeIdentity: commandRuntimeIdentity, description: 'Process PDF files with upstream Poppler WebAssembly',
    async execute(context) {
      context.signal.throwIfAborted();
      return runMediaWasm(context, await preloadPopplerWasm(), limits);
    } };
}

export function createPopplerCommands(options: PopplerCommandsOptions = {}): readonly CommandDefinition[] {
  return names.map(name => createPopplerCommand(name, options));
}
export function popplerCommands(options: PopplerCommandsOptions = {}): VirtualShellPlugin {
  const commands = createPopplerCommands(options);
  return { name: 'poppler-commands', setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
