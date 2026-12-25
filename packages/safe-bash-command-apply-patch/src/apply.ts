import { scopeFuseFileSystem, type FuseEntry, type FuseAncestorBinding, type FuseFileHandle, type FuseFileSystem, type FuseStat } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import {
  basename, createOutputOperation, dirname, FsError, readBytes, writeBytes,
  type ByteSource, type CommandContext,
} from "safe-bash-contracts";
import { admitLines } from "./line-admission.js";
import { settings, type ApplyPatchLimits } from "./options.js";
import type { ParsedFile } from "./parser.js";
import { PatchMetadata } from "./metadata.js";
import { parseDocument } from "./stored-parser.js";
import type { StoredText } from "./stored-text.js";
import { storedContents } from "./stored-matcher.js";
import { IndexedDocument, closeDocumentResources } from "safe-bash-diff-engine/document";
import { diagnostic, FileFailure, PatchError, Work } from "./shared.js";

type PatchFile = ParsedFile<StoredText>;

interface Snapshot { readonly path: string; readonly stat: FuseStat; readonly entry: FuseEntry; readonly file: PatchFile; document?: IndexedDocument; }
interface Plan { readonly file: PatchFile; readonly original?: Snapshot; readonly destination?: Snapshot; readonly output?: IndexedDocument; }

class Invocation {
  readonly work: Work;
  private readonly entries = new Map<string, FuseEntry>();
  private ordinal: number | undefined;
  private readonly fs: FuseFileSystem;
  readonly context: CommandContext;
  private inputBytes = 0;
  private readonly documents = new Set<{ close(): Promise<void> }>();

  constructor(context: CommandContext, limits: ApplyPatchLimits) {
    this.fs = scopeFuseFileSystem(context.fs, () => {}, context.signal);
    this.context = { ...context, fs: this.fs };
    this.work = new Work(this.context, limits);
    context.registerCleanup?.(() => this.fs.destroy());
  }

  private async ancestors(path: string): Promise<FuseAncestorBinding[]> {
    const { work } = this;
    await work.charge(1);
    const bindings: FuseAncestorBinding[] = [];
    let outer = this.entries.get("/"), start = 1;
    for (let end = 1; end < path.length; end++) {
      if (work.due) await work.checkpoint();
      work.step();
      if (path[end] !== "/") continue;
      // Charge the retained-path slice and lookup, then the component slice.
      await work.charge(end * 2 + end - start);
      const parent = path.slice(0, end), entry = this.entries.get(parent);
      if (!entry || !outer) throw new PatchError(`missing retained parent: ${parent}`);
      const name = path.slice(start, end);
      const length = await work.utf8(name, work.limits.maxPathBytes);
      await work.charge(length + 1);
      const bytes = new Uint8Array(length);
      await work.encodeInto(name, bytes, 0);
      bindings.push({ parent: outer.ino, name: bytes, ino: entry.ino });
      outer = entry;
      start = end + 1;
    }
    await work.checkpoint();
    return bindings;
  }

  private async input(): Promise<IndexedDocument> {
    const { context, work } = this;
    work.check();
    if (context.args.length > 1) throw new PatchError("expected stdin or one literal patch argument", 2);
    const document = new IndexedDocument(work);
    this.documents.add(document);
    async function* source(this: Invocation): ByteSource {
      if (context.args.length === 1) {
        const text = context.args[0]!;
        const bytes = await work.utf8(text, work.limits.maxPatchBytes, 2);
        context.inputBudget?.check(this.inputBytes += bytes);
        const encoder = new TextEncoder();
        for (let offset = 0; offset < text.length;) {
          let end = Math.min(text.length, offset + 4096);
          const unit = text.charCodeAt(end - 1);
          if (end < text.length && unit >= 0xd800 && unit <= 0xdbff) end--;
          yield encoder.encode(text.slice(offset, end));
          offset = end;
        }
      } else {
        let bytes = 0;
        for await (const chunk of readBytes(context.stdin, context.signal)) {
          work.count("maxInputChunks", 1);
          if (chunk.byteLength > work.limits.maxPatchBytes - bytes) throw new PatchError("maxPatchBytes limit exceeded");
          context.inputBudget?.check(this.inputBytes += chunk.byteLength);
          bytes += chunk.byteLength;
          yield chunk;
        }
      }
    }
    await document.load(admitLines(source.call(this), work, true));
    if (!context.args.length && !document.size) throw new PatchError("expected stdin or one literal patch argument", 2);
    return document;
  }

