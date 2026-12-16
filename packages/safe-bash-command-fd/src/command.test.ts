import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FsError, createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createDeviceFuseFileSystem, resolveFusePath, mkdirFusePath, writeFuseFile, setattrFusePath, symlinkFusePath, statFusePath, type FuseFileSystem } from '@poe-code/safe-fs/runtime-core';
import { type CommandContext } from 'safe-bash-contracts';
import { createFdCommandWithMatcher, type FdMatcher } from './command.js';
const matcher: FdMatcher={ async pattern(){return true;},async glob(){return false;},async ignores(){return [];} };
test('omitted traversal and ignore-read limits do not impose finite VFS admission caps',async()=>{
  const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, '/work');await writeFuseFile(fs, '/work/file',new Uint8Array());
  const core=fs;
  let traversed=false,ignoreRead=false;
  const observed={...core,
    async opendir(...args:Parameters<typeof core.opendir>){traversed=true;return core.opendir(...args);},
    async lookup(...args:Parameters<typeof core.lookup>){if(new TextDecoder().decode(args[1]).includes('ignore'))ignoreRead=true;return core.lookup(...args);},
  };
  let stdout='',stderr='';
  const context={command:'fd',args:[],cwd:'/work',env:{},fs:observed,signal:new AbortController().signal,stdin:(async function*(){})(),stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}}} satisfies CommandContext;
  const result=await createFdCommandWithMatcher(async(_context,run)=>run(matcher)).execute(context);
  assert.equal(result.exitCode,0,stderr);assert.equal(stdout,'file\n');assert.equal(traversed,true);assert.equal(ignoreRead,true);
});
test('explicit traversal limits fail instead of silently truncating',async()=>{
  const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, '/work');await writeFuseFile(fs, '/work/a',new Uint8Array());await writeFuseFile(fs, '/work/b',new Uint8Array());
  let stderr='';
  const context={command:'fd',args:['-I','--max-results=0'],cwd:'/work',env:{},fs:fs,signal:new AbortController().signal,stdin:(async function*(){})(),stdout:{async write(){}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}}} satisfies CommandContext;
  const result=await createFdCommandWithMatcher(async(_context,run)=>run(matcher),{maxEntries:1}).execute(context);
  assert.equal(result.exitCode,1);assert.match(stderr,/limit/iu);
});
test('standalone fd factory provides the shared glob and ignore matcher',async()=>{
  const {createFdCommand}=await import('./index.js');
  const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, '/work');await writeFuseFile(fs, '/work/a.ts',new Uint8Array());await writeFuseFile(fs, '/work/b.ts',new Uint8Array());await writeFuseFile(fs, '/work/.ignore',new TextEncoder().encode('b.ts\n'));
  let stdout='',stderr='';
  const context={command:'fd',args:['-g','*.ts'],cwd:'/work',env:{},fs:fs,signal:new AbortController().signal,stdin:(async function*(){})(),stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}}} satisfies CommandContext;
  const result=await createFdCommand().execute(context);
  assert.equal(result.exitCode,0,stderr);assert.equal(stdout,'a.ts\n');
});
test('legacy nested SDK limits reject invalid values and remain opt-in',async()=>{
  const {createFdCommand}=await import('./index.js');
  assert.throws(()=>createFdCommand({limits:{maxEntries:0}}),/limit|positive/iu);
  assert.throws(()=>createFdCommand({limits:{maxDepth:-1}}),/limit|positive/iu);
});
test('SDK execution fallback receives literal command arguments',async()=>{
  const {createFdCommand,createFdCommands}=await import('./index.js');
  const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, '/work');await writeFuseFile(fs, '/work/a b.ts',new Uint8Array());
  let stderr='';const calls: string[][]=[];
  const context={command:'fd',args:['-I','-x','inspect','{}',';'],cwd:'/work',env:{},fs:fs,signal:new AbortController().signal,stdin:(async function*(){})(),stdout:{async write(){}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}}} satisfies CommandContext;
  assert.equal(createFdCommands().length,1);
  const result=await createFdCommand({execute:async child=>{calls.push([child.command!,...child.args]);return {exitCode:0};}}).execute(context);
  assert.equal(result.exitCode,0,stderr);assert.deepEqual(calls,[['inspect','./a b.ts']]);
});

