import { readFuseFile, realpathFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from 'node:assert/strict';
import test from 'node:test';
import { Shell, agentCommands, createMemoryFuseFileSystem } from '../../src/index.js';
import { unrtf, unrtfCommands } from '../../src/commands/unrtf/index.js';

const encoder = new TextEncoder();

test('unrtf runs actual pipelines, redirects and VFS scripts with SDK parity', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(agentCommands()).use(unrtfCommands({ replace: true }));
  t.after(() => shell.dispose());
  await writeFuseFile(fs, '/input', encoder.encode('{\\rtf1 A{\\b B}\\par C}'));
  await writeFuseFile(fs, '/run.sh', encoder.encode('cat /input | unrtf --text > /output; cat /output'));
  const script = await shell.exec('sh /run.sh');
  assert.equal(script.exitCode, 0);
  assert.equal(script.stderr, '');
  assert.equal(script.stdout, 'AB\nC');
  assert.deepEqual(await readFuseFile(fs, '/output'), encoder.encode('AB\nC'));
  shell.use({ name: 'sdk-unrtf-boundary', setup(host) {
    host.commands.register({ name: 'sdk-unrtf', execute(context) { return unrtf(context, { format: 'text', file: '/input' }); } });
  } });
  assert.deepEqual(await shell.exec('sdk-unrtf'), await shell.exec('unrtf --text /input'));
});

test('unrtf redirects expose partial output and destructive same-file alias semantics', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(unrtfCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, '/bad', encoder.encode('{\\rtf1 PREFIX\\bin4 x'));
  const partial = await shell.exec('unrtf --text /bad > /partial');
  assert.equal(partial.exitCode, 1);
  assert.match(partial.stderr, /E_PARSE.*Truncated binary/);
  assert.deepEqual(await readFuseFile(fs, '/partial'), encoder.encode('PREFIX'));
  await writeFuseFile(fs, '/source', encoder.encode('{\\rtf1 KEEP}'));
  await symlinkFusePath(fs, '/source', '/alias');
  assert.equal(await realpathFusePath(fs, '/source'), await realpathFusePath(fs, '/alias'));
  const same = await shell.exec('unrtf --text /source > /alias');
  assert.equal(same.exitCode, 1);
  assert.match(same.stderr, /E_PARSE/);
  assert.deepEqual(await readFuseFile(fs, '/source'), new Uint8Array());
});

test('unrtf cannot fall back to host paths, executables, credentials or network', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(unrtfCommands());
  t.after(() => shell.dispose());
  const denied = t.mock.method(globalThis, 'fetch', () => { throw new Error('Network denied'); });
  // Registered commands have virtual executable files, so use an absent path.
  for (const operand of ['/etc/passwd', '/usr/bin/native-unrtf', 'https://example.invalid/secret']) {
    const result = await shell.exec(`unrtf --text '${operand}'`);
    assert.equal(result.exitCode, 10);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, 'Error (line 0): Cannot open input file\n');
  }
  assert.deepEqual(await shell.exec('/usr/bin/unrtf --text /etc/passwd'), await shell.exec('unrtf --text /etc/passwd'));
  assert.equal((await shell.exec('/usr/local/bin/unrtf')).exitCode, 127);
  await writeFuseFile(fs, '/inert', encoder.encode('{\\rtf1{\\field{\\*\\fldinst HYPERLINK "https://example.invalid"}{\\fldrslt label}}{\\object{\\objdata dead}}}'));
  const inert = await shell.exec('UNRTF_SEARCH_PATH=/etc AWS_SECRET_ACCESS_KEY=sentinel unrtf --text /inert');
  assert.equal(inert.exitCode, 0);
  assert.equal(inert.stdout, 'label');
  assert.equal(inert.stderr, '');
  assert.equal(denied.mock.callCount(), 0);
});

test('bundled unrtf decodes Symbol and Johab through pipelines and redirection', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs}).use(agentCommands());
  t.after(() => shell.dispose());
  const input = encoder.encode("{\\rtf1{\\fonttbl{\\f0 Symbol;}{\\f1\\cpg1361 Korean;}}\\f0 Ab\\f1\\'88\\'61}");
  await writeFuseFile(fs, '/legacy.rtf', input);
  const result = await shell.exec('cat /legacy.rtf | unrtf --text > /decoded; cat /decoded');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, 'Αβ가');
  assert.deepEqual(await readFuseFile(fs, '/decoded'), encoder.encode('Αβ가'));
  assert.deepEqual(await readFuseFile(fs, '/legacy.rtf'), input);
});


test('bundled unrtf exposes GNU controls, VFS personalities and diagnostic statuses', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs}).use(agentCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs,'/document.rtf',encoder.encode(String.raw`{\rtf1 A{\b B}\par C}`));
  await writeFuseFile(fs,'/custom.conf',encoder.encode('body_begin\n\t[\nbody_end\n\t]\nline_break\n\t|\n'));
  for (const [args,expected] of [
    ['--rtf --quiet','{\\rtf\\ansi\n{A{\\b B}\\par C}\n}'],
    ['--vt --quiet','\n-----------------\nA033[7mB033[m\nC'],
    ['--html --inline --simple --quiet','A<b>B</b><br>\nC'],
    ['-P / -t custom --quiet','[AB|C]'],
  ]) {
    const result = await shell.exec('cat /document.rtf | unrtf '+args+' > /converted; cat /converted');
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stdout,expected);
    assert.equal(result.stderr,'');
    assert.deepEqual(await readFuseFile(fs,'/converted'),encoder.encode(expected!));
  }
  const help = await shell.exec('unrtf --help');
  assert.equal(help.exitCode,253); assert.equal(help.stdout,''); assert.match(help.stderr,/^Usage: unrtf /);
  const version = await shell.exec('unrtf --version');
  assert.equal(version.exitCode,0); assert.equal(version.stdout,''); assert.equal(version.stderr,'0.21.10\nsearch path is: builtin\n');
  const missing = await shell.exec('unrtf -P / -t missing');
  assert.equal(missing.exitCode,1); assert.equal(missing.stdout,''); assert.equal(missing.stderr,'failed to find missing.conf in search path dirs\n');
});
