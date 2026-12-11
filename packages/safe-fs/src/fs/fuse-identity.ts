import { FsError } from "../contracts/errors.js";
import type { FsOptions } from "../contracts/filesystem.js";
import type { FuseFileSystem, FuseInode } from "../contracts/fuse.js";
import { budgetKey } from "../platform/transport-budget.js";

interface Identity {
  readonly domain: object;
  readonly node: object | string;
  /** Storage is owned independently of caller-supplied transports. */
  readonly isolated?: true;
}
/** Host-only metadata selection; ordinary getattr still follows the live view. */
export const fuseGetattrBacking = Symbol("fuseGetattrBacking");
export type FuseBackings = Map<FuseFileSystem, { readonly core: FuseFileSystem; readonly ino: FuseInode }>;
export interface FuseIdentityOptions extends FsOptions {
  /** Filled during identity resolution; sides stay owned by the retained lookup. */
  readonly [fuseGetattrBacking]?: FuseBackings;
}

type Resolver = (ino: FuseInode, options: FsOptions) => Identity | undefined | Promise<Identity | undefined>;
const identities = new WeakMap<FuseFileSystem, Resolver>();

/** Private ownership proof; never expose it in metadata or across a worker. */
export async function resolveFuseIdentity(fs: FuseFileSystem, ino: FuseInode, options: FsOptions): Promise<Identity | undefined> {
  options.signal?.throwIfAborted();
  const resolve = identities.get(fs);
  if (!resolve) {
    const getattr = fs.getattr; options.signal?.throwIfAborted();
    const controls = { ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(options.pathLimits === undefined ? {} : { pathLimits: options.pathLimits }),
      ...(options.removal === undefined ? {} : { removal: options.removal }), [budgetKey]: Reflect.get(options, budgetKey) };
    await getattr.call(fs, ino, undefined, controls); return undefined;
  }
  const identity = await resolve(ino, options);
  options.signal?.throwIfAborted();
  return identity;
}

/** Compare live inode references in their owning views; undefined means no proof. */
export async function compareFuseInodes(left: FuseFileSystem, ino: FuseInode, right: FuseFileSystem, other: FuseInode, options: FsOptions): Promise<boolean | undefined> {
  options.signal?.throwIfAborted();
  const compare = left === right ? left.sameInode : undefined;
  options.signal?.throwIfAborted();
  if (compare) {
    const result = await compare.call(left, ino, other, options);
    options.signal?.throwIfAborted();
    if (result !== undefined && typeof result !== "boolean") throw new FsError("EIO");
    return result;
  }
  const first = await resolveFuseIdentity(left, ino, options), second = await resolveFuseIdentity(right, other, options);
  options.signal?.throwIfAborted();
  if (left === right && ino === other) return true;
  if (!first || !second) return undefined;
  return first.domain === second.domain ? first.node === second.node : first.isolated && second.isolated ? false : undefined;
}

/**
 * Register a trusted host adapter's live storage identity and sameInode method.
 * The resolver must validate the retained inode and return stable private domain
 * and node tokens. Never derive proof from paths or caller-supplied metadata.
 * Use isolated only for independently owned storage. Distinct domains prove
 * separation only when both providers own their storage independently.
 */
export function registerFuseIdentity(fs: FuseFileSystem, resolve: Resolver): void {
  identities.set(fs, resolve);
  fs.sameInode = async (ino, other, options = {}) => {
    options.signal?.throwIfAborted();
    const first = await resolve(ino, options);
    options.signal?.throwIfAborted();
    const second = await resolve(other, options);
    options.signal?.throwIfAborted();
    if (ino === other) return true;
    if (!first || !second) return undefined;
    return first.domain === second.domain ? first.node === second.node : first.isolated && second.isolated ? false : undefined;
  };
}