for (const [args, expected] of [
  [['-p', '-g', '*sub/*.txt'], ''],
  [['-p', '^(\\./)?sub/file\\.txt$'], ''],
  [['-p', '^sub/file'], ''],
  [['-p', 'work'], 'exec.sh\nlink.txt\nsub/\nsub/file.txt\n'],
  [['-p', '-a', '^/work/sub/file'], '/work/sub/file.txt\n'],
  [['-Hp', '^\\./sub/file', './sub'], ''],
  [['-p', '^/work/sub/file', './sub'], './sub/file.txt\n'],
  [['-H', '-e', 'bashrc'], '.bashrc\n'],
  [['-e', 'txt'], 'link.txt\nsub/file.txt\n'],
  [['-t', 'd', '-t', 'x'], 'exec.sh\nsub/\n'],
  [['-u', '-F', '.bashrc'], ''],
  [['-uu', '-F', '.bashrc'], '.bashrc\n'],
] as const) test(`fd search profile: ${args.join(' ')}`, async () => {
  const { createFdCommand } = await import('./index.js');
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/work/sub', { recursive: true });
  for (const name of ['sub/file.txt', '.bashrc', 'exec.sh']) await writeFuseFile(fs, '/work/' + name, new TextEncoder().encode('x'));
  await setattrFusePath(fs, '/work/exec.sh', { mode: 0o755 });
  await symlinkFusePath(fs, 'sub/file.txt', '/work/link.txt');
  let stdout = '', stderr = '';
  const result = await createFdCommand().execute({ command: 'fd', args, cwd: '/work', env: {}, fs:fs,
    signal: new AbortController().signal, stdin: (async function*(){})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, expected);
});

for (const name of ['.gitignore', '.ignore', '.fdignore']) {
  for (const directory of ['/work', '/work/sub', '/']) {
    test(`fd traverses with directory ${directory}/${name}`, async () => {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, '/work/sub', { recursive: true });
      await mkdirFusePath(fs, `${directory}/${name}`);
      await writeFuseFile(fs, '/work/sub/keep.txt', new Uint8Array());
      const result = await runIgnoreSearch(fs);
      assert.deepEqual(result, { exitCode: 0, stdout: 'sub/keep.txt\n', stderr: '' });
    });
  }
  test(`fd tolerates invalid UTF-8 in ${name} and applies valid ignore rules`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/work/.git', {recursive:true});
    for (const file of ['keep.txt', 'skip.txt']) await writeFuseFile(fs, '/work/' + file, new Uint8Array());
    await writeFuseFile(fs, '/work/' + name, new Uint8Array([
      ...new TextEncoder().encode('# caf'), 0xe9, 10,
      0xff, 10, ...new TextEncoder().encode('skip.txt\n'),
    ]));
    assert.deepEqual(await runIgnoreSearch(fs), { exitCode: 0, stdout: 'keep.txt\n', stderr: '' });
  });
}

test('gitignore needs a repository unless --no-require-git is set', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/work/sub', {recursive:true});
  await writeFuseFile(fs, '/work/sub/.gitignore', new TextEncoder().encode('needle\n'));
  await writeFuseFile(fs, '/work/sub/needle', new Uint8Array());
  for (const [flags, stdout] of [[[], 'sub/needle\n'], [['--no-require-git'], '']] as const)
    assert.deepEqual(await runIgnoreSearch(fs, [...flags, 'needle']), { exitCode:0, stdout, stderr:'' });
  await writeFuseFile(fs, '/work/.git', new TextEncoder().encode('gitdir: elsewhere\n'));
  assert.deepEqual(await runIgnoreSearch(fs, ['--no-ignore-parent', 'needle', 'sub']), { exitCode:0, stdout:'', stderr:'' });
});

