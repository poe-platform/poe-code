import { FsError, type FuseStat } from '@poe-code/safe-fs/core';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import type { CommandContext } from 'safe-bash-contracts';
import { FdUsageError } from './errors.js';

export async function ownerFilter(source: string, context: CommandContext): Promise<(stat: FuseStat, path: string) => boolean> {
  const parts = source.split(':');
  if (parts.length > 2 || parts.every(part => !part)) throw new FdUsageError(`invalid owner '${source}'`);
  const filters: { attribute: 'uid' | 'gid'; id: number; exclude: boolean }[] = [];
  for (const [index, part] of parts.entries()) {
    if (!part) continue;
    const exclude = part.startsWith('!'), name = exclude ? part.slice(1) : part;
    if (!name) throw new FdUsageError(`invalid owner '${source}'`);
    let id: number;
    if ([...name].every(c => c >= '0' && c <= '9')) id = Number(name);
    else {
      const path = index === 0 ? '/etc/passwd' : '/etc/group';
      let bytes: Uint8Array;
      try { bytes = await readFuseFile(context.fs, path, { signal: context.signal, maxBytes: 1_048_576 }); }
      catch (error) {
        context.signal.throwIfAborted();
        if (error instanceof FsError && error.code === 'ENOENT') throw new FdUsageError(`unknown ${index === 0 ? 'user' : 'group'} '${name}'`);
        throw error;
      }
      const entry = new TextDecoder().decode(bytes).split('\n').map(line => line.split(':')).find(fields => fields[0] === name);
      const value = entry?.[2];
      if (!value || ![...value].every(c => c >= '0' && c <= '9')) throw new FdUsageError(`unknown ${index === 0 ? 'user' : 'group'} '${name}'`);
      id = Number(value);
    }
    if (!Number.isInteger(id) || id < 0 || id > 0xffff_ffff) throw new FdUsageError(`invalid owner '${source}'`);
    filters.push({ attribute: index === 0 ? 'uid' : 'gid', id, exclude });
  }
  return (stat, path) => filters.every(({ attribute, id, exclude }) => {
    if (stat[attribute] === undefined) throw new FsError('ENOTSUP', { path, syscall: 'getattr', message: `${attribute} is unavailable` });
    return (stat[attribute] === id) !== exclude;
  });
}
