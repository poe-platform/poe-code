import type { FuseFileSystem, FuseInode, ResolvedFusePath } from '../contracts/fuse.js';
import { FsError } from '../contracts/errors.js';
import { isPathWithin } from '../contracts/virtual-path.js';

/** Borrow a retained directory as the traversal root. The caller owns its
 * lookup lifetime; absolute symlinks keep their backing namespace meaning. */
export function rootFuseFileSystem(core: FuseFileSystem, root: ResolvedFusePath): FuseFileSystem {
  if (root.attr.type !== 'directory') throw new FsError('ENOTDIR');
  const domain = root.boundary ?? core.root;
  const parts: string[] = [];
  let current = root.ino;
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  while (current !== domain) {
    let binding;
    for (let index = root.ancestors.length - 1; index >= 0; index--) {
      const candidate = root.ancestors[index]!;
      if (candidate.ino === current) { binding = candidate; break; }
    }
    if (!binding) throw new FsError('ENOTSUP');
    parts.unshift(decoder.decode(binding.name));
    current = binding.parent;
  }
  const domainPath = '/' + parts.join('/');
  const symlinks = new Set<FuseInode>();
  return {
    ...core,
    root: root.ino,
    // This view cannot express an atomic ancestor guard through writeChild.
    ...(core.writeChild ? { async writeChild() { throw new FsError('ENOTSUP'); } } : {}),
    async lookup(...args) {
      const entry = await core.lookup(...args);
      if (entry.boundary !== undefined && entry.boundary !== domain) return entry;
      if (entry.attr.type === 'symlink') symlinks.add(entry.ino);
      return { ...entry, boundary: root.ino };
    },
    ...(core.create ? { async create(...args: Parameters<NonNullable<FuseFileSystem['create']>>) {
      const entry = await core.create!(...args);
      return entry.boundary !== undefined && entry.boundary !== domain ? entry : { ...entry, boundary: root.ino };
    } } : {}),
    async confirmFollow(proof, options) {
      options?.signal?.throwIfAborted();
      const confirm = core.confirmFollow;
      if (!confirm) return;
      if (domainPath === '/' || proof.root !== root.ino) return confirm.call(core, proof, options);
      const prefix = new TextEncoder().encode(domainPath), child = proof.absolutePrefix;
      const absolutePrefix = new Uint8Array(prefix.length + (child?.length ?? 0));
      absolutePrefix.set(prefix);
      if (child) absolutePrefix.set(child, prefix.length);
      options?.signal?.throwIfAborted();
      return confirm.call(core, { ...proof, confined: true, absolutePrefix }, options);
    },
    async readlink(...args) {
      const target = await core.readlink(...args);
      if (target[0] !== 47 || !symlinks.has(args[0])) return target;
      const absolute = decoder.decode(target);
      if (!isPathWithin(domainPath, absolute)) throw new FsError('EACCES');
      return new TextEncoder().encode(absolute.slice(domainPath === '/' ? 0 : domainPath.length) || '/');
    },
  };
}
