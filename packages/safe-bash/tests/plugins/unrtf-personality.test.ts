import assert from 'node:assert/strict';
import test from 'node:test';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell, createMemoryFuseFileSystem } from '../../src/index.js';
import { evalSyncUnrtf, renderRtfSync, unrtfCommands } from '../../src/commands/unrtf/index.js';

test('published unrtf preserves GNU table presentation in the shell and synchronous evaluator', async t => {
  const input = new TextEncoder().encode('{\\rtf1{\\fonttbl{\\f0 Arial;}}{\\colortbl;\\red255;}\\trowd\\f0\\fs24\\cf1 A\\cell B\\cell\\row}');
  const args = ['--profile=gnu-0.21.10','--html','--quiet'];
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs}).use(unrtfCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs,'/input.rtf',input);
  const result = await shell.exec('unrtf '+args.join(' ')+' /input.rtf');
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stderr,'');
  assert.ok(result.stdout.includes('<table border="2">\n<tr><td><font face="Arial"><font size="3"><font color="#ff0000">A</font></font></font></td>\n<td><font face="Arial"><font size="3"><font color="#ff0000">B</font></font></font></td>\n</tr>\n</table>\n'));
  assert.equal(evalSyncUnrtf(input,args),result.stdout);
  assert.deepEqual(await readFuseFile(fs,'/input.rtf'),input);
});

test('published unrtf RTF output retains numeric font references and visible text', async t => {
  const input = new TextEncoder().encode(String.raw`{\rtf1\deff7{\fonttbl{\f7 Arial;}{\f42 Courier;}}A{\f42 123\plain C}D}`);
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs}).use(unrtfCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs,'/input.rtf',input);
  const result = await shell.exec('unrtf --rtf --quiet /input.rtf');
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stderr,'');
  assert.equal(result.stdout,'{\\rtf\\ansi\n{\\fonttbl \\f7\\froman Arial;\\f42\\froman Courier;}\n{{\\f7 A}{\\f42 123}{\\f7 C}{\\f7 D}}\n}');
  assert.equal(renderRtfSync(input,{format:'rtf',profile:'gnu-0.21.10',quiet:true,signal:new AbortController().signal}),result.stdout);
});

test('published unrtf delimits RTF cells and rows before visible text', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs}).use(unrtfCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  for (const second of ['B','3B','-3B','!B',' B','']) for (const suffix of ['TAIL','!TAIL']) {
    const input = new TextEncoder().encode(String.raw`{\rtf1\trowd\cellx1000\cellx2000\intbl A\cell ${second}\cell\row\pard ${suffix}}`);
    await writeFuseFile(fs,'/input.rtf',input);
    const result = await shell.exec('unrtf --rtf --quiet /input.rtf');
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stderr,'');
    assert.equal(result.stdout,'{\\rtf\\ansi\n{A\n\\cell '+second+'\n\\cell \\row '+suffix+'}\n}');
    assert.equal(renderRtfSync(input,{format:'rtf',profile:'gnu-0.21.10',quiet:true,signal:new AbortController().signal}),result.stdout);
    assert.deepEqual(await readFuseFile(fs,'/input.rtf'),input);
  }
});
