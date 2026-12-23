import { loadMediaAssets, commandRuntimeIdentity, mediaWasmLimits, runMediaWasm, type MediaWasmLimits, type MediaWasmRuntime, type MediaWasmByteLoader } from 'safe-bash-media-wasm';
import type { CommandDefinition, VirtualShellPlugin } from 'safe-bash-contracts';
import { writeBytes } from 'safe-bash-contracts/io';
import { emptyAudioInfo } from './empty-info.js';
import { runFirFiles } from './fir-files.js';

export type SoxLimits = MediaWasmLimits;
export interface SoxCommandsOptions {
  readonly limits?: Partial<SoxLimits>;
  readonly replace?: boolean;
}
let runtime: Promise<MediaWasmRuntime> | undefined;
const inspectionUsage = 'Usage: soxi [-V[level]] [-T] [-t|-r|-c|-s|-d|-D|-b|-B|-p|-e|-a] FILE...\n';

/** Load trusted upstream assets before sealing host filesystem access. */
export function preloadSoxWasm(directory = new URL('./runtime/', import.meta.url), readWasm?: MediaWasmByteLoader): Promise<MediaWasmRuntime> {
  return runtime ??= loadMediaAssets(directory, 'sox', readWasm).then(assets => Object.assign(assets, { threaded: false }));
}

export function createSoxCommand(options: SoxCommandsOptions = {}): CommandDefinition {
  const limits = mediaWasmLimits(options.limits);
  return { name: 'sox', runtimeIdentity: commandRuntimeIdentity, description: 'Run upstream sox WebAssembly',
    async execute(context) {
      context.signal.throwIfAborted();
      if (context.args[0] === '--i' || context.args[0] === '--info') {
        const result = await emptyAudioInfo(context, context.args.slice(1), limits.maxOutputBytes);
        if (result) return result;
      }
      const [mode, option] = context.args;
      if ((mode === '--i' || mode === '--info') && (option === '-h' || option === '--help')) {
        context.checkBudget?.();
        const warning = new TextEncoder().encode(`sox WARN getopt: option \`${option[1]}' not recognized\n`);
        const usage = new TextEncoder().encode(inspectionUsage);
        if (warning.byteLength + usage.byteLength > limits.maxOutputBytes) {
          await writeBytes(context.stderr, new TextEncoder().encode('sox: Media output limit exceeded\n'), context.signal);
          return { exitCode: 1 };
        }
        await writeBytes(context.stderr, warning, context.signal);
        await writeBytes(context.stdout, usage, context.signal);
        context.checkBudget?.();
        return { exitCode: 1 };
      }
      // Upstream opens output before reading FIR coefficients. Stage writes so
      // coefficient reads and convolution can fail without truncating files.
      if (context.args.includes('fir')) return runFirFiles(context, await preloadSoxWasm(), limits);
      return runMediaWasm(context, await preloadSoxWasm(), limits);
    } };
}

export function createSoxiCommand(options: SoxCommandsOptions = {}): CommandDefinition {
  const limits = mediaWasmLimits(options.limits);
  return { name: 'soxi', runtimeIdentity: commandRuntimeIdentity, description: 'Run upstream soxi WebAssembly',
    async execute(context) {
      context.signal.throwIfAborted();
      const result = await emptyAudioInfo(context, context.args, limits.maxOutputBytes);
      if (result) return result;
      if (context.args.length === 0 || context.args[0] === '--help' || context.args[0] === '-h') {
        context.checkBudget?.();
        const usage = new TextEncoder().encode(inspectionUsage);
        if (usage.byteLength > limits.maxOutputBytes) {
          await writeBytes(context.stderr, new TextEncoder().encode('soxi: Media output limit exceeded\n'), context.signal);
          return { exitCode: 1 };
        }
        await writeBytes(context.stdout, usage, context.signal);
        context.checkBudget?.();
        return { exitCode: 0 };
      }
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
