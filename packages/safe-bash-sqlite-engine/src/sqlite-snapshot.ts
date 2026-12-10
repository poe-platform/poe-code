import { FsError, type FuseStat } from 'safe-bash-contracts';

/** Revision validation belongs to the selected handle's backend getter. */
export async function verifySqliteSnapshot(observe: () => FuseStat | Promise<FuseStat>, expected: FuseStat, signal: AbortSignal): Promise<FuseStat> {
  signal.throwIfAborted();
  let actual: FuseStat;
  try { actual = await observe(); }
  catch (error) {
    signal.throwIfAborted();
    if (error instanceof FsError && error.code === 'EAGAIN') {
      throw new FsError('EBUSY', { message: 'SQLite retained snapshot changed' });
    }
    throw error;
  }
  signal.throwIfAborted();
  if (expected.revision === undefined ||
      actual.type !== 'file' || actual.size !== expected.size ||
      actual.mtimeNs !== expected.mtimeNs || actual.ctimeNs !== expected.ctimeNs) {
    throw new FsError('EBUSY', { message: 'SQLite retained snapshot changed' });
  }
  return actual;
}
