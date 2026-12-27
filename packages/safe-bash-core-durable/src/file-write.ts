import { FsError, type CommandContext, type openFuseFile } from 'safe-bash-contracts';

export interface FileWriteRequest { id: string; position: bigint | null; append: boolean; bytes: Uint8Array }
export type FileWriteResult = number | Awaited<ReturnType<NonNullable<CommandContext['fs']['append']>>>;
export type FileWriteRecovery = (
  context: { fs: CommandContext['fs']; file: Pick<Awaited<ReturnType<typeof openFuseFile>>, 'ino' | 'fh' | 'attr' | 'release'>; signal: AbortSignal },
  request: Readonly<FileWriteRequest>,
) => FileWriteResult | Promise<FileWriteResult>;
export type FileWriteCheckpoint = { id: string; owner: string; position: string | null; append: boolean; bytes: number[] } & (
  { phase: 'prepared' | 'started' } | { phase: 'done'; result: { count: number; position?: string } }
);

/** A single backend write. Only scheduler acceptance changes the file cursor. */
export class FileWrite {
  readonly request: Pick<FileWriteCheckpoint, 'id' | 'owner' | 'position' | 'append' | 'bytes'>;
  readonly controller = new AbortController();
  readonly finished: Promise<void>;
  result: { count: number; position?: string } | undefined;
  failure: { reason: unknown } | undefined;

  constructor(request: Pick<FileWriteCheckpoint, 'id' | 'owner' | 'position' | 'append' | 'bytes'>, execute: (signal: AbortSignal) => FileWriteResult | Promise<FileWriteResult>, wake: () => void) {
    this.request = { id: request.id, owner: request.owner, position: request.position, append: request.append, bytes: [...request.bytes] };
    this.finished = (async () => {
      try {
        const result = await execute(this.controller.signal);
        const count = request.append ? typeof result === 'object' ? result?.count : undefined : result;
        if (typeof count !== 'number' || !Number.isSafeInteger(count) || count <= 0 || count > request.bytes.length) throw new FsError('EIO');
        const position = request.append && typeof result === 'object' ? result?.position : undefined;
        if (position !== undefined && (typeof position !== 'bigint' || position < 0n || position > 9223372036854775807n) ||
          !request.append && (request.position === null || BigInt(request.position) + BigInt(count) > 9223372036854775807n)) throw new FsError('EIO');
        this.result = { count, ...(position === undefined ? {} : { position: String(position) }) };
      } catch (reason) { this.failure = { reason }; }
      finally { wake(); }
    })();
  }

  matches(request: Pick<FileWriteCheckpoint, 'id' | 'owner' | 'position' | 'append' | 'bytes'>): boolean {
    return this.request.id === request.id && this.request.owner === request.owner && this.request.position === request.position && this.request.append === request.append &&
      this.request.bytes.length === request.bytes.length && this.request.bytes.every((byte, index) => byte === request.bytes[index]);
  }
}
