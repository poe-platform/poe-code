import type { CommandContext, FuseFileSystem } from 'safe-bash-contracts';
import { readFuseFileStream, statFusePath } from 'safe-bash-contracts/filesystem';
import { encode } from './hex.js';

/** Reservations follow a bridge representation's lifetime, including async cleanup. */
export class GitMemory {
  private readonly releases = new Set<() => void>();
  private refused = false;
  private reason: unknown;
  constructor(private readonly owner: CommandContext['memoryBudget'], private readonly check?: () => void) {}

  reserve(bytes: number): () => void {
    this.check?.();
    this.throwIfRefused();
    if (!this.owner) return () => {};
    let release: () => void;
    try { release = this.owner.reserve(bytes); }
    catch (error) { this.refused = true; this.reason = error; throw error; }
    const retire = () => {
      if (this.releases.delete(retire)) release();
    };
    this.releases.add(retire);
    return retire;
  }

  throwIfRefused(): void {
    if (this.refused) throw this.reason;
  }

  close(): void {
    for (const release of this.releases) release();
  }

  hex(bytes: Uint8Array): string {
    this.reserve(bytes.length * 4); // Two UTF-16 code units per byte.
    return encode(bytes, this, this.check);
  }

  async read(fs: FuseFileSystem, path: string, signal: AbortSignal, maxBytes = Infinity): Promise<Uint8Array<ArrayBuffer>> {
    const scratch = new GitMemory(this, this.check);
    try {
      this.check?.();
      const stat = await statFusePath(fs, path, { signal });
      this.check?.();
      const chunkSize = Math.max(1, Math.min(65536, Number(stat.size)));
      // The FUSE return value and streaming helper's owned copy coexist.
      scratch.reserve(chunkSize * 2);
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of readFuseFileStream(fs, path, { signal, chunkSize, maxBytes })) {
        this.check?.();
        scratch.reserve(chunk.byteLength + 32);
        chunks.push(chunk);
        size += chunk.byteLength;
      }
      this.reserve(size);
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { this.check?.(); bytes.set(chunk, offset); offset += chunk.length; }
      return bytes;
    } finally { scratch.close(); }
  }

  async readHex(fs: FuseFileSystem, path: string, signal: AbortSignal, maxBytes = Infinity): Promise<string> {
    const scratch = new GitMemory(this, this.check);
    try { return this.hex(await scratch.read(fs, path, signal, maxBytes)); }
    finally { scratch.close(); }
  }
}

/** UTF-8 size of our plain JSON request, without creating its serialized copy. */
export function jsonBytes(value: unknown, check?: () => void): number {
  check?.();
  if (typeof value === 'string') {
    let size = 2;
    for (let i = 0; i < value.length; i++) {
      if (i % 8192 === 0) check?.();
      const code = value.charCodeAt(i);
      if (code === 34 || code === 92 || code === 8 || code === 9 || code === 10 || code === 12 || code === 13) size += 2;
      else if (code < 32) size += 6;
      else if (code < 128) size++;
      else if (code < 2048) size += 2;
      else if (code >= 0xd800 && code <= 0xdfff) {
        const next = value.charCodeAt(i + 1);
        if (code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) { size += 4; i++; }
        else size += 6;
      } else size += 3;
    }
    return size;
  }
  if (value === null) return 4;
  if (typeof value === 'number') return String(value).length;
  if (typeof value === 'boolean') return value ? 4 : 5;
  if (Array.isArray(value)) {
    let size = 2;
    for (let i = 0; i < value.length; i++) size += (i ? 1 : 0) + jsonBytes(value[i], check);
    return size;
  }
  let size = 2, count = 0;
  for (const key in value as Record<string, unknown>) {
    const item = (value as Record<string, unknown>)[key];
    if (item !== undefined) size += (count++ ? 1 : 0) + jsonBytes(key, check) + 1 + jsonBytes(item, check);
  }
  return size;
}

export function utf8Bytes(text: string, check?: () => void): number {
  let size = 0;
  for (let i = 0; i < text.length; i++) {
    if (i % 8192 === 0) check?.();
    const code = text.charCodeAt(i);
    if (code < 128) size++;
    else if (code < 2048) size += 2;
    else if (code >= 0xd800 && code <= 0xdbff && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) { size += 4; i++; }
    else size += 3;
  }
  return size;
}
