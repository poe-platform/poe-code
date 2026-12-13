import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { SpawnSyncOptionsWithBufferEncoding, SpawnSyncOptionsWithStringEncoding, SpawnSyncReturns, ExecFileSyncOptionsWithStringEncoding, ExecFileSyncOptionsWithBufferEncoding } from "node:child_process";

const fixtures = new Map<string, Record<string, { stdout: string; stderr: string; status: number }>>();
type Options = SpawnSyncOptionsWithBufferEncoding | SpawnSyncOptionsWithStringEncoding;

export function recordedNative(fixture: string, id: number, command: string, args: readonly string[], options: SpawnSyncOptionsWithStringEncoding): SpawnSyncReturns<string>;
export function recordedNative(fixture: string, id: number, command: string, args: readonly string[], options?: SpawnSyncOptionsWithBufferEncoding): SpawnSyncReturns<Buffer>;
export function recordedNative(fixture: string, id: number, command: string, args: readonly string[], options: Options = {}): SpawnSyncReturns<string | Buffer> {
  const url = new URL(fixture.slice(0, fixture.lastIndexOf('.')) + '.native.json');
  let records = fixtures.get(url.href);
  if (!records) {
    records = JSON.parse(readFileSync(url, 'utf8'));
    fixtures.set(url.href, records!);
  }
  const env = Object.fromEntries(Object.entries(options.env ?? {}).sort(([a], [b]) => a.localeCompare(b)));
  const input = options.input === undefined ? null : createHash('sha256').update(typeof options.input === 'string' ? Buffer.from(options.input) : Buffer.from(options.input.buffer, options.input.byteOffset, options.input.byteLength)).digest('hex');
  const key = JSON.stringify([id, command.split('/').at(-1), args, env, input, options.argv0 ?? null, options.cwd ?? null]);
  const record = records![key];
  assert.ok(record, `Missing recorded native result in ${url.pathname}: ${key}`);
  const stdout = Buffer.from(record.stdout, 'base64');
  const stderr = Buffer.from(record.stderr, 'base64');
  return { pid: 0, status: record.status, signal: null, stdout: options.encoding && options.encoding !== 'buffer' ? stdout.toString(options.encoding) : stdout, stderr: options.encoding && options.encoding !== 'buffer' ? stderr.toString(options.encoding) : stderr, output: [] };
}

export function recordedStdout(fixture: string, id: number, command: string, args: readonly string[], options: ExecFileSyncOptionsWithStringEncoding): string;
export function recordedStdout(fixture: string, id: number, command: string, args: readonly string[], options?: ExecFileSyncOptionsWithBufferEncoding): Buffer;
export function recordedStdout(fixture: string, id: number, command: string, args: readonly string[], options: Options = {}): string | Buffer {
  const result = recordedNative(fixture, id, command, args, options as SpawnSyncOptionsWithStringEncoding);
  assert.equal(result.status, 0, `Recorded native command failed: ${command}`);
  return result.stdout;
}
