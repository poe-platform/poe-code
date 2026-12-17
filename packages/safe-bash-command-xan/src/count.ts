import { openFuseFile } from 'safe-bash-contracts/filesystem';
import { FsError } from 'safe-bash-contracts/errors';
import type { ByteSource } from 'safe-bash-contracts/io';
import { createOutputOperation } from 'safe-bash-contracts/output';
import { resolvePath } from 'safe-bash-contracts/path';
import { inferDelimiter, type Arguments } from './argv.js';
import { Budget, XanError } from './budget.js';
import { Scanner } from './csv.js';
import { EscapingFailure, type InputScope } from './io.js';
import { inputFormat, uncompressedPath } from './input-formats.js';

export async function countRows(args: Arguments, scope: InputScope, budget: Budget): Promise<number> {
  const path = args.inputs[0]!;
  const approximate = args.options!.has('approx');
  const transformed = uncompressedPath(path) !== path || ['cdx', 'vcf', 'gtf', 'gff2', 'sam', 'bed', 'mtx', 'jsonl', 'ndjson'].includes(inputFormat(path));
  if (approximate && transformed) throw new XanError('--approx requires an uncompressed seekable CSV file');
  let scanner: Scanner;
  let size = 0;
  let concurrency = 1;
  if ((approximate || args.parallel) && !transformed) {
    const fs = scope.context.fs;
    const controller = new AbortController();
    const signal = AbortSignal.any([budget.signal, controller.signal]);
    const file = await openFuseFile(fs, resolvePath(scope.context.cwd, path), { flag: 'r', signal });
    let closing: Promise<void> | undefined;
    const close = (): Promise<void> => closing ??= (async () => {
      controller.abort(new Error('xan count input closed'));
      try { await scanner?.close(); } finally { await file.release(); }
    })();
    scope.own(close);
    try {
      const info = await fs.fileInfo?.(file.ino, file.fh, { signal });
      if (!info?.seekable || !fs.seekEnd) throw new XanError('count execution options require a seekable file');
      const end = await fs.seekEnd(file.ino, file.fh, { signal });
      if (end < 0n || end > BigInt(Number.MAX_SAFE_INTEGER)) throw new XanError('file size exceeds supported count range');
      size = Number(end);
      const chunkSize = Math.min(8192, budget.limits.maxChunkBytes);
      const requested = args.options!.get('threads');
      // These are concurrent VFS reads, never ambient host threads. Keep only a
      // bounded window; parsing in file order preserves multiline CSV records.
      concurrency = args.parallel ? Math.max(1, Math.min(requested ? Number(requested) : 4, 32, Math.ceil(size / chunkSize))) : 1;
      const source = async function* (): ByteSource {
        type Read = { bytes: Uint8Array; error?: never } | { bytes?: never; error: unknown };
        const pending: { size: number; read: Promise<Read> }[] = [];
        let offset = 0, fetched = 0, chunks = 0;
        const initialBytes = budget.totals.get('maxInputBytes') ?? 0;
        const initialChunks = budget.totals.get('maxChunks') ?? 0;
        try {
          while (offset < size || pending.length) {
            while (offset < size && pending.length < concurrency) {
              const start = offset, length = Math.min(chunkSize, size - offset);
              budget.bound('maxInputBytes', initialBytes + start + length);
              budget.hold(length * 2 + 32);
              offset += length;
              const read = (async (): Promise<Read> => {
                try {
                  const bytes = new Uint8Array(length);
                  let filled = 0;
                  while (filled < length) {
                    budget.check();
                    budget.bound('maxChunks', initialChunks + ++chunks);
                    budget.bound('maxInputBytes', initialBytes + fetched + length - filled);
                    const part = await fs.read(file.ino, file.fh, BigInt(start + filled), length - filled, { signal });
                    signal.throwIfAborted();
                    if (!part.length || part.length > length - filled) throw new XanError('input changed during count');
                    fetched += part.length;
                    budget.bound('maxInputBytes', initialBytes + fetched);
                    budget.work(part.length);
                    bytes.set(part, filled); filled += part.length;
                    const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
                  }
                  return { bytes };
                } catch (error) { return { error }; }
              })();
              pending.push({ size: length, read });
            }
            const next = pending[0]!;
            const result = await next.read;
            if ('error' in result) throw result.error;
            yield result.bytes;
            pending.shift();
            budget.release(next.size * 2 + 32);
          }
        } finally {
          if (pending.length) controller.abort(new Error('xan count reads closed'));
          await Promise.all(pending.map(item => item.read));
          for (const item of pending) budget.release(item.size * 2 + 32);
        }
      };
      scanner = new Scanner(source(), args.delimiter ?? inferDelimiter(path), 'count', budget);
      return await count();
    } catch (error) {
      if (error instanceof FsError && error.code === 'ENOTSUP') throw new XanError('count execution options require a seekable file');
      throw error;
    } finally { await close(); }
  }
  scanner = scope.open(path, args);
  try { return await count(); } finally { await scanner.close(); }

  async function count(): Promise<number> {
    let rows = 0, expected: number | undefined;
    const samples: number[] = [];
    let firstPosition = 0;
    try {
      while (true) {
        const row = await scanner.next();
        if (!row) break;
        try {
          expected ??= row.width;
          if (args.checkAlignment && row.width !== expected) throw new XanError(`CSV error: record ${row.number} (byte: ${row.offset}): found record with ${row.width} fields, but the previous record has ${expected} fields`);
          rows++;
          if (approximate) {
            if (rows === 1 && !args.noHeaders) { firstPosition = scanner.bytePosition; continue; }
            if (samples.length === 128) return Math.ceil((size - firstPosition) / samples.sort((a, b) => a - b)[64]!);
            budget.hold(8);
            samples.push(scanner.bytePosition - row.offset);
          }
        } finally { row.free(); }
      }
      if (args.parallel && concurrency === 1) {
        const stderr = createOutputOperation(scope.context, scope.context.stderr);
        let bytes: Uint8Array | undefined;
        try {
          bytes = await budget.encode('nothing is actually parallelized!\n');
          budget.add('maxOutputBytes', bytes.length);
          try { await stderr.output.write(bytes); } catch (error) { throw new EscapingFailure(error); }
        } finally { if (bytes) budget.release(bytes.length); await stderr.close(); }
      }
      return Math.max(0, rows - (args.noHeaders ? 0 : 1));
    } finally { budget.release(samples.length * 8); }
  }
}