  private async inspect(path: string, cached: boolean, expected?: FuseStat["revision"]): Promise<FuseStat | undefined> {
    const parts = path.split("/").filter(Boolean);
    let current = "/";
    let parent: FuseEntry | undefined;
    for (let index = -1; index < parts.length; index++) {
      await this.work.charge(1);
      if (index >= 0) current = current === "/" ? current + parts[index]! : current + "/" + parts[index]!;
      let entry = cached ? this.entries.get(current) : undefined;
      if (!entry) {
        try {
          entry = await this.work.fs(current, () => index < 0
            ? this.fs.getattr(this.fs.root, undefined, { signal: this.context.signal }).then(attr => ({ ino: this.fs.root, attr }))
            : this.fs.lookup(parent!.ino, new TextEncoder().encode(parts[index]!), { signal: this.context.signal }));
        } catch (error) {
          if (!(error instanceof FileFailure && error.error.code === "ENOENT")) throw error;
          return undefined;
        }
        if (!this.entries.has(current)) this.entries.set(current, entry!);
      }
      const stat = entry!.attr;
      if (stat.type === "symlink") throw new PatchError(`symlink paths are unsupported: ${current}`);
      if (index < parts.length - 1 && stat.type !== "directory") throw new PatchError(`not a directory: ${current}`);
      parent = entry;
    }
    return expected ? this.work.fs(path, () => this.fs.getattr(parent!.ino, undefined, { expected, signal: this.context.signal }).catch(error => {
      this.context.signal.throwIfAborted();
      if (error instanceof FsError && error.code === "EAGAIN") throw new PatchError(`target changed since preflight: ${path}`);
      throw error;
    })) : parent!.attr;
  }

  private async writable(path: string): Promise<void> {
    let target = path;
    while (!this.entries.has(target)) {
      await this.work.charge(1);
      const parent = dirname(target);
      if (parent === target) throw new PatchError("missing VFS root");
      target = parent;
    }
    const entry = this.entries.get(target)!;
    if (!this.fs.access) {
      if (entry.attr.permissions === true) throw new FsError("ENOTSUP");
      return;
    }
    try { await this.work.fs(target, () => this.fs.access!(entry.ino, 2, { signal: this.context.signal })); }
    catch (error) {
      if (error instanceof FileFailure && (error.error.code === "ENOTSUP" || error.error.code === "EOPNOTSUPP") && entry.attr.permissions !== true) return;
      throw error;
    }
  }

  private async *source(snapshot: Snapshot): ByteSource {
    const { path, stat: expected, entry } = snapshot;
    const { work, context, fs } = this;
    const maximum = Math.min(work.limits.maxFileBytes, work.remaining("maxReadBytes"), (context.inputBudget?.maxBytes ?? Infinity) - this.inputBytes);
    let handle: FuseFileHandle | undefined;
    const same = (actual: FuseStat) => actual.type === "file"
      && actual.size === expected.size && actual.mode === expected.mode
      && actual.mtimeNs === expected.mtimeNs && actual.ctimeNs === expected.ctimeNs;
    try {
      await work.fs(path, async () => { handle = await fs.open(entry.ino, { access: "read", signal: context.signal }); });
      const stat = await work.fs(path, () => fs.getattr(entry.ino, handle!, { expected: expected.revision!, signal: context.signal }).catch(error => {
        context.signal.throwIfAborted();
        if (error instanceof FsError && error.code === "EAGAIN") throw new PatchError(`target changed since preflight: ${path}`);
        throw error;
      }));
      if (!same(stat)) throw new PatchError(`target changed since preflight: ${path}`);
      if (maximum < 0 || maximum !== Infinity && stat.size > BigInt(Math.floor(maximum))) throw new PatchError("target read byte limit exceeded");
      let position = 0n;
      while (position < stat.size) {
        const length = Number(stat.size - position > 16384n ? 16384n : stat.size - position);
        const bytes = await work.fs(path, () => fs.read(entry.ino, handle!, position, length, { signal: context.signal }));
        if (!bytes.length || bytes.length > length) throw new PatchError(`target changed while reading: ${path}`);
        context.inputBudget?.check(this.inputBytes += bytes.length);
        work.count("maxReadBytes", bytes.length);
        position += BigInt(bytes.length);
        yield await work.copy(bytes);
      }
      if (!same(await work.fs(path, () => fs.getattr(entry.ino, handle!, { expected: expected.revision!, signal: context.signal }).catch(error => {
        context.signal.throwIfAborted();
        if (error instanceof FsError && error.code === "EAGAIN") throw new PatchError(`target changed while reading: ${path}`);
        throw error;
      })))) throw new PatchError(`target changed while reading: ${path}`);
    } finally { if (handle !== undefined) await fs.release(entry.ino, handle); }
  }

