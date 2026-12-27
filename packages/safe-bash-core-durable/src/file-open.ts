import type { CommandContext, openFuseFile } from 'safe-bash-contracts';
import type { Value } from './value.js';

export type FileOpenResult = Pick<Awaited<ReturnType<typeof openFuseFile>>, 'ino' | 'fh' | 'attr' | 'release'>;
export interface FileOpenRequest {
  id: string;
  path: string | Uint8Array;
  mode: 'r' | 'w' | 'a' | 'rw';
  permissions: number;
  exclusive: boolean;
}
export type FileOpenRecovery = (
  context: { fs: CommandContext['fs']; source?: FileOpenResult; signal: AbortSignal },
  request: Readonly<FileOpenRequest>,
) => FileOpenResult | Promise<FileOpenResult>;
export interface FileOpenBinding { fs: CommandContext['fs']; opening: FileOpen }
export type FileOpenCheckpoint = {
  path: Value;
  mode: FileOpenRequest['mode'];
  permissions: number;
  exclusive: boolean;
  descriptor: string | null;
  cancelled: boolean;
} & ({ phase: 'prepared' | 'started' } | { phase: 'done'; error: { message: string; code?: string } | null });

/** Borrowed acquisition state stays separate from its accepted shell receipt. */
export class FileOpen {
  readonly request: Pick<FileOpenCheckpoint, 'path' | 'mode' | 'permissions' | 'exclusive' | 'descriptor'>;
  readonly controller = new AbortController();
  readonly finished: Promise<void>;
  result: FileOpenResult | undefined;
  failure: { reason: unknown; fatal: boolean } | undefined;

  constructor(readonly id: string, request: FileOpenCheckpoint, execute: (signal: AbortSignal, cleanupFailures: unknown[]) => FileOpenResult | Promise<FileOpenResult>, wake: () => void) {
    this.request = { path: typeof request.path === 'string' ? request.path : [...request.path], mode: request.mode,
      permissions: request.permissions, exclusive: request.exclusive, descriptor: request.descriptor };
    const cleanupFailures: unknown[] = [];
    if (request.cancelled) this.controller.abort(new Error('File acquisition cancelled'));
    this.finished = (async () => {
      try {
        const file = await execute(this.controller.signal, cleanupFailures);
        if (!file || typeof file.release !== 'function') {
          this.failure = { reason: new TypeError('Invalid acquired file'), fatal: true };
          return;
        }
        this.result = file;
      } catch (reason) { this.failure = { reason, fatal: cleanupFailures.length > 0 }; }
      finally { wake(); }
    })();
  }

  matches(id: string, request: FileOpenCheckpoint): boolean {
    return this.id === id && JSON.stringify(this.request.path) === JSON.stringify(request.path) && this.request.mode === request.mode &&
      this.request.permissions === request.permissions && this.request.exclusive === request.exclusive && this.request.descriptor === request.descriptor;
  }
}
