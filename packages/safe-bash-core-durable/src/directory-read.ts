import { FsError, type CommandContext } from 'safe-bash-contracts';
import type { FuseDirectoryHandle, FuseDirectoryPage, FuseInode } from '@poe-code/safe-fs/contracts';

export interface DirectoryBinding {
  fs: CommandContext['fs'];
  directory: { ino: FuseInode; dh: FuseDirectoryHandle; release: () => Promise<void> };
}
export interface DirectoryReadRequest { id: string; offset: string; maximum: number; bytes: number }
export type DirectoryReadRecovery = (
  context: DirectoryBinding & { signal: AbortSignal }, request: Readonly<DirectoryReadRequest>,
) => FuseDirectoryPage | Promise<FuseDirectoryPage>;
type Page = { entries: { name: number[]; nextOffset: string }[]; eof: boolean };
export type DirectoryReadCheckpoint = DirectoryReadRequest & (
  { phase: 'prepared' | 'started' } | { phase: 'done'; page: Page | null; error?: { code: ConstructorParameters<typeof FsError>[0]; message: string } }
);
export interface DirectoryState {
  offset: string; anchor: string; distance: string; power: string; pageSize: number;
  phase: 'read' | 'close'; read?: DirectoryReadCheckpoint;
  close?: 'started' | 'done';
  error?: { code: ConstructorParameters<typeof FsError>[0]; message: string };
}

const byteArrayType = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag)!.get!;
const byteArrayLength = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), 'byteLength')!.get!;

/** A live page read owns copied names; accepting its receipt is a scheduler step. */
export class DirectoryRead {
  readonly request: DirectoryReadRequest;
  readonly controller = new AbortController();
  readonly finished: Promise<void>;
  result: Page | undefined;
  failure: { reason: unknown; invalid?: true } | undefined;

  constructor(request: DirectoryReadRequest, execute: (signal: AbortSignal) => FuseDirectoryPage | Promise<FuseDirectoryPage>, wake: () => void) {
    this.request = { id: request.id, offset: request.offset, maximum: request.maximum, bytes: request.bytes };
    this.finished = (async () => {
      try {
        const page = await execute(this.controller.signal);
        try {
          const entries = page?.entries, eof = page?.eof;
          if (!Array.isArray(entries) || typeof eof !== 'boolean' || entries.length > request.maximum || !entries.length && !eof) throw new FsError('EIO');
          const length = entries.length, owned: Page['entries'] = [];
          let bytes = 0, offset = BigInt(request.offset);
          for (let index = 0; index < length; index++) {
            if (entries.length !== length) throw new FsError('EIO');
            const entry = entries[index];
            if (!entry || typeof entry !== 'object') throw new FsError('EIO');
            const { name, type, nextOffset } = entry;
            if (byteArrayType.call(name) !== 'Uint8Array') throw new FsError('EIO');
            const size = byteArrayLength.call(name) as number;
            if (!size || Uint8Array.prototype.includes.call(name, 0) || Uint8Array.prototype.includes.call(name, 47) ||
              name[0] === 46 && (size === 1 || size === 2 && name[1] === 46) ||
              !['file', 'directory', 'symlink', 'character', 'fifo', 'socket'].includes(type) ||
              typeof nextOffset !== 'bigint' || nextOffset <= 0n || nextOffset > 0xffffffffffffffffn || nextOffset === offset) throw new FsError('EIO');
            bytes += size;
            if (bytes > request.bytes) throw new FsError('EFBIG');
            owned.push({ name: Array.from(Uint8Array.prototype.values.call(name)), nextOffset: String(nextOffset) }); offset = nextOffset;
          }
          if (entries.length !== length) throw new FsError('EIO');
          this.result = { entries: owned, eof };
        } catch (reason) { this.failure = { reason, invalid: true }; }
      } catch (reason) { this.failure = { reason }; }
      finally { wake(); }
    })();
  }

  matches(request: DirectoryReadRequest): boolean {
    return this.request.id === request.id && this.request.offset === request.offset && this.request.maximum === request.maximum && this.request.bytes === request.bytes;
  }
}