  private async equal(left: IndexedDocument, right: IndexedDocument): Promise<boolean> {
    if (left === right) return true;
    if (left.size !== right.size) return false;
    for (let position = 0; position < left.size; position += 16384) {
      const length = Math.min(16384, left.size - position);
      if (!await this.work.equal(await left.data.read(8 + position, length), await right.data.read(8 + position, length))) return false;
    }
    return true;
  }

  private async prepare(files: readonly PatchFile[]): Promise<Plan[]> {
    const snapshots: Snapshot[] = [];
    const byPath = new Map<string, Snapshot>();
    for (const file of files) {
      for (const path of new Set([file.path, ...(file.destination ? [file.destination] : [])])) {
        const stat = await this.inspect(path, true);
        if (stat && stat.type !== "file") throw new PatchError(`target is not a regular file: ${file.label}`);
        if (!stat && path === file.path && file.kind !== "add") throw new PatchError(`missing target: ${file.label}`);
        if (stat) {
          if (stat.size < 0n || this.work.limits.maxFileBytes !== Infinity && stat.size > BigInt(this.work.limits.maxFileBytes)) throw new PatchError("target size limit exceeded or invalid size");
          if (stat.revision === undefined) throw new PatchError("target requires conditional mutation revisions");
          const snapshot = { path, stat, entry: this.entries.get(path)!, file };
          snapshots.push(snapshot);
          byPath.set(path, snapshot);
        }
      }
    }
    {
      // At most two inodes per file already admitted by maxFiles; retain only
      // their existing values, and charge each lookup/insertion before growing.
      const seen = new Set<FuseEntry["ino"]>();
      for (const snapshot of snapshots) {
        await this.work.charge(1);
        if (seen.has(snapshot.entry.ino)) throw new PatchError("patch operations refer to the same backing entry");
        seen.add(snapshot.entry.ino);
      }
    }
    for (const file of files) {
      for (const path of [file.path, file.destination]) {
        if (!path) continue;
        let directory = dirname(path);
        while (!this.entries.has(directory)) directory = dirname(directory);
        const parent = this.entries.get(directory)!;
        if (file.kind !== "delete" && (!this.fs.publish || parent.attr.atomicPublication !== true
          || byPath.has(path) && (!file.destination || path === file.destination) && parent.attr.preserveIdentityPublication !== true)) {
          throw new PatchError("filesystem does not support atomic conditional patch mutations");
        }
        if ((file.kind === "delete" || file.destination) && !this.fs.unlink) throw new PatchError("filesystem does not support conditional patch removal");
      }
      await this.writable(file.kind === "delete" || file.destination ? dirname(file.path) : file.path);
      if (file.destination) await this.writable(file.destination);
    }
    for (const snapshot of snapshots) {
      const document = new IndexedDocument(this.work);
      this.documents.add(document);
      await this.work.fs(snapshot.path, async () => {
        const file = snapshot.file;
        if (snapshot.path === file.path && (file.kind === "add" || file.kind === "update" && file.hunks.length > 0)) {
          const source = this.source(snapshot);
          await document.load(file.kind === "update" ? admitLines(source, this.work, false) : source, "universal");
          if (file.kind === "update") this.work.count("maxLines", document.length);
          return;
        }
        // Deletes, pure moves and overwritten destinations need only the original bytes.
        for await (const bytes of this.source(snapshot)) {
          await document.data.append(bytes);
          document.size += bytes.length;
          this.work.step(bytes.length);
          await this.work.checkpoint();
        }
      });
      snapshot.document = document;
    }
    const plans: Plan[] = [];
    for (const file of files) {
      const original = byPath.get(file.path);
      const output = await this.work.fs(file.path, () => storedContents(file, original?.document, this.work));
      if (output) this.documents.add(output);
      const destination = file.destination ? byPath.get(file.destination) : undefined;
      plans.push({ file, ...(original ? { original } : {}), ...(destination ? { destination } : {}), ...(output ? { output } : {}) });
    }
    return plans;
  }

