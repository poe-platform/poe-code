import { FsError, type FuseStat } from 'safe-bash-contracts';

export function verifySqliteSnapshot(actual: FuseStat, expected: FuseStat): void {
  if (expected.revision === undefined ||
      actual.type !== 'file' || actual.size !== expected.size || actual.revision !== expected.revision ||
      actual.mtimeNs !== expected.mtimeNs || actual.ctimeNs !== expected.ctimeNs) {
    throw new FsError('EBUSY', { message: 'SQLite retained snapshot changed' });
  }
}
