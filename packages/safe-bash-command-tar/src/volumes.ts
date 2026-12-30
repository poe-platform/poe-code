import { isFsError, resolveFuseParent, resolveFusePath, type ResolvedFusePath } from "@poe-code/safe-fs/runtime-core";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output";
import type { ByteSource, CommandContext } from "safe-bash-contracts";
import { Budget, fail, fileSource, vfsPath } from "safe-bash-io-engine/commands/archive/internal";
import { headerBytes, numberField, parseHeader } from "./format.js";
import type { TarOptions } from "./options.js";
import type { SourceEntry } from "./manifest-storage.js";
import { Reader } from "./stream.js";

class VolumeMember {
  zeros = 0;
  name: Uint8Array = new Uint8Array();
  longName: Uint8Array | undefined;
  type = "";
  size = 0;
  offset = 0;
  remaining = 0;
  accept(block: Uint8Array): void {
    if (this.remaining) {
      // GNU continuation names hold only the first 100 bytes, even when that
      // splits a UTF-8 character. Retain the prefix across L/K records and tapes.
      if (this.type === "L" && this.offset === 0) {
        const raw = block.subarray(0, Math.min(100, this.size));
        this.longName = raw.slice(0, raw.indexOf(0) < 0 ? raw.length : raw.indexOf(0));
      }
      this.offset += Math.min(512, this.size - this.offset);
      this.remaining -= 512;
      return;
    }
    if (block.every(byte => byte === 0)) { this.zeros++; return; }
    this.zeros = 0;
    const header = parseHeader(block);
    if (["S", "x", "g"].includes(header.type)) fail("multivolume archives require nonsparse GNU members");
    if (header.type === "M") fail("unexpected multivolume continuation header");
    const raw = block.subarray(0, 100);
    this.name = raw.subarray(0, raw.indexOf(0) < 0 ? raw.length : raw.indexOf(0));
    this.type = header.type;
    if (header.type !== "L" && header.type !== "K") {
      this.name = this.longName ?? this.name;
      this.longName = undefined;
    }
    this.size = numberField(block, 124, 12);
    this.offset = 0;
    this.remaining = Math.ceil(this.size / 512) * 512;
  }
  continuation(): Uint8Array {
    const header = headerBytes({ name: "", type: "M", size: this.size - this.offset, linkname: "", mode: 0, uid: 0, gid: 0, mtimeNs: 0n }, "gnu");
    header.set(this.name, 0);
    const offset = this.offset.toString(8);
    if (offset.length > 11) fail("multivolume offset exceeds GNU header capacity");
    header.set(new TextEncoder().encode(offset.padStart(11, "0")), 369);
    header.fill(32, 148, 156);
    header.set(new TextEncoder().encode(`${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\0 `), 148);
    return header;
  }
  check(block: Uint8Array): void {
    const header = parseHeader(block);
    const raw = block.subarray(0, 100);
    const name = raw.subarray(0, raw.indexOf(0) < 0 ? raw.length : raw.indexOf(0));
    if (header.type !== "M" || name.length !== this.name.length || !name.every((byte, index) => byte === this.name[index]) || numberField(block, 369, 12) !== this.offset || numberField(block, 124, 12) !== this.size - this.offset) fail("multivolume continuation does not match the preceding volume");
  }
}

