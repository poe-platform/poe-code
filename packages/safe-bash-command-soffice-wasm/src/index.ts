import { readAsset } from '#platform';
import { commandRuntimeIdentity, type CommandDefinition, type VirtualShellPlugin } from 'safe-bash-contracts';
import { runSofficeWasm } from './run.js';

export interface SofficeLimits {
  readonly memoryBytes: number;
  readonly maxInputBytes: number;
  readonly maxOutputBytes: number;
  readonly maxFileBytes: number;
  readonly maxOpenFiles: number;
  readonly maxOperations: number;
  readonly timeoutMs: number;
}
export interface SofficeCommandsOptions { readonly limits?: Partial<SofficeLimits>; readonly replace?: boolean }
export interface SofficeRuntime {
  readonly source: string;
  readonly wasm: Uint8Array<ArrayBuffer>;
  readonly data: Uint8Array<ArrayBuffer>;
  readonly metadata: unknown;
}
let runtime: SofficeRuntime | undefined;

/** Load the pinned engine before sealing host filesystem access. */
export async function preloadSofficeWasm(directory = new URL('./runtime/', import.meta.url),
  read: (url: URL, options?: { signal?: AbortSignal }) => Promise<Uint8Array<ArrayBuffer>> = readAsset,
  signal?: AbortSignal): Promise<SofficeRuntime> {
  signal?.throwIfAborted();
  if (runtime) return runtime;
  const [source, wasm, data, metadata] = await Promise.all(
    ['soffice.js', 'soffice.wasm', 'soffice.data', 'soffice.data.js.metadata'].map(name => read(new URL(name, directory), signal ? { signal } : {})));
  signal?.throwIfAborted();
  const assetBytes = source!.byteLength + wasm!.byteLength + data!.byteLength + metadata!.byteLength;
  if (assetBytes > 256 * 1024 * 1024) throw new RangeError('LibreOffice runtime assets exceed 256 MiB');
  // Cache completed engines only: cancelling one loader must not poison another
  // invocation's independent load, or retain an aborted initialization promise.
  return runtime ??= { source: new TextDecoder().decode(source!), wasm: wasm!, data: data!,
    metadata: JSON.parse(new TextDecoder().decode(metadata!)) };
}

export function createSofficeCommand(options: SofficeCommandsOptions = {}): CommandDefinition {
  const limits: SofficeLimits = { memoryBytes: 1024 * 1024 * 1024, maxInputBytes: 64 * 1024 * 1024,
    maxOutputBytes: 8 * 1024 * 1024, maxFileBytes: 256 * 1024 * 1024, maxOpenFiles: 256,
    maxOperations: 1000000, timeoutMs: 120000 };
  for (const key of Object.keys(options.limits ?? {})) {
    if (!Object.hasOwn(limits, key)) throw new RangeError(`Unknown LibreOffice limit: ${key}`);
  }
  Object.assign(limits, options.limits);
  for (const [key, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`Invalid LibreOffice limit: ${key}`);
  }
  // The pinned upstream build imports a fixed-size shared 1 GiB memory.
  if (limits.memoryBytes !== 1024 * 1024 * 1024) throw new RangeError('LibreOffice memoryBytes must be 1073741824 (1 GiB)');
  return { name: 'soffice', description: 'Convert documents with LibreOffice WebAssembly', runtimeIdentity: commandRuntimeIdentity,
    async execute(context) {
      context.signal.throwIfAborted();
      return runSofficeWasm(context, preloadSofficeWasm, limits);
    } };
}
export function createSofficeCommands(options: SofficeCommandsOptions = {}): readonly CommandDefinition[] {
  const command = createSofficeCommand(options);
  return [command, { ...command, name: 'libreoffice' }];
}
export function sofficeCommands(options: SofficeCommandsOptions = {}): VirtualShellPlugin {
  const commands = createSofficeCommands(options);
  return { name: 'soffice-wasm-commands', setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
