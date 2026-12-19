import type { FuseLock } from '../../contracts/fuse.js';
import { FsError } from '../../contracts/errors.js';
import type { MemoryLedger } from './ledger.js';

type HeldLock = FuseLock & { readonly owner: object };
const overlaps = (a: FuseLock, b: FuseLock): boolean =>
  (a.end === null || b.start < a.end) && (b.end === null || a.start < b.end);

/** Shared by every view of one memory store; paths and guest inode numbers are irrelevant. */
export class MemoryFileLocks {
  readonly #nodes = new WeakMap<object, HeldLock[]>();
  constructor(private readonly ledger: MemoryLedger) {}

  get(node: object, owner: object, lock: FuseLock): FuseLock | undefined {
    const conflict = this.#nodes.get(node)?.find(held => held.owner !== owner && overlaps(held, lock)
      && (held.type === 'write' || lock.type === 'write'));
    return conflict && { type: conflict.type, start: conflict.start, end: conflict.end };
  }

  set(node: object, owner: object, lock: FuseLock): boolean {
    if (lock.type !== 'unlock' && this.get(node, owner, lock)) throw new FsError('EAGAIN', { syscall: 'setlk' });
    const previous = this.#nodes.get(node) ?? [];
    const next: HeldLock[] = [];
    const others: HeldLock[] = [];
    for (const held of previous) {
      if (held.owner !== owner) { others.push(held); continue; }
      if (!overlaps(held, lock)) { next.push(held); continue; }
      if (held.start < lock.start) next.push({ ...held, end: lock.start });
      if (lock.end !== null && (held.end === null || held.end > lock.end)) next.push({ ...held, start: lock.end });
    }
    if (lock.type !== 'unlock') next.push({ ...lock, owner });
    next.sort((a, b) => a.start < b.start ? -1 : a.start > b.start ? 1 : 0);
    const merged: HeldLock[] = [];
    for (const held of next) {
      const other = merged.at(-1);
      if (!other || other.type !== held.type || other.end !== null && other.end < held.start) merged.push(held);
      else {
        merged[merged.length - 1] = { ...other, end: other.end === null || held.end === null ? null : other.end > held.end ? other.end : held.end };
      }
    }
    const retained = merged.length > 0;
    for (const other of others) merged.push(other);
    const growth = merged.length - previous.length;
    if (growth > 0) this.ledger.reserve(0, growth, 'setlk', '');
    if (growth < 0) this.ledger.release(0, -growth);
    if (merged.length) this.#nodes.set(node, merged);
    else this.#nodes.delete(node);
    return retained;
  }

  release(node: object, owner: object): void {
    const previous = this.#nodes.get(node);
    if (!previous) return;
    const next = previous.filter(held => held.owner !== owner);
    this.ledger.release(0, previous.length - next.length);
    if (next.length) this.#nodes.set(node, next);
    else this.#nodes.delete(node);
  }
}