export async function* readVolumes(context: CommandContext, options: TarOptions, budget: Budget): ByteSource {
  const member = new VolumeMember();
  let volume = 0, bytes = 0;
  for (const name of options.volumes!) {
    const reader = new Reader(fileSource(context, vfsPath(context.cwd, name), budget.limits), context.signal);
    try {
      let first = true;
      let continuation = volume > 0;
      let nextMember: Uint8Array | undefined;
      while (true) {
        const prefix = await reader.take(1);
        if (!prefix) break;
        const block = new Uint8Array(512);
        block[0] = prefix[0]!; block.set(await reader.exact(511), 1);
        bytes += 512;
        if (bytes > budget.limits.maxArchiveBytes) fail("archive byte limit exceeded");
        if (first && volume > 0 && block[156] === 86) {
          // A later volume's label precedes its continuation header and must
          // never become part of the unfinished member's payload.
          parseHeader(block);
          if (numberField(block, 124, 12) !== 0) fail("volume header has a nonzero payload size");
          await budget.member();
          first = false;
          continue;
        }
        first = false;
        if (continuation) {
          continuation = false;
          if (member.remaining) {
            member.check(block);
            await budget.member();
            continue;
          }
          if (block[156] === 77) {
            // GNU can introduce the next member with an offset-zero M header
            // when the preceding volume ended exactly at a member boundary.
            parseHeader(block);
            nextMember = block;
            await budget.member();
            continue;
          }
        }
        member.accept(block);
        if (nextMember) { member.check(nextMember); nextMember = undefined; }
        yield block;
      }
      if (first) fail("empty archive volume");
      if (nextMember || (continuation && member.remaining)) fail("missing multivolume continuation header");
    } finally { await reader.close(); }
    if (member.zeros >= 2 && !options.ignoreZeros) return;
    volume++;
  }
  if (member.remaining) fail("missing archive volume");
}

export async function writeVolumes(context: CommandContext, options: TarOptions, budget: Budget, source: ByteSource, entries: SourceEntry[]): Promise<void> {
  const { fs, signal } = context;
  if (!fs.publish) fail("multivolume creation requires atomic publication");
  const targets = [];
  const names = new Set<string>(), inodes = new Set();
  for (const name of options.volumes!) {
    const path = vfsPath(context.cwd, name);
    const parent = await resolveFuseParent(fs, path, { signal });
    let existing: ResolvedFusePath | undefined;
    try { existing = await resolveFusePath(fs, path, { signal, followFinal: false }); }
    catch (error) { if (!isFsError(error) || error.code !== "ENOENT") throw error; }
    if (existing && (existing.attr.type !== "file" || !existing.attr.revision)) fail("volume output requires a regular file with revision");
    const canonical = new TextDecoder().decode(parent.canonicalPath.bytes()) + "/" + new TextDecoder().decode(parent.name);
    if (names.has(canonical) || (existing && inodes.has(existing.ino))) fail("archive volumes must be distinct files");
    if (entries.some(entry => entry.canonical === path || (existing && existing.ino === entry.ino))) fail("archive volume is also a source");
    names.add(canonical); if (existing) inodes.add(existing.ino);
    targets.push({ parent, existing });
  }
  const reader = new Reader(source, signal);
  const member = new VolumeMember();
  // GNU tar finishes the record that reaches the requested tape length.
  const volumeSize = Math.ceil(options.volumeSize! / options.recordSize) * options.recordSize;
  let bytes = 0;
  try {
    let prefix = await reader.take(1);
    for (const { parent, existing } of targets) {
      if (!prefix) break;
      const content = async function* (): ByteSource {
        let used = 0;
        if (member.remaining) {
          await budget.member();
          const header = member.continuation();
          used += 512; bytes += 512;
          if (bytes > budget.limits.maxArchiveBytes) fail("archive byte limit exceeded");
          await writeFileOutput(context, header, async () => {});
          yield header;
        }
        while ((prefix || used % options.recordSize !== 0) && used < volumeSize) {
          const block = new Uint8Array(512);
          if (prefix) {
            block[0] = prefix[0]!; block.set(await reader.exact(511), 1);
          }
          member.accept(block);
          used += 512; bytes += 512;
          if (bytes > budget.limits.maxArchiveBytes) fail("archive byte limit exceeded");
          await writeFileOutput(context, block, async () => {});
          yield block;
          prefix = await reader.take(1);
        }
      };
      const published = await fs.publish(parent.ino, parent.name, content(), { signal, expected: existing?.attr.revision ?? null, maxBytes: volumeSize, ancestors: parent.ancestors });
      await fs.forget(published.ino, 1);
    }
    if (prefix) fail("not enough archive volume names; provide another -f");
    if (options.totals) await budget.output(`Total bytes written: ${bytes}\n`, true);
  } finally { await reader.close(); }
}