async function runIgnoreSearch(fs: FuseFileSystem, args = ['-t', 'f']) {
  const { createFdCommand } = await import('./index.js');
  let stdout = '', stderr = '';
  const result = await createFdCommand().execute({ command: 'fd', args, cwd: '/work', env: {}, fs:fs,
    signal: new AbortController().signal, stdin: (async function*(){})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

for (const nested of [false, true]) test(`entry exhaustion stops all later ${nested ? 'siblings' : 'roots'}`, async () => {
  const fs = createMemoryFuseFileSystem();
  for (const [dir, count] of [['a', 2], ['b', 2], ['c', 1]] as const) {
    await mkdirFusePath(fs, '/work/' + dir, {recursive: true});
    for (let i = 0; i < count; i++) await writeFuseFile(fs, `/work/${dir}/${i}`, new Uint8Array());
  }
  const core=fs, reads:string[]=[];
  const observed={...core, async lookup(...args:Parameters<typeof core.lookup>){reads.push(new TextDecoder().decode(args[1]));return core.lookup(...args);}};
  let stdout = '', stderr = '';
  const result = await createFdCommandWithMatcher(async (_context, run) => run(matcher), {maxEntries: nested ? 5 : 3}).execute({
    command: 'fd', args: ['-I', '.', ...(nested ? ['/work'] : ['/work/a', '/work/b', '/work/c'])], cwd: '/', env: {}, fs:observed,
    signal: new AbortController().signal, stdin: (async function*(){})(),
    stdout: {async write(bytes) { stdout += new TextDecoder().decode(bytes); }},
    stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }},
  });
  assert.equal(result.exitCode, 1);
  assert.ok(stderr.includes('limit'));
  assert.ok(!stdout.includes('/work/c'));
  assert.ok(!reads.includes('c'));
  assert.equal(stderr.trim().split('\n').length, 1);
});

test('broken output pipe stops traversal and later roots at the first failed flush', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/work/a', {recursive: true});
  await mkdirFusePath(fs, '/later');
  for (let i = 0; i < 100; i++) await writeFuseFile(fs, '/work/a/' + String(i).padStart(3, '0') + 'x'.repeat(200), new Uint8Array());
  const core=fs;
  let broken = false, writes = 0, afterFailure = 0;
  const observed={...core,
    async lookup(...args:Parameters<typeof core.lookup>){if(broken)afterFailure++;return core.lookup(...args);},
    async opendir(...args:Parameters<typeof core.opendir>){if(broken)afterFailure++;return core.opendir(...args);},
  };
  const result = await createFdCommandWithMatcher(async (_context, run) => run(matcher)).execute({
    command: 'fd', args: ['-I', '.', '/work', '/later'], cwd: '/', env: {}, fs:observed,
    signal: new AbortController().signal, stdin: (async function*(){})(),
    stdout: {async write() { writes++; broken = true; throw new FsError('EPIPE'); }},
    stderr: {async write() {}},
  });
  assert.equal(result.exitCode, 1);
  assert.equal(afterFailure, 0);
  assert.equal(writes, 1);
});

for (const realDev of [false, true]) test(`root traversal exposes ${realDev ? 'real and synthetic' : 'synthetic'} dev`, async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, '/file', new Uint8Array());
  if (realDev) { await mkdirFusePath(backing, '/dev'); await writeFuseFile(backing, '/dev/user', new Uint8Array()); }
  const fs = createDeviceFuseFileSystem(backing);
  let stdout = '';
  const result = await createFdCommandWithMatcher(async (_context, run) => run(matcher)).execute({
    command: 'fd', args: ['-I'], cwd: '/', env: {}, fs,
    signal: new AbortController().signal, stdin: (async function*(){})(),
    stdout: {async write(bytes) { stdout += new TextDecoder().decode(bytes); }}, stderr: {async write() {}},
  });
  assert.equal(result.exitCode, 0);
  if (realDev) { assert.ok(stdout.includes('dev/\n')); assert.ok(stdout.includes('dev/user\n')); }
  else assert.equal(stdout, 'dev/\ndev/null\ndev/random\ndev/urandom\ndev/zero\nfile\n');
});

