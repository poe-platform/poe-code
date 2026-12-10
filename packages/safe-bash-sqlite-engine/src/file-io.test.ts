import { createMemoryFuseFileSystem, openFuseFile } from '@poe-code/safe-fs/core';
import assert from 'node:assert/strict';
import test from 'node:test';

import { readSqliteFile, writeSqliteFile } from './file-io.js';

const signal = () => new AbortController().signal;
async function fixture(){const fs=createMemoryFuseFileSystem();return {...await openFuseFile(fs,'/db',{flag:'wx',access:'readwrite'}),fs};}

test('SQLite file I/O retries short transfers in bounded owned buffers', async () => {
  const file=await fixture(),fs=file.fs;
  const original = Uint8Array.from({ length: 40001 }, (_, index) => index % 251), source=original.slice();
  let maxWrite = 0, maxRead = 0;
  const read=fs.read.bind(fs),write=fs.write!.bind(fs);
  fs.write=async(ino,fh,offset,bytes,options)=>{maxWrite=Math.max(maxWrite,bytes.length);const count=await write(ino,fh,offset,bytes.subarray(0,127),options);bytes.fill(255,0,count);return count;};
  fs.read=async(ino,fh,offset,size,options)=>{maxRead=Math.max(maxRead,size);return read(ino,fh,offset,Math.min(113,size),options);};
  try {
    await writeSqliteFile(file, source, 17n, signal());
    assert.deepEqual(source, original);
    const target = new Uint8Array(original.length);
    assert.equal(await readSqliteFile(file, target, 17n, signal()), true);
    assert.deepEqual(target, original); assert.ok(maxRead <= 16384 && maxWrite <= 16384);
    const tail = new Uint8Array(10).fill(99);
    assert.equal(await readSqliteFile(file, tail, BigInt(17 + original.length - 3), signal()), false);
    assert.deepEqual(tail, Uint8Array.from([...original.subarray(-3), ...new Uint8Array(7)]));
  } finally { await file.release(); }
});

test('SQLite file I/O rejects invalid transfer results without retrying forever', async () => {
  const file=await fixture();
  try {
    for (const value of [-1, NaN, new Uint8Array(2)]) {
      file.fs.read = async () => value as Uint8Array;
      await assert.rejects(readSqliteFile(file, new Uint8Array(1), 0n, signal()), /SQLite file read/);
    }
    for (const count of [-1, 0, 0.5, 2, NaN]) {
      file.fs.write = async () => count;
      await assert.rejects(writeSqliteFile(file, new Uint8Array(1), 0n, signal()), /SQLite file write/);
    }
  } finally { await file.release(); }
});

test('SQLite file I/O honors cancellation between short transfers and retains caller ownership', async () => {
  const file=await fixture();
  try {
    const readAbort = new AbortController(); let reads = 0;
    file.fs.read = async () => { reads++; readAbort.abort(new Error('stop-read')); return new Uint8Array(1); };
    await assert.rejects(readSqliteFile(file, new Uint8Array(3), 0n, readAbort.signal), /stop-read/); assert.equal(reads, 1);
    const writeAbort = new AbortController(); let writes = 0;
    file.fs.write = async () => { writes++; writeAbort.abort(new Error('stop-write')); return 1; };
    await assert.rejects(writeSqliteFile(file, new Uint8Array(3), 0n, writeAbort.signal), /stop-write/); assert.equal(writes, 1);
    assert.equal((await file.fs.getattr(file.ino,file.fh)).type, 'file');
  } finally { await file.release(); }
});

test('SQLite file I/O validates signed native offset arithmetic before filesystem calls', async () => {
  const file=await fixture();
  try {
    file.fs.read = async () => { throw new Error('unexpected read'); };
    file.fs.write = async () => { throw new Error('unexpected write'); };
    for (const offset of [-1n, 0x7fffffffffffffffn, 0.5 as unknown as bigint, Infinity as unknown as bigint]) {
      await assert.rejects(readSqliteFile(file, new Uint8Array(1), offset, signal()), RangeError);
      await assert.rejects(writeSqliteFile(file, new Uint8Array(1), offset, signal()), RangeError);
    }
    assert.equal(await readSqliteFile(file, new Uint8Array(), 0n, signal()), true);
    await writeSqliteFile(file, new Uint8Array(), 0n, signal());
    await assert.rejects(readSqliteFile(file, new Uint8Array(), 0n, AbortSignal.abort(new Error('stop-empty'))), /stop-empty/);
  } finally { await file.release(); }
});
