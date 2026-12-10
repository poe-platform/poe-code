import assert from 'node:assert/strict';
import { builtinModules, createRequire } from 'node:module';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { readZipArchiveEntries } from '@poe-code/office-package/zip-sync';
import { createNodeCommand } from './index.js';

test('ExcelJS archive dependency accepts precomputed virtual file metadata', async () => {
  // Resolve the actual dependency used by the qualified ExcelJS writer.
  const require = createRequire(import.meta.url);
  const entry = createRequire(require.resolve('exceljs')).resolve('archiver');
  const { outputFiles } = await build({
    stdin: { contents: `module.exports=require(${JSON.stringify(entry)})`, resolveDir: dirname(entry) },
    bundle: true, write: false, format: 'cjs', platform: 'node', target: 'es2022', minify: true,
    external: [...builtinModules, 'node:*'],
  });
  const fs = createMemoryFuseFileSystem();
  let stderr = '';
  try {
    await writeFuseFile(fs, '/input.txt', new TextEncoder().encode('café 😀'));
    const result = await createNodeCommand({
      libraries: [{ archiver: async () => ({ source: outputFiles[0]!.text, names: [] }) }],
    }).execute({
      command: 'node', args: ['--input-type=module', '-e', `
        const fs=require('fs'),archive=require('archiver')('zip',{zlib:{level:9}});
        const completed=require('stream/promises').pipeline(archive,fs.createWriteStream('/archive.zip'));
        archive.file('/input.txt',{name:'日本語.txt',stats:fs.statSync('/input.txt')});
        await archive.finalize();await completed;
      `], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    const entries = readZipArchiveEntries(await readFuseFile(fs, '/archive.zip'));
    assert.equal(new TextDecoder().decode(entries.get('日本語.txt')), 'café 😀');
  } finally { await fs.destroy(); }
});