for (const [args, expected] of [
  [['--search-path', 'sub', '-c', 'never'], 'sub/keep.txt\nsub/skip.txt\n'],
  [['--prune', '-F', 'sub'], 'sub/\n'],
  [['--prune', '-t', 'd'], 'sub/\n'],
  [['--prune', '-t', 'f', '-e', 'txt'], 'sub/keep.txt\nsub/skip.txt\n'],
  [['--ignore-file', 'rules', '-e', 'txt'], 'sub/keep.txt\n'],
  [['--ignore-file', 'rules', '--ignore-file', 'override', '-e', 'txt'], 'sub/keep.txt\nsub/skip.txt\n'],
  [['-I', '--ignore-file', 'rules', '-e', 'txt'], 'sub/keep.txt\n'],
] as const) test(`fd explicit traversal controls: ${args.join(' ')}`, async () => {
  const { createFdCommand } = await import('./index.js');
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/work/sub', { recursive: true });
  for (const name of ['keep.txt', 'skip.txt']) await writeFuseFile(fs, '/work/sub/' + name, new Uint8Array());
  await writeFuseFile(fs, '/work/rules', new TextEncoder().encode('/sub/skip.txt\n'));
  await writeFuseFile(fs, '/work/override', new TextEncoder().encode('!sub/skip.txt\n'));
  let stdout = '', stderr = '';
  const result = await createFdCommand().execute({ command: 'fd', args, cwd: '/work', env: {}, fs:fs,
    signal: new AbortController().signal, stdin: (async function*(){})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, expected);
});

test('prune never reads selected directories and explicit ignore reads enforce limits', async () => {
  const { createFdCommand } = await import('./index.js');
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/work/sub/nested', { recursive: true });
  await writeFuseFile(fs, '/work/rules', new TextEncoder().encode('skip.txt\n'));
  const core=fs, selected=await resolveFusePath(core,'/work/sub');
  const observed={...core,async opendir(...args:Parameters<typeof core.opendir>){
    assert.notEqual(args[0],selected.ino,'matching directory must not be traversed');
    return core.opendir(...args);
  }};
  async function run(args: string[], maxIgnoreFileBytes?: number) {
    let stdout = '', stderr = '';
    const result = await createFdCommand(maxIgnoreFileBytes === undefined ? {} : { maxIgnoreFileBytes }).execute({
      command: 'fd', args, cwd: '/work', env: {}, fs:observed, signal: new AbortController().signal,
      stdin: (async function*(){})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  }
  assert.deepEqual(await run(['--prune', '-t', 'd']), { exitCode: 0, stdout: 'sub/\n', stderr: '' });
  const missing = await run(['--ignore-file', 'absent']);
  assert.equal(missing.exitCode, 1);
  assert.equal(missing.stdout, '');
  assert.ok(missing.stderr.includes('absent'));
  const limited = await run(['--ignore-file', 'rules'], 1);
  assert.equal(limited.exitCode, 1);
  assert.equal(limited.stdout, '');
  await selected.forget();
});

for (const base of ['sub', '/work/sub'])
for (const mode of ['-l', '-x', '-X']) test(`base directory ${base} applies to ${mode} child invocation`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/work/sub', { recursive: true });
  await writeFuseFile(fs, '/work/sub/hello.txt', new TextEncoder().encode('world'));
  let calls = 0;
  const result = await createFdCommandWithMatcher(async (_context, run) => run(matcher)).execute({
    command: 'fd', args: ['-I', '-C', base, mode, ...(mode === '-l' ? [] : ['cat'])],
    cwd: '/work', env: {}, fs:fs, signal: new AbortController().signal,
    stdin: (async function*(){})(), stdout: { async write() {} }, stderr: { async write() {} },
    async invoke(command, args, options) {
      calls++;
      assert.equal(options?.cwd, '/work/sub');
      assert.equal(command, mode === '-l' ? 'ls' : 'cat');
      assert.deepEqual(args, mode === '-l' ? ['-ld', './hello.txt'] : ['./hello.txt']);
      await statFusePath(fs, options.cwd + '/' + args[args.length - 1]);
      return { exitCode: 0 };
    },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(calls, 1);
});

test('negative result limit fails before traversal or execution', async () => {
  const fs = createMemoryFuseFileSystem();
  const observed={...fs, async getattr(){assert.fail('must not traverse');},async lookup(){assert.fail('must not traverse');}};
  let stderr = '';
  const result = await createFdCommandWithMatcher(async (_context, run) => run(matcher)).execute({
    command: 'fd', args: ['--max-results', '-1', '-x', 'cat'], cwd: '/', env: {}, fs:observed,
    signal: new AbortController().signal, stdin: (async function*(){})(),
    stdout: { async write() { assert.fail('must not emit matches'); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    async invoke() { assert.fail('must not execute'); },
  });
  assert.equal(result.exitCode, 2);
  assert.equal(stderr, "fd: invalid count '-1'\n");
});
