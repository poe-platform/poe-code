import { FsError, type CommandContext, type openFuseFile } from 'safe-bash-contracts';

export interface FileProbeRequest { id: string }
export type FileProbeResult = Awaited<ReturnType<NonNullable<CommandContext['fs']['probeRead']>>>;
export type FileProbeRecovery = (
  context: { fs: CommandContext['fs']; file: Pick<Awaited<ReturnType<typeof openFuseFile>>, 'ino' | 'fh' | 'attr' | 'release'>; signal: AbortSignal },
  request: Readonly<FileProbeRequest>,
) => FileProbeResult | Promise<FileProbeResult>;
export type FileProbeCheckpoint = FileProbeRequest & { phase: 'prepared' | 'started' };

/** A readiness observation is accepted only when the scheduler advances. */
export class FileProbe {
  readonly controller = new AbortController();
  readonly finished: Promise<void>;
  result: FileProbeResult | undefined;
  failure: { reason: unknown } | undefined;

  constructor(readonly id: string, execute: (signal: AbortSignal) => FileProbeResult | Promise<FileProbeResult>, wake: () => void) {
    this.finished = (async () => {
      try {
        const readiness = await execute(this.controller.signal);
        if (readiness !== 'ready' && readiness !== 'blocked' && readiness !== 'unknown') throw new FsError('EIO');
        this.result = readiness;
      } catch (reason) { this.failure = { reason }; }
      finally { wake(); }
    })();
  }
}
