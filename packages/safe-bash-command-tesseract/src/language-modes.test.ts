import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { writeFuseFile, statFusePath, mkdirFusePath } from '@poe-code/safe-fs/runtime-core';
import { createTesseractCommand } from './index.js';

const english = await readFile(new URL('../../tesseract-rust/assets/eng.traineddata', import.meta.url));
const image = await readFile(new URL('../../tesseract-rust/tests/fixtures/english.png', import.meta.url));

test('language discovery lists injected and nested virtual models without reading model bytes', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/models/script", { recursive: true });
  await writeFuseFile(fs, '/models/deu.traineddata', new Uint8Array());
  await writeFuseFile(fs, '/models/script/Latin.traineddata', new Uint8Array());
  await writeFuseFile(fs, '/models/ignore.txt', new Uint8Array());
  for (const directory of [false, true]) {
    let stdout = '', stderr = '';
    const result = await createTesseractCommand({models: {get deu() { assert.fail('listing must not load models'); return english; }}}).execute({
      command: 'tesseract', args: directory ? ['--tessdata-dir', '/models', '--list-langs'] : ['--list-langs'], fs, cwd:'/', env: {}, signal:new AbortController().signal,
      stdin:toByteSource(''), stdout:{async write(bytes){stdout += new TextDecoder().decode(bytes);}}, stderr:{async write(bytes){stderr += new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, directory ? 'List of available languages (2):\ndeu\nscript/Latin\n' : 'List of available languages (3):\ndeu\neng\nosd\n');
  }
  await fs.destroy();
});

test('virtual language composition and scripts preserve output and aggregate model limits', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/models/script", { recursive: true });
  for (const name of ['eng', 'deu', 'script/Latin']) await writeFuseFile(fs, `/models/${name}.traineddata`, english);
  for (const language of ['eng+deu', 'script/Latin+eng']) {
    let stdout = '', stderr = '';
    const result = await createTesseractCommand().execute({command:'tesseract', args:['stdin','stdout','--tessdata-dir','/models','-l',language],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(image),stdout:{async write(bytes){stdout += new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode,0,stderr);
    assert.match(stdout,/HELLO WORLD/);
  }
  let stderr = '';
  const result = await createTesseractCommand({models:{deu:english},limits:{maxModelBytes:english.length}}).execute({command:'tesseract',args:['stdin','result','-l','eng+deu'],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(image),stdout:{async write(){assert.fail();}},stderr:{async write(bytes){stderr += new TextDecoder().decode(bytes);}}});
  assert.equal(result.exitCode,1);
  assert.match(stderr,/model byte/);
  await assert.rejects(statFusePath(fs,'/result.txt'));
  await fs.destroy();
});

test('hosted secondary English uses the bundled model within the aggregate byte limit', async () => {
  const fs = createMemoryFuseFileSystem();
  for (const maxModelBytes of [2 * english.length, 2 * english.length - 1]) {
    let stdout = '', stderr = '';
    const result = await createTesseractCommand({ models: { deu: english }, limits: { maxModelBytes } }).execute({
      command: 'tesseract', args: ['stdin', 'stdout', '-l', 'deu+eng'], fs, cwd: '/', env: {},
      signal: new AbortController().signal, stdin: toByteSource(image),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    if (maxModelBytes === 2 * english.length) {
      assert.equal(result.exitCode, 0, stderr);
      assert.match(stdout, /HELLO WORLD/);
    } else {
      assert.equal(result.exitCode, 1);
      assert.match(stderr, /model byte/);
      assert.equal(stdout, '');
    }
  }
  await fs.destroy();
});

test('an explicit model directory must supply secondary English', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/models');
  await writeFuseFile(fs, '/models/deu.traineddata', english);
  let stderr = '';
  const result = await createTesseractCommand({ models: { get eng() { assert.fail('explicit directories must not use host models'); return english; } } }).execute({
    command: 'tesseract', args: ['stdin', 'stdout', '-l', 'deu+eng', '--tessdata-dir', '/models'], fs, cwd: '/', env: {},
    signal: new AbortController().signal, stdin: toByteSource(image),
    stdout: { async write() { assert.fail('missing model must not produce output'); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1, stderr);
  assert.ok(stderr.length > 0);
  await fs.destroy();
});

test('layout-only output goes to stderr without recognized text or output files', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/models/script", { recursive: true });
  let stderr = '';
  const result = await createTesseractCommand().execute({command:'tesseract',args:['stdin','result','--psm','2'],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(image),stdout:{async write(){assert.fail();}},stderr:{async write(bytes){stderr += new TextDecoder().decode(bytes);}}});
  assert.equal(result.exitCode,0,stderr);
  assert.match(stderr,/Orientation: 0\nWritingDirection: 0\nTextlineOrder: 2\nDeskew angle: 0\.0000\n/);
  await assert.rejects(statFusePath(fs,'/result.txt'));
  await fs.destroy();
});

test('orientation-only mode writes OSD to the supplied stream', async () => {
  const fs = createMemoryFuseFileSystem();
  const scan = await readFile(new URL('../../tesseract-rust/tests/fixtures/orientation.png', import.meta.url));
  let stdout = '', stderr = '';
  const result = await createTesseractCommand().execute({command:'tesseract',args:['stdin','stdout','--psm','0'],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(scan),stdout:{async write(bytes){stdout += new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr += new TextDecoder().decode(bytes);}}});
  assert.equal(result.exitCode,0,stderr);
  assert.match(stdout,/Orientation in degrees: 0\nRotate: 0/);
  assert.match(stdout,/Script:/);
  assert.equal(stderr,'');
  await fs.destroy();
});

test('language listing fails without partial output when its directory or budget is invalid', async () => {
  const fs = createMemoryFuseFileSystem();
  for (const args of [['--list-langs'], ['--list-langs','--tessdata-dir','/missing']]) {
    let stderr = '';
    const result = await createTesseractCommand({limits:{maxOutputBytes:1}}).execute({command:'tesseract',args,fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),stdout:{async write(){assert.fail('listing must be atomic');}},stderr:{async write(bytes){stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode,1);
    assert.ok(stderr.length > 0);
  }
  await fs.destroy();
});
