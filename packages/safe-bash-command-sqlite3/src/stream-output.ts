import {encodeSqlText} from "./text-bytes.js";
import {yieldTurn} from "safe-bash-contracts/yield";
import {resolveFusePublicationTarget} from '@poe-code/safe-fs/core';
import {FsError, type CommandContext} from 'safe-bash-contracts';
import {writeFileOutput} from 'safe-bash-contracts/filesystem-output-budget';
import {openFileOutput} from 'safe-bash-contracts/filesystem-output';
import {formatReal} from "./real-output.js";
import type {SqlValue} from './engine.js';

export async function* encodeOutput(parts: Iterable<string> | AsyncIterable<string>, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
  let high = '', steps = 0;
  for await (const part of parts) {
    signal?.throwIfAborted();
    if (signal && ++steps % 256 === 0) await yieldTurn(signal);
    for (let offset = 0; offset < part.length; offset += 4096) {
      let value = high + part.slice(offset, offset + 4096); high = '';
      const last = value.charCodeAt(value.length - 1);
      if (last >= 0xd800 && last <= 0xdbff) { high = value.at(-1)!; value = value.slice(0, -1); }
      if (value) yield encodeSqlText(value);
    }
  }
  if (high) yield encodeSqlText(high);
}

export function* sqlQuoteParts(value: SqlValue, newlines = true): Generator<string> {
  if (typeof value === 'string' || value instanceof String) {
    const text = String(value), zero = text.indexOf('\0'), end = zero < 0 ? text.length : zero;
    const escapes = new Map<string, string>();
    if (!newlines) {
      const literal = text.slice(0, end);
      for (const [character, preferred, fallback] of [["\n", "\\n", "\\012"], ["\r", "\\r", "\\015"]] as const) {
        if (!literal.includes(character)) continue;
        let marker: string = preferred;
        if (literal.includes(marker)) {
          marker = fallback;
          for (let i = 0; literal.includes(marker); i++) marker = `(${preferred}${i})`;
        }
        escapes.set(character, marker);
        yield "replace(";
      }
    }
    yield "'";
    for (let offset = 0; offset < end; offset += 4096) {
      let chunk = text.slice(offset, Math.min(end, offset + 4096)).replaceAll("'", "''");
      for (const [character, marker] of escapes) chunk = chunk.replaceAll(character, marker);
      yield chunk;
    }
    yield "'";
    for (const [character, marker] of [...escapes].reverse()) yield `,'${marker}',char(${character.charCodeAt(0)}))`;
  } else if (value instanceof Uint8Array) {
    yield "X'";
    for (let offset = 0; offset < value.length; offset += 4096) {
      let text = '';
      for (const byte of value.subarray(offset, offset + 4096)) text += byte.toString(16).padStart(2, '0');
      yield text;
    }
    yield "'";
  } else yield formatSqlQuote(value);
}

export async function publishSqliteOutput(context: CommandContext, path: string, chunks: AsyncIterable<Uint8Array>, append = false): Promise<void> {
  if (append) {
    const output = await openFileOutput(context, path, {flag: 'a'});
    try { for await (const bytes of chunks) await output.sink.write(bytes); await output.finish(); }
    catch (error) { await output.abort(error).catch(() => {}); throw error; }
    return;
  }
  const {fs, signal} = context;
  if (!fs.publish) throw new FsError('ENOTSUP', {path, message: 'SQLite output requires atomic conditional publication'});
  const target = await resolveFusePublicationTarget(fs, path, {signal});
  try {
    if (target.entry && target.entry.attr.type !== 'file') throw new FsError('EISDIR', {path});
    if (target.entry && !target.entry.attr.revision) throw new FsError('ENOTSUP', {path, message: 'SQLite output requires revision metadata'});
    async function* output(): AsyncGenerator<Uint8Array> {
      for await (const bytes of chunks) {
        signal.throwIfAborted();
        let charged!: Uint8Array;
        await writeFileOutput(context, bytes, async data => { charged = data; });
        yield charged;
      }
    }
    const created = await fs.publish(target.parent, target.name, output(), {
      expected: target.entry?.attr.revision ?? null,
      ancestors: target.ancestors,
      preserveIdentity: target.entry !== undefined, mode: target.entry?.attr.mode === undefined ? 0o666 : target.entry.attr.mode & 0o7777, signal,
    });
    await fs.forget(created.ino, 1);
  } finally { await target.forget(); }
}

export function formatSqlQuote(v: SqlValue): string {
  if (v === null || v === undefined) {
    return "NULL";
  }
  if (typeof v === "bigint") {
    return v.toString();
  }
  if (v instanceof Number) {
    return formatReal(v.valueOf(), 20);
  }
  if (typeof v === "number") {
    return Number.isInteger(v) ? String(v) : formatReal(v, 20);
  }
  if (typeof v === "string" || v instanceof String) {
    return `'${String(v).replace(/'/g, "''")}'`;
  }
  let hex = "";
  for (const b of v) {
    hex += b.toString(16).toUpperCase().padStart(2, "0");
  }
  return `X'${hex}'`;
}

export function* parameterList(parameters?: ReadonlyMap<string, SqlValue>): Generator<string> {
  const entries = [...(parameters ?? [])].map(([key, value]) => ({key, value, bytes: encodeSqlText(key)}));
  // The shell measures characters (capped at 40), then pads UTF-8 bytes.
  let width = 0;
  for (const {key} of entries) width = Math.min(40, Math.max(width, [...key].length));
  entries.sort((a, b) => {
    for (let i = 0; i < Math.min(a.bytes.length, b.bytes.length); i++) {
      const difference = a.bytes[i]! - b.bytes[i]!;
      if (difference) return difference;
    }
    return a.bytes.length - b.bytes.length;
  });
  for (const {key, value, bytes} of entries) {
    yield `${key}${" ".repeat(Math.max(0, width - bytes.length))} ${formatSqlQuote(value)}\n`;
  }
}