  private async unchanged(snapshot: Snapshot): Promise<void> {
    const stat = await this.inspect(snapshot.path, false, snapshot.stat.revision);
    const before = snapshot.stat;
    if (!stat || stat.type !== "file" || stat.size !== before.size || stat.mode !== before.mode
      || stat.mtimeNs !== before.mtimeNs || stat.ctimeNs !== before.ctimeNs) {
      throw new PatchError(`target changed since preflight: ${snapshot.path}`);
    }
    let position = 0;
    for await (const bytes of this.source(snapshot)) {
      const before = await snapshot.document!.data.read(8 + position, bytes.length);
      if (!await this.work.equal(bytes, before)) throw new PatchError(`target bytes changed since preflight: ${snapshot.path}`);
      position += bytes.length;
    }
  }

  private async parents(path: string): Promise<FuseEntry> {
    const parts = dirname(path).split("/").filter(Boolean);
    let current = "";
    for (const part of parts) {
      current += "/" + part;
      let entry = this.entries.get(current);
      if (!entry) {
        const parent = this.entries.get(dirname(current));
        if (!parent || !this.fs.mkdir) throw new PatchError(`parent creation unavailable: ${current}`);
        entry = await this.work.fs(current, async () => this.fs.mkdir!(parent.ino, new TextEncoder().encode(part), 0o777,
          { signal: this.context.signal, ancestors: await this.ancestors(current) }));
        this.entries.set(current, entry);
      }
      if (entry.attr.type !== "directory") throw new PatchError(`parent is not a directory: ${current}`);
    }
    return this.entries.get(dirname(path))!;
  }

  private async write(path: string, output: IndexedDocument, parent: FuseEntry, expected: FuseStat | undefined): Promise<FuseEntry> {
    if (!this.fs.publish || parent.attr.atomicPublication !== true || expected && parent.attr.preserveIdentityPublication !== true)
      throw new PatchError("filesystem does not support atomic conditional patch mutations");
    return this.work.fs(path, async () => this.fs.publish!(parent.ino, new TextEncoder().encode(basename(path)), output.range(0, output.size), {
      expected: expected?.revision ?? null, ancestors: await this.ancestors(path), signal: this.context.signal,
      ...(expected ? { preserveIdentity: true, ...(expected.mode === undefined ? {} : { mode: expected.mode & 0o7777 }), atimeNs: expected.atimeNs } : {}),
    }));
  }

  private async remove(snapshot: Snapshot): Promise<void> {
    const { path, stat } = snapshot;
    const parent = this.entries.get(dirname(path));
    if (!parent || !this.fs.unlink || stat.revision === undefined) throw new PatchError(`conditional removal unavailable: ${path}`);
    await this.work.fs(path, async () => this.fs.unlink!(parent.ino, new TextEncoder().encode(basename(path)),
      { expected: stat.revision!, ancestors: await this.ancestors(path), signal: this.context.signal }));
  }

  private async publish(plans: readonly Plan[], offset: number): Promise<void> {
    for (let index = 0; index < plans.length; index++) {
      this.ordinal = offset + index + 1;
      const { file, original, destination, output } = plans[index]!;
      if (original) await this.unchanged(original);
      else if (await this.inspect(file.path, false)) throw new PatchError(`new target appeared: ${file.path}`);
      if (file.kind === "delete") {
        await this.remove(original!);
      } else if (file.destination) {
        if (destination) await this.unchanged(destination);
        else if (await this.inspect(file.destination, false)) throw new PatchError(`Move destination appeared: ${file.destination}`);
        const parent = await this.parents(file.destination);
        const entry = await this.write(file.destination, output!, parent, destination?.stat);
        if (file.destination === file.path) {
          await this.remove({ path: file.path, stat: entry.attr, entry, file });
        } else {
          await this.unchanged(original!);
          await this.remove(original!);
        }
      } else if (!original || !await this.equal(original.document!, output!)) {
        const parent = await this.parents(file.path);
        await this.write(file.path, output!, parent, original?.stat);
      }
      // No later plan reads these snapshots. Overlapping paths are preflighted again.
      for (const document of [original?.document, destination?.document, output]) {
        if (!document || !this.documents.has(document)) continue;
        try {
          await document.close();
          this.documents.delete(document);
        } catch {
          // close() caches the rejection. Leave it for final cleanup to report.
        }
      }
    }
  }

