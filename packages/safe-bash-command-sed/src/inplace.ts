import { resolveFusePath, resolveFuseParent, type FuseEntry, type FuseInode, type FuseAncestorBinding } from "@poe-code/safe-fs/core";
import { FsError, dirname, relativePath, writeBytes, toByteSource, type ByteSource, type CommandContext } from "safe-bash-contracts";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output";
import { decodeBytes, encodeBytes } from "safe-bash-io-engine/byte-encoding";
import { Budget, bytes, virtualPath } from "safe-bash-io-engine/commands/text-programs/shared";
import { assertPathRequirements, sedRequirements } from "safe-bash-io-engine/commands/search/requirements";

interface Target {
  readonly file: string;
  readonly path: string;
  readonly parent: FuseInode;
  readonly name: Uint8Array;
  readonly original: FuseEntry;
  readonly input: FuseEntry;
  readonly backup: FuseEntry["attr"] | null;
  readonly backupPath: string;
  readonly backupParent: FuseInode;
  readonly backupName: Uint8Array;
  readonly backupAncestors: readonly FuseAncestorBinding[];
  readonly moveBackup: boolean;
  readonly ancestors: readonly FuseAncestorBinding[];
}

export async function prepareInPlace(context: CommandContext, files: readonly string[], suffix: string, followSymlinks = false): Promise<Target[]> {
  const fs = context.fs;
  if (!fs.publish) throw new FsError("ENOTSUP", { message: "in-place editing requires atomic conditional publication" });
  const targets: Target[] = [];
  for (const file of files) {
    const operand = virtualPath(context, file);
    let original: Awaited<ReturnType<typeof resolveFusePath>>;
    let input: FuseEntry;
    try {
      original = await resolveFusePath(fs, operand, { signal: context.signal, followFinal: followSymlinks });
      input = original.attr.type === "symlink" ? await resolveFusePath(fs, operand, { signal: context.signal }) : original;
    } catch (error) {
      context.signal.throwIfAborted();
      if (!(error instanceof FsError) || error.code !== "ENOENT") throw error;
      await writeBytes(context.stderr, bytes(`sed: can't read ${file}: No such file or directory\n`), context.signal);
      continue;
    }
    const binding = original.ancestors.at(-1);
    if (!binding || input.attr.type !== "file") throw new FsError("ENOTSUP", { path: operand, message: "in-place editing requires regular files and directory parents" });
    if (!original.attr.revision || !input.attr.revision || input.attr.mode === undefined) throw new FsError("ENOTSUP", { path: operand, message: "in-place editing requires revision and permission metadata" });
    const path = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(original.canonicalPath.bytes());
    if (!followSymlinks && path !== "/" + operand.split("/").filter(part => part && part !== ".").join("/")) {
      throw new FsError("ENOTSUP", { path: operand, message: "in-place editing requires directory ancestry without symlinks or dot-dot" });
    }
    const backupFile = followSymlinks && path !== "/" + operand.split("/").filter(part => part && part !== ".").join("/")
      ? file.startsWith("/") ? path : relativePath(context.cwd, path) : file;
    const backupPath = suffix.includes("*") ? virtualPath(context, suffix.split("*").join(backupFile)) : (followSymlinks ? path : operand) + suffix;
    const ancestors = original.ancestors.slice(0, -1);
    let backup: FuseEntry["attr"] | null = null;
    let backupParent = binding.parent, backupName = binding.name, backupAncestors = ancestors;
    if (suffix) {
      await assertPathRequirements(context, sedRequirements, ["backup"], [path, backupPath]);
      const destination = await resolveFuseParent(fs, backupPath, { signal: context.signal });
      const backupDirectory = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(destination.canonicalPath.bytes());
      if (backupDirectory !== dirname("/" + backupPath.split("/").filter(part => part && part !== ".").join("/"))) {
        throw new FsError("ENOTSUP", { path: backupPath, message: "in-place backups require directory ancestry without symlinks or dot-dot" });
      }
      backupParent = destination.ino; backupName = destination.name; backupAncestors = [...destination.ancestors];
      try {
        const existing = await fs.lookup(backupParent, backupName, { signal: context.signal });
        backup = existing.attr;
        if (existing.ino === original.ino) throw new FsError("EINVAL", { path, message: "backup aliases the edited file" });
        if (!backup.revision) throw new FsError("ENOTSUP", { path: backupPath, message: "in-place backups require revision metadata" });
      } catch (error) { context.signal.throwIfAborted(); if (!(error instanceof FsError) || error.code !== "ENOENT") throw error; }
      if (backup && backup.type !== "file" && backup.type !== "directory") throw new FsError("ENOTSUP", { path: backupPath, message: "in-place backups require regular files" });
    }
    const moveBackup = Boolean(suffix) && backupParent === binding.parent;
    if (suffix && !moveBackup && (original.attr.type === "symlink" || original.attr.nlink === undefined || original.attr.nlink > 1n || backup && (backup.nlink === undefined || backup.nlink > 1n))) {
      throw new FsError("ENOTSUP", { path, message: "preserving links in backups requires atomic backup publication" });
    }
    targets.push({ file, path, parent: binding.parent, name: binding.name, original, input, backup, backupPath, backupParent, backupName, backupAncestors, moveBackup, ancestors });
  }
  return targets;
}

export async function editInPlace<Result>(context: CommandContext, target: Target, suffix: string, budget: Budget,
  run: (input: ByteSource) => Promise<{ readonly data: Uint8Array; readonly result: Result }>): Promise<Result> {
  const fs = context.fs;
  const fh = await fs.open(target.input.ino, { access: "read", signal: context.signal });
  let result: Result;
  try {
    const attr = await fs.getattr(target.input.ino, fh, { signal: context.signal });
    if (attr.revision !== target.input.attr.revision) throw new FsError("EAGAIN", { path: target.path, message: "in-place input changed after inspection" });
    const source = async function* (): ByteSource {
      let position = 0n;
      while (true) {
        const chunk = await fs.read(target.input.ino, fh, position, 64 * 1024, { signal: context.signal });
        if (!chunk.byteLength) return;
        position += BigInt(chunk.byteLength);
        yield chunk;
      }
    };
    const edited = await run(source());
    result = edited.result;
    if (suffix && !target.moveBackup) {
      let original = "";
      for await (const chunk of source()) {
        budget.step();
        original = budget.check(original + decodeBytes(encodeBytes(chunk), "latin1"));
        await budget.checkpoint();
      }
      const backup = await fs.publish!(target.backupParent, target.backupName, toByteSource(bytes(original)), {
        expected: target.backup?.revision ?? null, ancestors: target.backupAncestors,
        mode: target.input.attr.mode! & 0o7777, signal: context.signal,
      });
      await fs.forget(backup.ino, 1);
    }
    await writeFileOutput(context, edited.data, async chunk => {
      const replacement = await fs.publish!(target.parent, target.name, toByteSource(chunk), {
        expected: target.original.attr.revision!, ancestors: target.ancestors,
        mode: target.input.attr.mode! & 0o7777, signal: context.signal,
        ...(target.moveBackup ? { backup: { parent: target.backupParent, name: target.backupName,
          expected: target.backup?.revision ?? null, ancestors: target.backupAncestors } } : {}),
      });
      await fs.forget(replacement.ino, 1);
    });
  } catch (error) {
    try { await fs.release(target.input.ino, fh); }
    catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "in-place editing and reader cleanup failed");
    }
    throw error;
  }
  await fs.release(target.input.ino, fh);
  return result;
}
