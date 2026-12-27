import type { CommandContext, resolveFusePath } from 'safe-bash-contracts';
import type { Value } from './value.js';

export interface GlobStatRequest { id: string; path: string | Uint8Array; followFinal: boolean }
export type GlobStatResult = Awaited<ReturnType<typeof resolveFusePath>>['attr']['type'] | null;
export type GlobStatRecovery = (
  context: { fs: CommandContext['fs']; signal: AbortSignal }, request: Readonly<GlobStatRequest>,
) => GlobStatResult | Promise<GlobStatResult>;
export interface GlobStatBinding { fs: CommandContext['fs']; observation: GlobStat }
export type GlobStatCheckpoint = { path: Value; followFinal: boolean; cancelled: boolean } & (
  { phase: 'prepared' | 'started' } | { phase: 'done'; result: GlobStatResult }
);

/** A pathname observation includes releasing its temporary lookup references. */
export class GlobStat {
  readonly path: Value;
  readonly followFinal: boolean;
  readonly controller = new AbortController();
  readonly finished: Promise<void>;
  result: GlobStatResult | undefined;
  failure: { reason: unknown; fatal: boolean } | undefined;

  constructor(readonly id: string, request: GlobStatCheckpoint, execute: (signal: AbortSignal, cleanupFailures: unknown[]) => GlobStatResult | Promise<GlobStatResult>, wake: () => void) {
    this.path = typeof request.path === 'string' ? request.path : [...request.path]; this.followFinal = request.followFinal;
    if (request.cancelled) this.controller.abort(new Error('Pathname inspection cancelled'));
    const cleanupFailures: unknown[] = [];
    this.finished = (async () => {
      try {
        const result = await execute(this.controller.signal, cleanupFailures);
        if (result !== null && !['file', 'directory', 'symlink', 'character', 'fifo', 'socket'].includes(result)) {
          this.failure = { reason: new TypeError('Invalid pathname inspection result'), fatal: true }; return;
        }
        this.result = result;
      } catch (reason) { this.failure = { reason, fatal: cleanupFailures.length > 0 }; }
      finally { wake(); }
    })();
  }

  matches(id: string, request: GlobStatCheckpoint): boolean {
    return this.id === id && JSON.stringify(this.path) === JSON.stringify(request.path) && this.followFinal === request.followFinal;
  }
}