  async run(): Promise<{ exitCode: number }> {
    const { context, work } = this;
    work.check();
    context.registerCleanup?.(work.close);
    const summary = new PagedStorage(context, undefined, work.documentCache);
    this.documents.add(summary);
    let summaryBytes = 0;
    try {
      try {
        const input = await this.input();
        const metadata = new PatchMetadata(input, work);
        this.documents.add(metadata);
        const files = await parseDocument(input, work, metadata);
        const header = "Success. Updated the following files:\n";
        const summaryLine = (file: PatchFile) => `${file.kind === "add" ? "A" : file.kind === "delete" ? "D" : "M"} ${file.destinationLabel ?? file.label}\n`;
        summaryBytes = header.length;
        for (const file of files) summaryBytes += await work.utf8(summaryLine(file), work.limits.maxOutputBytes - summaryBytes);
        if (summaryBytes > work.limits.maxOutputBytes) throw new PatchError("maxOutputBytes limit exceeded");
        await work.charge(summaryBytes * 2);
        const encoder = new TextEncoder();
        const stage = async (text: string) => {
          for (let offset = 0; offset < text.length;) {
            let end = Math.min(text.length, offset + 4096);
            const unit = text.charCodeAt(end - 1);
            if (end < text.length && unit >= 0xd800 && unit <= 0xdbff) end--;
            await summary.append(encoder.encode(text.slice(offset, end)));
            offset = end;
          }
        };
        await stage(header);
        for (const kind of ["add", "update", "delete"] as const) {
          for (const file of files) {
            await work.charge(1);
            if (file.kind === kind) await stage(summaryLine(file));
          }
        }
        await work.checkpoint();
        // Preflight independent operations together, then refresh after each
        // overlapping group so later edits see the earlier published contents.
        let start = 0;
        while (start < files.length) {
          const paths: string[] = [];
          let end = start;
          for (; end < files.length; end++) {
            const file = files[end]!;
            const next = [file.path, ...(file.destination ? [file.destination] : [])];
            let overlaps = false;
            for (const path of next) for (const previous of paths) {
              await work.charge(path.length + previous.length + 1);
              if (path === previous || path.startsWith(previous + "/") || previous.startsWith(path + "/")) overlaps = true;
            }
            if (overlaps) break;
            paths.push(...next);
          }
          this.entries.clear();
          if (start) this.ordinal = start + 1;
          await this.publish(await this.prepare(files.slice(start, end)), start);
          start = end;
        }
        work.check();
      } catch (error) {
        context.signal.throwIfAborted();
        if (!(error instanceof PatchError) && !(error instanceof FileFailure)) throw error;
        await writeBytes(context.stderr, diagnostic(error, work.limits.maxDiagnosticBytes, this.ordinal), context.signal);
        return { exitCode: error instanceof PatchError ? error.status : 1 };
      }
      const operation = createOutputOperation(context, context.stdout);
      try {
        for (let offset = 0; offset < summaryBytes; offset += 16 * 1024) {
          await writeBytes(operation.output, await summary.read(8 + offset, Math.min(16384, summaryBytes - offset)), operation.signal);
        }
      } finally { await operation.close(); }
      return { exitCode: 0 };
    } finally {
      try { await closeDocumentResources([...this.documents]); }
      finally { work.close(); await this.fs.destroy(); }
    }
  }
}

export function execute(context: CommandContext, limits: ApplyPatchLimits): Promise<{ exitCode: number }> {
  const profile = (context.capabilities?.commandLimits as { applyPatch?: Partial<ApplyPatchLimits> } | undefined)?.applyPatch;
  const effective = { ...limits };
  if (profile) {
    settings({ limits: profile });
    for (const key of Object.keys(profile) as (keyof ApplyPatchLimits)[]) effective[key] = Math.min(effective[key], profile[key]!);
  }
  return new Invocation(context, effective).run();
}
