import type { FuseStat } from '@poe-platform/safe-fs/contracts';
import { FsError } from '@poe-platform/safe-fs/contracts/errors';
import { encodeFileMetadata } from './files.js';

/** Capture one native observation without reading private authority tokens or
 * converting exact sizes and timestamps into JavaScript numbers. */
export function admitCanonicalMetadata(input: FuseStat, syscall: 'stat' | 'lstat'): FuseStat {
 const { type, size, mode, uid, gid, allocatedBytes, nlink, atimeNs, mtimeNs, ctimeNs } = input;
 const observed = { type, size, mode, uid, gid, allocatedBytes, nlink, atimeNs, mtimeNs, ctimeNs };
 try { encodeFileMetadata(observed); }
 catch { throw new FsError('EIO', { syscall }); }
 return observed;
}
