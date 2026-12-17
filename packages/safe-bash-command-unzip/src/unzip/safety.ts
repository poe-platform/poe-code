import { resolveFusePath, readlinkFusePath, type FuseEntry, type FuseAttributes, type FusePublicationBackup, type FuseAncestorBinding } from "@poe-code/safe-fs/runtime-core";
import { dirname,isPathWithin,readBytes,resolvePath,type ByteSource,type CommandContext } from "safe-bash-contracts";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output";
import { checkPath,display,fail,type ArchiveLimits } from "safe-bash-io-engine/commands/archive/internal";

export class Extraction {
  inputVolumes: readonly { path: string; stat: FuseEntry }[] = [];
  private readonly pending = new Set<Promise<unknown>>();
  private readonly publications = new Set<Promise<void>>();
  private readonly readers = new Set<() => Promise<void>>();
  private closed = false;
  private work = 0;
  private readonly references = new Map<FuseEntry, () => Promise<void>>();
  private readonly retained = new Set<FuseEntry>();
  private closing: Promise<void> | undefined;
  constructor(readonly context: CommandContext, readonly limits: ArchiveLimits) {}
  async operation<Value>(action: () => Promise<Value>): Promise<Value> {
    this.context.signal.throwIfAborted();
    if (this.closed) fail("extraction is closed");
    if (++this.work > this.limits.maxPatternSteps) fail("filesystem work limit exceeded");
    const pending = Promise.resolve().then(() => { this.context.signal.throwIfAborted(); return action(); });
    this.pending.add(pending);
    try { const value = await pending; this.context.signal.throwIfAborted(); return value; }
    finally { this.pending.delete(pending); }
  }
  close(): Promise<void> {
    this.closed = true;
    return this.closing ??= Promise.resolve().then(async () => {
      while (this.pending.size) await Promise.allSettled([...this.pending]);
      while (this.publications.size) await Promise.allSettled([...this.publications]);
      const readers = await Promise.allSettled([...this.readers].map(close => close()));
      const references = await Promise.allSettled([...this.references.values()].map(close => close()));
      this.references.clear();
      this.retained.clear();
      const errors = [...readers, ...references].filter(result => result.status === "rejected").map(result => result.reason);
      if (errors.length === 1) throw errors[0];
      if (errors.length) throw new AggregateError(errors, "unzip cleanup failed");
    });
  }
  retain(entry: FuseEntry): void { this.retained.add(entry); }
  async release(): Promise<void> {
    if (this.closing) return this.closing;
    const pending: Promise<void>[] = [];
    for (const [entry, forget] of this.references) {
      if (this.retained.has(entry)) continue;
      this.references.delete(entry);
      const retirement = Promise.resolve().then(forget);
      this.pending.add(retirement);
      pending.push(retirement);
    }
    const settled = await Promise.allSettled(pending);
    for (const retirement of pending) this.pending.delete(retirement);
    const errors = settled.filter(result => result.status === "rejected").map(result => result.reason);
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, "unzip cleanup failed");
  }
  source(source: ByteSource): ByteSource {
    return { [Symbol.asyncIterator]: () => {
      const state: { iterator?: AsyncIterator<Uint8Array> } = {};
      let closing: Promise<void> | undefined;
      const close = () => closing ??= (async () => {
        try { await state.iterator?.return?.(); }
        finally { this.readers.delete(close); }
      })();
      this.readers.add(close);
      this.context.signal.throwIfAborted();
      state.iterator = source[Symbol.asyncIterator]();
      return {
        next: () => this.operation(async () => {
          const result = await state.iterator!.next();
          if (result.done) this.readers.delete(close);
          return result;
        }),
        async return() { await close(); return { done: true as const, value: undefined }; },
      };
    } };
  }
  async stat(path: string, followFinal = false): Promise<FuseEntry | undefined> {
    try { return await this.operation(async () => {
      const entry = await resolveFusePath(this.context.fs, path, { signal: this.context.signal, followFinal });
      this.references.set(entry, entry.forget);
      return entry;
    }); }
    catch (error) {
      this.context.signal.throwIfAborted();
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return undefined;
      throw error;
    }
  }
  async directory(raw: string, create: boolean, ancestors: FuseAncestorBinding[] = []): Promise<string> {
    checkPath(raw, this.limits);
    let current = "/";
    const { fs, signal } = this.context;
    let parent = fs.root;
    if ((await this.operation(() => fs.getattr(parent, undefined, { signal }))).type !== "directory") fail("extraction root is not a directory");
    for (const component of raw.split("/").filter(Boolean)) {
      if (component === ".") continue;
      if (component === "..") { ancestors.pop(); parent = ancestors.at(-1)?.ino ?? fs.root; current = dirname(current); continue; }
      current = resolvePath(current, component);
      const name = new TextEncoder().encode(component);
      const node = await this.operation(async () => {
        let entry;
        try { entry = await fs.lookup(parent, name, { signal }); }
        catch (error) {
          if (!create || !(typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT")) throw error;
          if (!fs.mkdir) fail("extraction requires atomic directory creation");
          entry = await fs.mkdir(parent, name, 0o755, { signal, expected: null, ancestors });
        }
        const ino = entry.ino;
        this.references.set(entry, () => fs.forget(ino, 1));
        return entry;
      });
      if (node.attr.type !== "directory") fail(`unsafe non-directory or symlink ancestor: ${display(current)}`);
      ancestors.push({ parent, name, ino: node.ino });
      parent = node.ino;
    }
    return current;
  }
  async createDirectory(path: string, parent: FuseEntry): Promise<FuseEntry> {
    const { fs, signal } = this.context;
    const ancestors: FuseAncestorBinding[] = [];
    await this.directory(dirname(path), false, ancestors);
    if ((ancestors.at(-1)?.ino ?? fs.root) !== parent.ino) fail("extraction parent changed before creation");
    if (!fs.mkdir) fail("extraction requires atomic directory creation");
    return this.operation(async () => {
      const entry = await fs.mkdir!(parent.ino, new TextEncoder().encode(path.slice(path.lastIndexOf("/") + 1)), 0o755, { signal, expected: null, ancestors });
      this.references.set(entry, () => fs.forget(entry.ino, 1));
      return entry;
    });
  }
  async parents(root: string, path: string, create: boolean): Promise<void> {
    if (!isPathWithin(root, path)) fail("extraction path escapes root");
    await this.directory(dirname(path), create);
  }
  member(root: string, name: string): string {
    checkPath(name, this.limits);
    if (name.startsWith("/") || name.split("/").includes("..")) fail(`unsafe archive member: ${display(name)}`);
    const path = resolvePath(root, name);
    checkPath(path, this.limits);
    if (!isPathWithin(root, path)) fail("extraction path escapes root");
    return path;
  }
  async target(root: string, path: string, target: string): Promise<void> {
    checkPath(target, this.limits);
    if (target.startsWith("/")) fail("symlink target escapes extraction root");
    let current = dirname(path);
    const components = (value: string): string[] => {
      checkPath(value, this.limits);
      let descended = false;
      const result = value.split("/");
      for (const component of result) {
        if (component === ".." && descended) fail("unsafe non-leading parent in symlink target");
        if (component && component !== "." && component !== "..") descended = true;
      }
      return result;
    };
    let pending = components(target);
    let links = 0;
    let steps = 0;
    while (pending.length) {
      if (++steps > this.limits.maxDepth * 41) fail("symlink target resolution limit exceeded");
      const component = pending.shift()!;
      if (!component || component === ".") continue;
      if (component === "..") {
        if (current === root) fail("symlink target escapes extraction root");
        current = dirname(current); continue;
      }
      const candidate = resolvePath(current, component);
      checkPath(candidate, this.limits);
      if (!isPathWithin(root, candidate)) fail("symlink target escapes extraction root");
      const stat = await this.stat(candidate);
      if (stat?.attr.type === "symlink") {
        if (++links > 40 || !this.context.fs.readlink) fail("symlink target chain cannot be safely resolved");
        const link = await this.operation(() => readlinkFusePath(this.context.fs, candidate, { signal: this.context.signal }));
        if (link.startsWith("/")) fail("absolute symlink target chain is unsafe");
        pending = [...components(link), ...pending];
        if (pending.length > this.limits.maxDepth * 41) fail("symlink target resolution limit exceeded");
      } else current = candidate;
    }
  }
  async destination(path: string, archivePath: string, archiveStat: FuseEntry): Promise<FuseEntry | undefined> {
    const stat = await this.stat(path);
    if (path === archivePath || (stat && stat.ino === archiveStat.ino)) fail("entry would overwrite input archive");
    if (this.inputVolumes.some(volume => path === volume.path || stat && stat.ino === volume.stat.ino)) fail("entry would overwrite input archive volume");
    if (stat && stat.attr.type !== "file") fail(`unsafe non-regular destination: ${display(path)}`);
    return stat;
  }
  async metadata(root: string, path: string, identity: FuseEntry, parent: FuseEntry, attributes: FuseAttributes): Promise<void> {
    const { fs, signal } = this.context;
    if (!isPathWithin(root, path)) fail("extraction path escapes root");
    const ancestors: FuseAncestorBinding[] = [];
    await this.directory(path, false, ancestors);
    if ((ancestors.at(-1)?.ino ?? fs.root) !== identity.ino || (ancestors.at(-1)?.parent ?? fs.root) !== parent.ino) fail("extraction directory changed before metadata restoration");
    if (!fs.setattr) fail("extraction requires atomic directory metadata");
    await this.operation(async () => {
      const current = await fs.getattr(identity.ino, undefined, { signal });
      if (!current.revision) fail("extraction requires directory revision");
      await fs.setattr!(identity.ino, attributes, undefined, { signal, expected: current.revision, ancestors });
    });
  }
  publish(root: string, path: string, chunks: ByteSource | readonly Uint8Array[], expected: FuseEntry | undefined, parent: FuseEntry, attributes: FuseAttributes, target?: string, backup?: "replace" | "number"): Promise<void> {
    const publication = this.stage(root, path, chunks, expected, parent, attributes, target, backup);
    this.publications.add(publication);
    return publication.finally(() => { this.publications.delete(publication); });
  }
  private async stage(root: string, path: string, chunks: ByteSource | readonly Uint8Array[], expected: FuseEntry | undefined, parent: FuseEntry, attributes: FuseAttributes, target: string | undefined, backup: "replace" | "number" | undefined): Promise<void> {
    const { fs, signal } = this.context;
    if (expected && !expected.attr.revision) fail("extraction requires destination revision");
    if (!isPathWithin(root, path)) fail("extraction path escapes root");
    const ancestors: FuseAncestorBinding[] = [];
    await this.directory(dirname(path), false, ancestors);
    if ((ancestors.at(-1)?.ino ?? fs.root) !== parent.ino) fail("extraction parent changed before publication");
    const source: ByteSource = Symbol.asyncIterator in chunks ? chunks as ByteSource : (async function* () { yield* chunks as readonly Uint8Array[]; })();
    const context = this.context;
    const owned = this.source(source);
    const charged = async function* () {
      for await (const bytes of readBytes(owned, signal)) {
        await writeFileOutput(context, bytes, async () => {});
        yield bytes;
      }
    };
    const name = new TextEncoder().encode(path.slice(path.lastIndexOf("/") + 1));
    let saved: FusePublicationBackup | undefined;
    if (backup && expected) {
      for (let ordinal = 0; ordinal <= 99999; ordinal++) {
        const backupPath = `${path}~${ordinal || ""}`;
        checkPath(backupPath, this.limits);
        const prior = await this.stat(backupPath);
        if (backup === "number" && prior) continue;
        if (prior && prior.attr.type !== "file") fail("unsafe non-regular backup destination");
        if (this.inputVolumes.some(volume => backupPath === volume.path || prior?.ino === volume.stat.ino)) fail("backup would overwrite input archive");
        if (prior && !prior.attr.revision) fail("backup requires destination revision");
        saved = { parent: parent.ino, name: new TextEncoder().encode(backupPath.slice(backupPath.lastIndexOf("/") + 1)), expected: prior?.attr.revision ?? null, rename: true, ancestors };
        break;
      }
      if (!saved) fail("backup name limit exceeded");
    }
    if ((attributes.uid !== undefined || attributes.gid !== undefined) && !fs.setattr) fail("ownership restoration requires filesystem metadata support");
    const { uid, gid, ...publicationAttributes } = attributes;
    const settings = { signal, expected: expected?.attr.revision ?? null, ancestors,
      ...(target === undefined ? publicationAttributes : {}),
      ...(saved ? { backup: saved } : {}),
      maxBytes: this.limits.maxEntryBytes,
    };
    await this.operation(async () => {
      let entry;
      if (target === undefined) {
        if (!fs.publish) fail("extraction requires atomic file publication");
        entry = await fs.publish(parent.ino, name, charged(), settings);
      } else {
        if (!fs.publishSymlink) fail("extraction requires atomic symlink publication");
        entry = await fs.publishSymlink(parent.ino, name, new TextEncoder().encode(target), settings);
      }
      try {
        if (uid !== undefined || gid !== undefined) {
          if (!entry.attr.revision) fail("ownership restoration requires published revision");
          await fs.setattr!(entry.ino, {
            ...(uid === undefined ? {} : { uid }),
            ...(gid === undefined ? {} : { gid }),
          }, undefined, { signal, expected: entry.attr.revision, ancestors });
        }
      } finally { await fs.forget(entry.ino, 1); }
    });
  }
}
