import type { CommandContext } from 'safe-bash-contracts';
import { indexValue, valueFromBytes, type Value } from './value.js';

export interface DescriptorResolutionRequest { id: string; path: string | Uint8Array; exclusive: boolean }
export type DescriptorResolutionRecovery = (
  context: { fs: CommandContext['fs']; signal: AbortSignal }, request: Readonly<DescriptorResolutionRequest>,
) => string | Uint8Array | Promise<string | Uint8Array>;
export interface DescriptorResolutionBinding { fs: CommandContext['fs']; resolution: DescriptorResolution }
export type DescriptorResolutionCheckpoint = { path: Value; exclusive: boolean; cancelled: boolean } & (
  { phase: 'prepared' | 'started' } | { phase: 'done'; value: Value | null; error: { message: string; code?: string } | null }
);

const byteArrayType = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag)!.get!;

/** Publication-target lookup retains its outcome separately from shell state. */
export class DescriptorResolution {
  readonly path: Value;
  readonly exclusive: boolean;
  readonly controller = new AbortController();
  readonly finished: Promise<void>;
  result: Value | undefined;
  failure: { reason: unknown; fatal: boolean } | undefined;

  constructor(readonly id: string, request: DescriptorResolutionCheckpoint, execute: (signal: AbortSignal, cleanupFailures: unknown[]) => string | Uint8Array | Promise<string | Uint8Array>, wake: () => void) {
    this.path = typeof request.path === 'string' ? request.path : [...request.path]; this.exclusive = request.exclusive;
    if (request.cancelled) this.controller.abort(new Error('Descriptor resolution cancelled'));
    const cleanupFailures: unknown[] = [];
    this.finished = (async () => {
      try {
        const result = await execute(this.controller.signal, cleanupFailures);
        try {
          if (typeof result !== 'string' && byteArrayType.call(result) !== 'Uint8Array') throw new TypeError('Invalid descriptor resolution result');
          const value = typeof result === 'string' ? result : valueFromBytes(result);
          if (indexValue(value, '/') !== 0 || indexValue(value, '\0') !== -1) throw new TypeError('Invalid descriptor resolution result');
          this.result = value;
        } catch (reason) { this.failure = { reason, fatal: true }; }
      } catch (reason) { this.failure = { reason, fatal: cleanupFailures.length > 0 }; }
      finally { wake(); }
    })();
  }

  matches(id: string, request: DescriptorResolutionCheckpoint): boolean {
    return this.id === id && JSON.stringify(this.path) === JSON.stringify(request.path) && this.exclusive === request.exclusive;
  }
}
