import type { CommandContext } from 'safe-bash-contracts';

export interface DirectoryCheckRequest { id: string; path: string }
export type DirectoryCheckRecovery = (
  context: { fs: CommandContext['fs']; signal: AbortSignal }, request: Readonly<DirectoryCheckRequest>,
) => string | Promise<string>;
export interface DirectoryCheckBinding { fs: CommandContext['fs']; check: DirectoryCheck }
export type DirectoryCheckCheckpoint = { path: string; cancelled: boolean } & (
  { phase: 'prepared' | 'started' } | { phase: 'done'; value: string | null; error: { message: string; code?: string } | null }
);

/** Directory lookup, search permission and reference cleanup retain one outcome. */
export class DirectoryCheck {
  readonly path: string;
  readonly controller = new AbortController();
  readonly finished: Promise<void>;
  result: string | undefined;
  failure: { reason: unknown; fatal: boolean } | undefined;

  constructor(readonly id: string, request: DirectoryCheckCheckpoint, execute: (signal: AbortSignal, cleanupFailures: unknown[]) => string | Promise<string>, wake: () => void) {
    this.path = request.path;
    if (request.cancelled) this.controller.abort(new Error('Directory check cancelled'));
    const cleanupFailures: unknown[] = [];
    this.finished = (async () => {
      try {
        const result = await execute(this.controller.signal, cleanupFailures);
        try {
          if (typeof result !== 'string' || !result.startsWith('/') || result.includes('\0')) throw new TypeError('Invalid directory check result');
          this.result = result;
        } catch (reason) { this.failure = { reason, fatal: true }; }
      } catch (reason) { this.failure = { reason, fatal: cleanupFailures.length > 0 }; }
      finally { wake(); }
    })();
  }

  matches(id: string, request: DirectoryCheckCheckpoint): boolean {
    return this.id === id && this.path === request.path;
  }
}
