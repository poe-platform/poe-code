import { gunzipMembers } from 'safe-bash-compression-engine/gunzip';
import { CodecReader } from 'safe-bash-compression-engine/codec';
import { boundedCodec } from 'safe-bash-compression-engine/bounded-codec';
import type { ByteSource } from 'safe-bash-contracts/io';
import { Budget, Bytes, XanError } from './budget.js';

export function uncompressedPath(path: string): string {
  return path.endsWith('.gz') ? path.slice(0, -3) : path.endsWith('.zst') ? path.slice(0, -4) : path;
}

export function inputFormat(path: string): string {
  const name = uncompressedPath(path);
  return name.slice(name.lastIndexOf('.') + 1);
}

export const headlessFormats = new Set(['ndjson', 'jsonl', 'gtf', 'gff2', 'sam', 'bed', 'mtx']);

export async function* decompress(source: ByteSource, path: string, budget: Budget): ByteSource {
  if (uncompressedPath(path) === path) { yield* source; return; }
  let inputBytes = 0, outputBytes = 0;
  let inputFailure: { reason: unknown } | undefined;
  const admitted = async function* (): ByteSource {
    try {
      for await (const chunk of source) {
        inputBytes += chunk.length;
        budget.bound('maxInputBytes', inputBytes);
        budget.bound('maxChunkBytes', chunk.length);
        budget.work(chunk.length);
        yield chunk;
        const cp = budget.checkpoint(); if (cp) await cp;
      }
    } catch (reason) { inputFailure = { reason }; throw reason; }
  };
  const reader = path.endsWith('.zst') ? new CodecReader(admitted(), budget.signal) : undefined;
  const decoded = reader
    ? boundedCodec(reader, { format: 'zstd', decompress: true, level: 1 }, budget.signal)
    : gunzipMembers(admitted(), budget.signal, false, () => { throw new XanError('trailing data after gzip input'); });
  try {
    for await (const bytes of decoded) {
      outputBytes += bytes.length;
      budget.bound('maxInputBytes', outputBytes);
      budget.hold(bytes.length);
      try { yield bytes; } finally { budget.release(bytes.length); }
    }
  } catch (error) {
    budget.check();
    if (inputFailure) throw inputFailure.reason;
    if (error instanceof XanError) throw error;
    // The published codec can carry its own Contracts copy; do not compare its error constructors.
    throw new XanError(`invalid compressed input: ${error instanceof Error ? error.message : String(error)}`);
  } finally { await reader?.close(); }
}

/** Strip only the format's preamble; the remaining bytes retain CSV offsets and quoting. */
export async function* adjacentInput(source: ByteSource, format: string, budget: Budget): ByteSource {
  if (!['cdx', 'vcf', 'gtf', 'gff2', 'sam', 'bed', 'mtx'].includes(format)) { yield* source; return; }
  const line = new Bytes(budget);
  let preamble = true, inputBytes = 0, first = true;
  const normalize = (): Uint8Array | undefined => {
    let bytes = line.view();
    if (first && bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191) bytes = bytes.subarray(3);
    first = false;
    // Only inspect the ASCII prefix: arbitrary non-UTF8 CSV bytes remain supported.
    const prefix = String.fromCharCode(...bytes.subarray(0, 16));
    if (format === 'cdx') {
      if (!prefix.startsWith(' CDX ')) throw new XanError('invalid CDX header');
      preamble = false;
      return bytes.subarray(5);
    }
    if (format === 'vcf' && !prefix.startsWith('#CHROM\t') ||
        (format === 'gtf' || format === 'gff2') && prefix.startsWith('#') ||
        format === 'sam' && prefix.startsWith('@') ||
        format === 'bed' && (prefix.startsWith('track ') || prefix.startsWith('browser ') || prefix.startsWith('#')) ||
        format === 'mtx' && prefix.startsWith('%')) return undefined;
    preamble = false;
    return bytes;
  };
  try {
    for await (const chunk of source) {
      inputBytes += chunk.length;
      budget.bound('maxInputBytes', inputBytes);
      let offset = 0;
      while (preamble && offset < chunk.length) {
        const byte = chunk[offset++]!;
        budget.bound('maxRecordBytes', line.length + 1);
        const pushed = line.push(byte); if (pushed) await pushed;
        if (byte === 10) {
          const value = normalize();
          budget.add('maxInputBytes', line.length - (value?.length ?? 0));
          if (value) yield value;
          line.free();
        }
      }
      if (offset < chunk.length) yield chunk.subarray(offset);
      const cp = budget.checkpoint(); if (cp) await cp;
    }
    if (line.length) {
      const value = normalize();
      budget.add('maxInputBytes', line.length - (value?.length ?? 0));
      if (value) yield value;
    }
    if (preamble && format === 'vcf') throw new XanError('invalid VCF header');
  } finally { line.free(); }
}
