import { FsError, type CommandContext, type openFuseFile } from 'safe-bash-contracts';

const byteArrayType = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag)!.get!;
const byteArrayLength = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), 'byteLength')!.get!;

export interface FileReadRequest { id: string; position: string; size: number; deadline?: number }
export type FileReadRecovery = (
  context: { fs: CommandContext['fs']; file: Pick<Awaited<ReturnType<typeof openFuseFile>>, 'ino' | 'fh' | 'attr' | 'release'>; signal: AbortSignal },
  request: Readonly<FileReadRequest>,
) => Uint8Array | null | Promise<Uint8Array | null>;
export type FileReadCheckpoint = FileReadRequest & (
  { phase: 'prepared' | 'started' } | { phase: 'done'; bytes: number[] | null }
);

/** A live backend operation; only its identity and accepted result enter JSON. */
export class FileRead {
  readonly request: FileReadRequest;
  readonly controller = new AbortController();
  readonly finished: Promise<void>;
  result: Uint8Array | null | undefined;
  failure: { reason: unknown; invalid?: true } | undefined;

  constructor(request: FileReadRequest, execute: (signal: AbortSignal) => Uint8Array | null | Promise<Uint8Array | null>, wake: () => void) {
    this.request = { id: request.id, position: request.position, size: request.size, ...(request.deadline === undefined ? {} : { deadline: request.deadline }) };
    this.finished = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new DOMException('Read deadline exceeded', 'TimeoutError');
      const expire = (): void => {
        const remaining = request.deadline! - Date.now();
        if (remaining <= 0) this.controller.abort(timeout);
        else timer = setTimeout(expire, Math.min(2147483647, remaining));
      };
      try {
        if (request.deadline !== undefined) expire();
        const result = await execute(this.controller.signal);
        try {
          if (result === null ? request.deadline === undefined : byteArrayType.call(result) !== 'Uint8Array' || byteArrayLength.call(result) > request.size) throw new FsError('EIO');
          this.result = result === null ? null : Uint8Array.from(Uint8Array.prototype.values.call(result));
        } catch (reason) { this.failure = { reason, invalid: true }; }
      } catch (reason) {
        if (this.controller.signal.aborted && reason === timeout) this.result = null;
        else this.failure = { reason };
      } finally { if (timer !== undefined) clearTimeout(timer); wake(); }
    })();
  }

  matches(request: FileReadRequest): boolean {
    return this.request.id === request.id && this.request.position === request.position && this.request.size === request.size && this.request.deadline === request.deadline;
  }
}
