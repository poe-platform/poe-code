import type { FuseEntry, FuseInode, FuseRevision, FuseStat } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts";
import { ArchiveMetadataMap, type ArchiveMetadataFactory } from "safe-bash-io-engine/commands/archive/metadata";
import type { Entry } from "./format.js";

export interface SourceEntry { readonly path: string; readonly canonical: string; readonly stat: FuseStat; readonly ino: FuseInode; readonly entry: Entry; readonly sourceLink?: string; readonly dump?: string; readonly recursion?: boolean }
export interface ManifestBacking { readonly factory: ArchiveMetadataFactory }
type Store<Value> = Map<string, Value> | ArchiveMetadataMap<Value>;
interface Binding { identity: string; name: string; previous?: string | undefined; next?: string | undefined }
interface Identity { head: string; tail: string }
interface StoredEntry extends Omit<SourceEntry, "stat" | "ino"> { stat: Omit<FuseStat, "revision">; authority: number }

/** Preserve opaque namespace authorities separately from serialized file records. */
export class ManifestStorage implements AsyncIterable<SourceEntry> {
  private readonly authorities: Array<{ ino: FuseInode; revision?: FuseRevision }> = [];
  private readonly inodeIds = new Map<FuseInode, number>();
  private readonly bindings: Store<Binding>;
  private readonly identities: Store<Identity>;
  private readonly records: ArchiveMetadataMap<StoredEntry> | undefined;
  readonly entries: SourceEntry[] = [];
  private count = 0;
  constructor(context: CommandContext, backing?: ManifestBacking) {
    this.bindings = backing ? new ArchiveMetadataMap(backing.factory, context.signal) : new Map();
    this.identities = backing ? new ArchiveMetadataMap(backing.factory, context.signal) : new Map();
    this.records = backing ? new ArchiveMetadataMap(backing.factory, context.signal) : undefined;
  }
  async bind(path: string, node: FuseEntry, entry: Entry, name: string): Promise<void> {
    const old = await this.bindings.get(path);
    if (old) {
      const identity = (await this.identities.get(old.identity))!;
      if (old.previous !== undefined) {
        const previous = (await this.bindings.get(old.previous))!;
        await this.bindings.set(old.previous, { ...previous, next: old.next });
      } else identity.head = old.next!;
      if (old.next !== undefined) {
        const next = (await this.bindings.get(old.next))!;
        await this.bindings.set(old.next, { ...next, previous: old.previous });
      } else identity.tail = old.previous!;
      if (old.next === undefined && old.previous === undefined) await this.identities.delete(old.identity);
      else await this.identities.set(old.identity, identity);
      await this.bindings.delete(path);
    }
    if (node.attr.type !== "file" && node.attr.type !== "symlink") return;
    let id = this.inodeIds.get(node.ino);
    if (id === undefined) { id = this.inodeIds.size; this.inodeIds.set(node.ino, id); }
    const identityKey = String(id);
    const identity = await this.identities.get(identityKey);
    if (identity) {
      const first = (await this.bindings.get(identity.head))!;
      entry.type = "1"; entry.linkname = first.name; entry.size = 0;
      const tail = (await this.bindings.get(identity.tail))!;
      await this.bindings.set(identity.tail, { ...tail, next: path });
      await this.bindings.set(path, { identity: identityKey, name, previous: identity.tail });
      await this.identities.set(identityKey, { head: identity.head, tail: path });
    } else {
      await this.bindings.set(path, { identity: identityKey, name });
      await this.identities.set(identityKey, { head: path, tail: path });
    }
  }
  async append(source: SourceEntry): Promise<void> {
    if (!this.records) { this.entries.push(source); return; }
    const { revision, ...stat } = source.stat;
    const { ino, ...record } = source;
    const authority = this.authorities.length;
    this.authorities.push({ ino, ...(revision === undefined ? {} : { revision }) });
    await this.records.set(String(this.count++), { ...record, stat, authority });
  }
  async *[Symbol.asyncIterator](): AsyncIterator<SourceEntry> {
    if (!this.records) { yield* this.entries; return; }
    for await (const source of this.records.values()) {
      const { authority, ...record } = source;
      const { ino, revision } = this.authorities[authority]!;
      yield { ...record, ino, stat: { ...record.stat, ...(revision === undefined ? {} : { revision }) } };
    }
  }
}
