import type { CommandContext } from 'safe-bash-contracts';
import type { DirectoryBinding } from './directory-read.js';
import type { Value } from './value.js';

export interface DirectoryOpenRequest { id: string; path: string | Uint8Array }
export type DirectoryOpenRecovery = (
  context: { fs: CommandContext['fs']; signal: AbortSignal }, request: Readonly<DirectoryOpenRequest>,
) => DirectoryBinding | Promise<DirectoryBinding>;
export interface DirectoryOpenBinding { fs: CommandContext['fs']; opening: DirectoryOpen }
export type DirectoryOpenCheckpoint = { path: Value; cancelled: boolean } & (
  { phase: 'prepared' | 'started' } | { phase: 'done'; error: { message: string; code?: string } | null }
);

/** Directory resolution and opening remain live until the scheduler accepts them. */
export class DirectoryOpen {
  readonly path: Value;
  readonly controller = new AbortController();
  readonly finished: Promise<void>;
  result: DirectoryBinding | undefined;
  failure: { reason: unknown; fatal: boolean } | undefined;

  constructor(readonly id: string, request: DirectoryOpenCheckpoint, execute: (signal: AbortSignal, cleanupFailures: unknown[]) => DirectoryBinding | Promise<DirectoryBinding>, wake: () => void) {
    this.path = typeof request.path === 'string' ? request.path : [...request.path];
    if (request.cancelled) this.controller.abort(new Error('Directory acquisition cancelled'));
    const cleanupFailures: unknown[] = [];
    this.finished = (async () => {
      try {
        const result = await execute(this.controller.signal, cleanupFailures);
        if (!result?.fs || typeof result.directory?.release !== 'function') { this.failure = { reason: new TypeError('Invalid acquired directory'), fatal: true }; return; }
        this.result = result;
      } catch (reason) { this.failure = { reason, fatal: cleanupFailures.length > 0 }; }
      finally { wake(); }
    })();
  }

  matches(id: string, request: DirectoryOpenCheckpoint): boolean {
    return this.id === id && JSON.stringify(this.path) === JSON.stringify(request.path);
  }
}
