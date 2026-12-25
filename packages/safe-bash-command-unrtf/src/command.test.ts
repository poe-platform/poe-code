import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/fs/memory';
import type { FuseInode } from '@poe-code/safe-fs/runtime-core';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createCommandArguments, type CommandContext } from 'safe-bash-contracts/command';
import { FsError } from 'safe-bash-contracts/errors';
import { createUnrtfCommand, unrtf } from './index.js';
async function fixture(args:string[], files:Record<string,string> = {}) {
  const carrier = createCommandArguments(args), stdout:number[] = [], stderr:number[] = [];
  const opened:string[] = [], cleanups:(() => void | Promise<void>)[] = [];
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, '/vfs');
  for (const [path, value] of Object.entries(files)) {
    await mkdirFusePath(memory, path.slice(0, path.lastIndexOf('/')) || '/', { recursive: true });
    await writeFuseFile(memory, path, new TextEncoder().encode(value));
  }
  const core = memory, paths = new Map<FuseInode, string>([[memory.root, '']]);
  const lookup = core.lookup.bind(core);
  core.lookup = async (...args) => {
    const path = paths.get(args[0])! + '/' + new TextDecoder().decode(args[1]);
    try {
      const entry = await lookup(...args);
      paths.set(entry.ino, path);
      if (entry.attr.type !== 'directory') opened.push(path);
      return entry;
    } catch (error) { opened.push(path); throw error; }
  };
  const context = {command:'unrtf',args:carrier.args,argumentValues:carrier,cwd:'/vfs',env:{},signal:new AbortController().signal,
    stdin:(async function* () { yield new TextEncoder().encode('{\\rtf1 <A>\\par B}'); })(),
    stdout:{async write(bytes:Uint8Array) { stdout.push(...bytes); }}, stderr:{async write(bytes:Uint8Array) { stderr.push(...bytes); }},
    registerCleanup(callback:() => void | Promise<void>) { cleanups.push(callback); },
    fs: core,
  } as unknown as CommandContext;
  return {context,opened,cleanups,stdout,stderr};
}
test('CLI and SDK use the same strict text and HTML byte pipeline', async () => {
  for (const format of ['text','html'] as const) {
    const cli = await fixture(['--'+format]), sdk = await fixture([]);
    assert.equal((await createUnrtfCommand().execute(cli.context)).exitCode,0);
    assert.equal((await unrtf(sdk.context,{format})).exitCode,0);
    assert.deepEqual(cli.stdout,sdk.stdout);
    assert.ok(cli.cleanups.length);
    await Promise.all(cli.cleanups.map(callback => callback()));
  }
});
test('GNU HTML CLI and SDK preserve tab spacing', async () => {
  const files = {'/vfs/input.rtf':String.raw`{\rtf1 A\tab B}`};
  const cli = await fixture(['--html','--inline','--quiet','input.rtf'],files);
  const sdk = await fixture([],files);
  assert.equal((await createUnrtfCommand().execute(cli.context)).exitCode,0);
  assert.equal((await unrtf(sdk.context,{format:'html',inline:true,quiet:true,file:'input.rtf'})).exitCode,0);
  assert.equal(new TextDecoder().decode(Uint8Array.from(cli.stdout)),'A&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;\nB');
  assert.deepEqual(cli.stdout,sdk.stdout);
});
test('explicit GNU personality matches issue 292 and preserves CLI/SDK parity', async () => {
  const outputs = {
    text:'###  Translation from RTF performed by UnRTF, version 0.21.10 \n\n-----------------\nHello',
    html:'<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN">\n<html>\n<head>\n<meta http-equiv="content-type" content="text/html; charset=utf-8">\n<!-- Translation from RTF performed by UnRTF, version 0.21.10 -->\n</head>\n<body>Hello</body>\n</html>\n',
    latex:'\\documentclass[11pt]{article}\n\\title{}\n%  Translation from RTF performed by UnRTF, version 0.21.10 \n\n\n\\begin{document}\n\\maketitle\n\nHello\\end{document}\n',
  };
  for (const format of ['text','html','latex'] as const) for (const noremap of [false,true]) {
    const files = {'/vfs/input.rtf':'{\\rtf1\\ansi Hello}'};
    const cli = await fixture(['--profile=gnu-0.21.10','--'+format,...(noremap ? ['--noremap'] : []),'input.rtf'],files);
    const sdk = await fixture([],files);
    assert.equal((await createUnrtfCommand().execute(cli.context)).exitCode,0);
    assert.equal((await unrtf(sdk.context,{profile:'gnu-0.21.10',format,noremap,file:'input.rtf'})).exitCode,0);
    assert.equal(new TextDecoder().decode(Uint8Array.from(cli.stdout)),outputs[format]);
    assert.deepEqual(cli.stdout,sdk.stdout);
  }
});
test('dash reads stdin in CLI and SDK without filesystem access', async () => {
  for (const cli of [true,false]) {
    const f = await fixture(['--text','-'], {'/-.rtf':'{\\rtf1 wrong}'});
    Object.assign(f.context,{cwd:'/'});
    const result = cli ? await createUnrtfCommand().execute(f.context) : await unrtf(f.context,{format:'text',file:'-'});
    assert.equal(result.exitCode,0);
    assert.deepEqual(f.opened,[]);
    assert.equal(new TextDecoder().decode(Uint8Array.from(f.stdout)),'<A>\nB');
  }
});
test('file paths normalize root, dot and parent segments before extension fallback', async () => {
  for (const [cwd,file,path] of [['/','input','/input'],['/vfs','./sub/../input','/vfs/input'],['/vfs','../input','/input'],['/vfs','/a/../input','/input']]) {
    for (const cli of [true,false]) {
      const f = await fixture(['--text',file!],{[path+'.rtf']:'{\\rtf1 literal}'});
      Object.assign(f.context,{cwd});
      const result = cli ? await createUnrtfCommand().execute(f.context) : await unrtf(f.context,{format:'text',file:file!});
      assert.equal(result.exitCode,0);
      assert.deepEqual(f.opened,[path,path+'.rtf']);
      assert.equal(new TextDecoder().decode(Uint8Array.from(f.stdout)),'literal');
    }
  }
});
test('short format options match long options and SDK without a profile', async () => {
  for (const format of ['text','html','latex'] as const) for (const noremap of [false,true]) {
    const sdk = await fixture([]);
    assert.equal((await unrtf(sdk.context,{format,noremap})).exitCode,0);
    for (const flags of [['--'+format],['-t',format],['-t='+format],['--html','-t',format]]) {
      const f = await fixture([...flags,...(noremap ? ['--noremap'] : [])]);
      assert.equal((await createUnrtfCommand().execute(f.context)).exitCode,0);
      assert.deepEqual(f.stdout,sdk.stdout);
      const output = new TextDecoder().decode(Uint8Array.from(f.stdout));
      if (format === 'latex') assert.ok(output.includes('\\begin{document}'));
      if (format === 'html' && noremap) assert.ok(output.includes('<body><A>'));
    }
  }
});
test('GNU quiet, aliases, noremap and scoped emphasis use official personality templates', async () => {
  for (const [format,input,body] of [
    ['text','A\\par B\\line C','A\nB\nC'],
    ['html','A{\\b B{\\i C}D}E','A<b>B<i>C</i></b><b>D</b>E'],
    ['latex','A{\\b B{\\i C}D}E','A{\\bf B{\\it C}}{\\bf D}E'],
    ['html','<&%_>','&lt;&amp;%_&gt;'],
    ['latex','<&%_>','<\\&\\%\\_>'],
  ]) {
    const f = await fixture(['--profile=gnu-0.21.10','--'+format,'--quiet','input'],{'/vfs/input':'{\\rtf1 '+input+'}'});
    assert.equal((await createUnrtfCommand().execute(f.context)).exitCode,0);
    const output = new TextDecoder().decode(Uint8Array.from(f.stdout));
    assert.ok(output.includes(body!));
    assert.ok(!output.includes('Translation from RTF'));
  }
  const f = await fixture(['--profile=gnu-0.21.10','--html','--noremap','input'],{'/vfs/input':'{\\rtf1 <&>}'});
  assert.equal((await createUnrtfCommand().execute(f.context)).exitCode,0);
  assert.ok(new TextDecoder().decode(Uint8Array.from(f.stdout)).includes('<body><&></body>'));
});
test('GNU profile retains strict Unicode failures, inert destinations and output budgets', async () => {
  for (const input of ['{\\rtf1\\uc0\\u-10240 X}', '{\\rtf1 PREFIX']) {
    const f = await fixture(['--profile=gnu-0.21.10','--text','input'],{'/vfs/input':input});
    assert.equal((await createUnrtfCommand().execute(f.context)).exitCode,1);
    assert.match(new TextDecoder().decode(Uint8Array.from(f.stderr)),/E_ENCODING|E_PARSE/);
  }
  const f = await fixture(['--profile=gnu-0.21.10','--text','input'],{'/vfs/input':'{\\rtf1 A{\\*\\fldinst SECRET}{\\pict 00}Z}'});
  assert.equal((await createUnrtfCommand().execute(f.context)).exitCode,0);
  assert.ok(new TextDecoder().decode(Uint8Array.from(f.stdout)).endsWith('AZ'));
  const limited = await fixture(['--profile=gnu-0.21.10','--text']);
  assert.equal((await createUnrtfCommand({limits:{outputBytes:1}}).execute(limited.context)).exitCode,1);
  assert.deepEqual(limited.stdout,[]);
  assert.match(new TextDecoder().decode(Uint8Array.from(limited.stderr)),/E_LIMIT.*outputBytes/);
});
test('missing VFS input fails without emitting an HTML document in CLI and SDK', async () => {
  for (const cli of [true,false]) {
    const f = await fixture(cli ? ['missing'] : []);
    const result = cli
      ? await createUnrtfCommand().execute(f.context)
      : await unrtf(f.context,{file:'missing'});
    assert.equal(result.exitCode,10);
    assert.deepEqual(f.opened,['/vfs/missing','/vfs/missing.rtf']);
    assert.deepEqual(f.stdout,[]);
    assert.equal(new TextDecoder().decode(Uint8Array.from(f.stderr)),
      'Error (line 0): Cannot open input file\n');
    await Promise.all(f.cleanups.map(callback => callback()));
  }
});
test('unadmitted profiles/options and multiple files fail before I/O', async () => {
  for (const args of [['-t'],['-t='],['-t','pdf'],['-t=pdf'],['--profile=native-legacy'],['--profile=standards-strict','--latex'],['--noremap','--profile=standards-strict'],['a','b']]) {
    const f = await fixture(args);
    assert.equal((await createUnrtfCommand().execute(f.context)).exitCode,1);
    assert.deepEqual(f.opened,[]); assert.deepEqual(f.stdout,[]); assert.ok(f.stderr.length);
  }
});
test('option terminator admits a literal option-shaped VFS path with SDK parity', async () => {
  const files = {'/vfs/--text':'{\\rtf1 literal}'};
  const cli = await fixture(['--text','--','--text'],files), sdk = await fixture([],files);
  assert.equal((await createUnrtfCommand().execute(cli.context)).exitCode,0);
  assert.equal((await unrtf(sdk.context,{format:'text',file:'--text'})).exitCode,0);
  assert.deepEqual(cli.opened,['/vfs/--text']);
  assert.deepEqual(cli.stdout,sdk.stdout);
});
test('invocation cleanup is registered before reading output capabilities', async () => {
  const f = await fixture(['--text']);
  const destination = f.context.stdout;
  Object.defineProperty(f.context,'stdout',{get() {
    assert.ok(f.cleanups.length,'invocation cleanup must already be registered');
    return destination;
  }});
  assert.equal((await createUnrtfCommand().execute(f.context)).exitCode,0);
});
test('invalid SDK formats and NUL operands fail before input access', async () => {
  for (const options of [{format:'pdf' as 'text'}, {file:'bad\0path'}]) {
    const f = await fixture([]);
    assert.equal((await unrtf(f.context,options)).exitCode,1);
    assert.deepEqual(f.opened,[]);
    assert.deepEqual(f.stdout,[]);
  }
});
test('output backpressure is awaited before the invocation completes', async () => {
  const f = await fixture(['--text']);
  let started!:() => void, finish!:() => void;
  const writing = new Promise<void>(resolve => { started = resolve; });
  const released = new Promise<void>(resolve => { finish = resolve; });
  let settled = false;
  Object.assign(f.context,{stdout:{async write(bytes:Uint8Array) {
    started(); await released;
    f.stdout.push(...bytes);
  }}});
  const running = Promise.resolve(createUnrtfCommand().execute(f.context)).then(result => { settled = true; return result; });
  await writing;
  assert.equal(settled,false);
  finish();
  assert.equal((await running).exitCode,0);
  assert.equal(new TextDecoder().decode(Uint8Array.from(f.stdout)),'<A>\nB');
});
test('external invocation cleanup cancels a pending pull and requests source return', async () => {
  const f = await fixture(['--text']);
  let start!:() => void, returned = false;
  const started = new Promise<void>(resolve => { start = resolve; });
  Object.assign(f.context,{stdin:{[Symbol.asyncIterator]() { return {next() { start(); return new Promise<IteratorResult<Uint8Array>>(() => {}); },async return() { returned = true; return {done:true,value:undefined}; }}; }}});
  const running = Promise.resolve(createUnrtfCommand().execute(f.context));
  const rejected = assert.rejects(running);
  await started;
  await f.cleanups[0]!();
  await rejected;
  assert.equal(returned,true);
});

test('cancellation during output closes the parser and permits a clean next invocation', async () => {
  const f = await fixture(['--text']);
  const controller = new AbortController(), reason = new Error('output cancelled');
  let closed = false;
  Object.assign(f.context,{signal:controller.signal,
    stdin:(async function* () { try { yield new TextEncoder().encode('{\\rtf1 ABC}'); } finally { closed = true; } })(),
    stdout:{async write() { controller.abort(reason); }} });
  await assert.rejects(Promise.resolve(createUnrtfCommand().execute(f.context)), error => error === reason);
  assert.equal(closed,true);
  await Promise.all(f.cleanups.map(callback => callback()));
  const next = await fixture(['--text']);
  assert.equal((await createUnrtfCommand().execute(next.context)).exitCode,0);
  assert.equal(new TextDecoder().decode(Uint8Array.from(next.stdout)),'<A>\nB');
});

test('a failed coalesced write preserves the sink error and closes input', async () => {
  const f = await fixture(['--text']);
  const failure = new Error('sink failed');
  let closed = false, writes = 0;
  Object.assign(f.context, {
    stdin: (async function* () {
      try { yield new TextEncoder().encode("{\\rtf1 \\'41\\'42\\'43}"); }
      finally { closed = true; }
    })(),
    stdout: { async write(bytes: Uint8Array) {
      writes++;
      assert.equal(new TextDecoder().decode(bytes), 'ABC');
      throw failure;
    } },
  });
  await assert.rejects(Promise.resolve(createUnrtfCommand().execute(f.context)), error => error === failure);
  assert.equal(writes, 1);
  assert.equal(closed, true);
  await Promise.all(f.cleanups.map(callback => callback()));
});

test('output quotas report failure with an admitted prefix and close input', async () => {
  const f = await fixture(['--text']);
  let closed = false;
  Object.assign(f.context,{stdin:(async function* () {
    try { yield new TextEncoder().encode('{\\rtf1 ABCDE}'); } finally { closed = true; }
  })()});
  assert.equal((await createUnrtfCommand({limits:{outputBytes:3}}).execute(f.context)).exitCode,1);
  assert.equal(new TextDecoder().decode(Uint8Array.from(f.stdout)),'ABC');
  assert.match(new TextDecoder().decode(Uint8Array.from(f.stderr)),/E_LIMIT.*outputBytes/);
  assert.equal(closed,true);
  await Promise.all(f.cleanups.map(callback => callback()));
});

test('a mid-stream VFS error never retries a second document', async () => {
  const f = await fixture(['--text','input'], { '/vfs/input': '' });
  let closed = false, reads = 0;
  f.context.fs.read = async () => {
    if (reads++ === 0) return new TextEncoder().encode('{\\rtf1 PREFIX');
    throw new FsError('ENOENT', { path: '/vfs/input' });
  };
  const release = f.context.fs.release.bind(f.context.fs);
  f.context.fs.release = async (...args) => { closed = true; await release(...args); };
  assert.equal((await createUnrtfCommand().execute(f.context)).exitCode,1);
  assert.deepEqual(f.opened,['/vfs/input']);
  assert.equal(new TextDecoder().decode(Uint8Array.from(f.stdout)),'PREFIX');
  assert.equal(closed,true);
});

test('stdin conversion needs neither environment credentials nor filesystem authority', async () => {
  const f = await fixture(['--text']);
  for (const name of ['env','fs']) Object.defineProperty(f.context,name,{get() {
    throw new Error(name + ' capability denied');
  }});
  assert.equal((await createUnrtfCommand().execute(f.context)).exitCode,0);
  assert.equal(new TextDecoder().decode(Uint8Array.from(f.stdout)),'<A>\nB');
});

test('invalid RTF headers emit no HTML, including fragmented input', async () => {
  for (const input of ['{"a":1}', '{\\b not rtf}', '{', '{{\\rtf1 nested}}', '{\\rtf2 nope}']) {
    for (const fragmented of [false,true]) {
      const f = await fixture(['--html']);
      Object.assign(f.context, {stdin:(async function* () {
        for (const chunk of fragmented ? [...input] : [input]) yield new TextEncoder().encode(chunk);
      })()});
      assert.equal((await createUnrtfCommand().execute(f.context)).exitCode,1);
      assert.deepEqual(f.stdout,[]);
      assert.ok(f.stderr.length);
    }
  }
});

test('legacy text conversion exposes matching CLI/SDK output and failure status without file access', async () => {
  for (const [input, output, exitCode] of [
    ['{\\rtf1{\\fonttbl{\\f0 Symbol;}}\\f0 Ab}', 'Αβ', 0],
    ["{\\rtf1\\ansicpg1361\\'88\\'61}", '가', 0],
    ["{\\rtf1\\ansicpg1361 A\\'88}", 'A', 1],
  ] as const) {
    for (const cli of [true, false]) {
      const f = await fixture(['--text', '-']);
      let closed = false;
      Object.assign(f.context, {stdin:(async function* () {
        try { yield new TextEncoder().encode(input); } finally { closed = true; }
      })()});
      const result = cli ? await createUnrtfCommand().execute(f.context)
        : await unrtf(f.context, {format:'text', file:'-'});
      assert.equal(result.exitCode, exitCode);
      assert.equal(new TextDecoder().decode(Uint8Array.from(f.stdout)), output);
      assert.deepEqual(f.opened, []);
      assert.equal(closed, true);
      if (exitCode) assert.match(new TextDecoder().decode(Uint8Array.from(f.stderr)), /E_ENCODING/);
      else assert.deepEqual(f.stderr, []);
      await Promise.all(f.cleanups.map(callback => callback()));
    }
  }
});

test('formatting and unsupported tables preserve command status and stay within stdin', async () => {
  for (const profile of ['standards-strict','gnu-0.21.10'] as const) {
    for (const [input, exitCode] of [
      [String.raw`{\rtf1\qc A{\super 2}B}`,0],
      [String.raw`{\rtf1\trowd\clmgf A\cell\row}`,1],
      [String.raw`{\rtf1\trowd\itap2 A\nestcell\nestrow}`,1],
    ] as const) {
      const cli = await fixture(['--profile='+profile,'--html','--quiet','-']), sdk = await fixture([]);
      for (const f of [cli,sdk]) Object.assign(f.context, {
        stdin:(async function* () { yield new TextEncoder().encode(input); })(),
      });
      assert.equal((await createUnrtfCommand().execute(cli.context)).exitCode,exitCode);
      assert.equal((await unrtf(sdk.context,{profile,format:'html',quiet:true,file:'-'})).exitCode,exitCode);
      assert.deepEqual(cli.stdout,sdk.stdout);
      assert.deepEqual(cli.stderr,sdk.stderr);
      assert.deepEqual(cli.opened,[]);
      assert.deepEqual(sdk.opened,[]);
      if (exitCode === 0) {
        assert.ok(new TextDecoder().decode(Uint8Array.from(cli.stdout)).includes('A<sup>2</sup>B'));
        assert.deepEqual(cli.stderr,[]);
      } else assert.ok(new TextDecoder().decode(Uint8Array.from(cli.stderr)).includes('E_PARSE'));
      await Promise.all([...cli.cleanups,...sdk.cleanups].map(cleanup => cleanup()));
    }
  }
});

test('GNU CLI and SDK preserve styled table cells without writing input or exporting objects', async () => {
  const input = '{\\rtf1{\\fonttbl{\\f0 Arial;}}{\\colortbl;\\red255;}\\trowd\\f0\\fs24\\cf1 A\\cell B\\cell\\row{\\object HIDDEN}}';
  const files = {'/vfs/input.rtf':input};
  const cli = await fixture(['--profile=gnu-0.21.10','--html','--quiet','input.rtf'],files);
  const sdk = await fixture([],files);
  for (const f of [cli,sdk]) {
    f.context.fs.write = async () => { assert.fail('conversion must not write files'); };
    f.context.fs.create = async () => { assert.fail('conversion must not export objects'); };
  }
  assert.equal((await createUnrtfCommand().execute(cli.context)).exitCode,0);
  assert.equal((await unrtf(sdk.context,{profile:'gnu-0.21.10',format:'html',quiet:true,file:'input.rtf'})).exitCode,0);
  assert.deepEqual(cli.stdout,sdk.stdout);
  assert.deepEqual(cli.stderr,[]); assert.deepEqual(sdk.stderr,[]);
  assert.deepEqual(cli.opened,['/vfs/input.rtf']);
  const output = new TextDecoder().decode(Uint8Array.from(cli.stdout));
  assert.ok(output.includes('<tr><td><font face="Arial"><font size="3"><font color="#ff0000">A</font></font></font></td>\n<td><font face="Arial"><font size="3"><font color="#ff0000">B</font></font></font></td>\n</tr>\n</table>\n'));
  assert.ok(!output.includes('HIDDEN'));
});


test('GNU additional personalities and inline controls match recorded 0.21.10 output', async () => {
  const input = String.raw`{\rtf1 A{\b B}\par C}`;
  for (const [args, output] of [
    [['--rtf','--quiet'], '{\\rtf\\ansi\n{A{\\b B}\\par C}\n}'],
    [['--vt','--quiet'], '\n-----------------\nA033[7mB033[m\nC'],
    [['--html','--inline','--simple','--quiet'], 'A<b>B</b><br>\nC'],
  ] as const) {
    const f = await fixture([...args,'input'], {'/vfs/input':input});
    assert.equal((await createUnrtfCommand().execute(f.context)).exitCode,0);
    assert.equal(new TextDecoder().decode(Uint8Array.from(f.stdout)),output);
    assert.deepEqual(f.stderr,[]);
    assert.deepEqual(f.opened,['/vfs/input']);
  }
});

test('RTF Unicode output has CLI and SDK parity', async () => {
  const files = {'/vfs/input':String.raw`{\rtf1 caf\u233? \u-10179?\u-8704?Z}`};
  const cli = await fixture(['--rtf','--quiet','input'],files);
  const sdk = await fixture([],files);
  assert.equal((await createUnrtfCommand().execute(cli.context)).exitCode,0);
  assert.equal((await unrtf(sdk.context,{format:'rtf',quiet:true,file:'input'})).exitCode,0);
  assert.equal(new TextDecoder().decode(Uint8Array.from(cli.stdout)),"{\\rtf\\ansi\n{caf\\u233\\'3f \\u-10179\\'3f\\u-8704\\'3fZ}\n}");
  assert.deepEqual(cli.stdout,sdk.stdout);
  assert.deepEqual(cli.stderr,[]);
  assert.deepEqual(sdk.stderr,[]);
});

test('GNU informational controls and missing personalities do not acquire input', async () => {
  for (const [args,status,diagnostic] of [
    [['--help'],253,'Usage: unrtf '],
    [['--version'],0,'0.21.10\nsearch path is: builtin\n'],
    [['-P','/styles','--version'],0,'0.21.10\nsearch path is: /styles\n'],
    [['--absent'],1,'failed to find absent.conf in search path dirs\n'],
  ] as const) {
    const f = await fixture([...args]);
    Object.assign(f.context,{stdin:{[Symbol.asyncIterator]() { assert.fail('must not read stdin'); }}});
    assert.equal((await createUnrtfCommand().execute(f.context)).exitCode,status);
    assert.ok(new TextDecoder().decode(Uint8Array.from(f.stderr)).startsWith(diagnostic));
    assert.deepEqual(f.stdout,[]);
    assert.deepEqual(f.opened,[]);
  }
});

test('custom GNU personalities search only VFS directories and merge selected templates', async () => {
  const files = {
    '/vfs/input':String.raw`{\rtf1 A{\b B}\par C}`,
    '/styles/custom.conf':'bold_begin\n\t[\nbold_end\n\t]\nline_break\n\t<U7C>\n',
  };
  const f = await fixture(['--text','-P','/missing:/styles','-t','custom','--quiet','input'],files);
  f.context.fs.write = async () => { assert.fail('personalities must not write files'); };
  assert.equal((await createUnrtfCommand().execute(f.context)).exitCode,0);
  assert.equal(new TextDecoder().decode(Uint8Array.from(f.stdout)),'\n-----------------\nA[B]|C');
  assert.deepEqual(f.stderr,[]);
  assert.deepEqual(f.opened,['/missing','/styles/custom.conf','/vfs/input']);
});


test('new GNU controls have SDK parity and keep simple-mode emphasis', async () => {
  const input = String.raw`{\rtf1{\colortbl;\red255;}A{\cb1\b B}C}`;
  for (const format of ['rtf','vt','html']) for (const inline of [false,true]) for (const simple of [false,true]) {
    const cli = await fixture(['--'+format,'--quiet',...(inline ? ['--inline'] : []),...(simple ? ['--simple'] : []),'input'],{'/vfs/input':input});
    const sdk = await fixture([],{'/vfs/input':input});
    assert.equal((await createUnrtfCommand().execute(cli.context)).exitCode,0);
    assert.equal((await unrtf(sdk.context,{format,inline,simple,quiet:true,file:'input'})).exitCode,0);
    assert.deepEqual(cli.stdout,sdk.stdout);
    assert.deepEqual(cli.stderr,[]); assert.deepEqual(sdk.stderr,[]);
    if (format === 'html' && inline) {
      const output = new TextDecoder().decode(Uint8Array.from(cli.stdout));
      assert.equal(output,simple ? 'A<b>B</b>C' : 'A<span style="background:#ff0000"><b>B</b></span>C');
    }
  }
  for (const information of ['help','version'] as const) {
    const cli = await fixture(['--'+information]), sdk = await fixture([]);
    assert.deepEqual(await createUnrtfCommand().execute(cli.context),await unrtf(sdk.context,{[information]:true}));
    assert.deepEqual(cli.stdout,sdk.stdout); assert.deepEqual(cli.stderr,sdk.stderr);
  }
});

test('VFS personality options have SDK parity and remain bounded before input', async () => {
  const files = {'/styles/custom.conf':'body_begin\n\tSTART\nline_break\n\t|\n'};
  for (const flags of [['-P','/styles','-t','custom'],['-P','/styles','--custom']]) {
    const cli = await fixture([...flags,'--quiet'],files), sdk = await fixture([],files);
    assert.equal((await createUnrtfCommand().execute(cli.context)).exitCode,0);
    assert.equal((await unrtf(sdk.context,{format:'custom',searchPath:'/styles',quiet:true})).exitCode,0);
    assert.deepEqual(cli.stdout,sdk.stdout);
    assert.equal(new TextDecoder().decode(Uint8Array.from(cli.stdout)),'START<A>|B');
    assert.deepEqual(cli.stderr,[]); assert.deepEqual(sdk.stderr,[]);
  }
  for (const limits of [{inputBytes:1},{tokenBytes:16},{retainedBytes:500},{work:30}]) {
    const f = await fixture(['-P','/styles','-t','custom','--quiet'],{
      '/styles/custom.conf':'body_begin\n\t'+ 'X'.repeat(1000)+'\n',
    });
    Object.assign(f.context,{stdin:{[Symbol.asyncIterator]() { assert.fail('over-limit config must fail before stdin'); }}});
    assert.equal((await createUnrtfCommand({limits}).execute(f.context)).exitCode,1);
    assert.match(new TextDecoder().decode(Uint8Array.from(f.stderr)),/E_LIMIT/);
    assert.deepEqual(f.stdout,[]);
  }
});


test('custom personality aliases, escaping and empty overrides are rendered as data', async () => {
  const config = 'body_begin\n\t[\nbody_end\n\t]\nline_break\n\t\\n\n<U003C>\n\t&lt;\n62\n\t&gt;\n';
  const f = await fixture(['-P','.','-t','custom','--quiet'],{'/vfs/custom.conf':config});
  assert.equal((await createUnrtfCommand().execute(f.context)).exitCode,0);
  assert.equal(new TextDecoder().decode(Uint8Array.from(f.stdout)),'[&lt;A&gt;\nB]');
  const empty = await fixture(['--text','-P','.','--custom','--quiet'],{'/vfs/custom.conf':'body_begin\n'});
  assert.equal((await createUnrtfCommand().execute(empty.context)).exitCode,0);
  assert.equal(new TextDecoder().decode(Uint8Array.from(empty.stdout)),'<A>\nB');
});

test('personality read cancellation releases the VFS handle without acquiring stdin', async () => {
  const f = await fixture(['-P','.','--custom'],{'/vfs/custom.conf':''});
  const controller = new AbortController(), reason = new Error('cancel personality');
  let released = false;
  const release = f.context.fs.release.bind(f.context.fs);
  f.context.fs.release = async (...args) => { released = true; await release(...args); };
  f.context.fs.read = async () => { controller.abort(reason); throw reason; };
  Object.assign(f.context,{signal:controller.signal,stdin:{[Symbol.asyncIterator]() { assert.fail('must not acquire stdin'); }}});
  await assert.rejects(Promise.resolve(createUnrtfCommand().execute(f.context)),error => error === reason);
  await Promise.all(f.cleanups.map(cleanup => cleanup()));
  assert.equal(released,true);
});

test('custom personality input shares the shell input budget with the RTF document', async () => {
  const config = 'body_begin\n\tSTART\n';
  const f = await fixture(['-P','.','--custom','--quiet'],{'/vfs/custom.conf':config});
  const sizes:number[] = [];
  Object.assign(f.context,{inputBudget:{check(bytes:number) { sizes.push(bytes); }}});
  assert.equal((await createUnrtfCommand().execute(f.context)).exitCode,0);
  assert.deepEqual(sizes,[config.length,config.length+String.raw`{\rtf1 <A>\par B}`.length]);
  const limited = await fixture(['-P','.','--custom','--quiet'],{'/vfs/custom.conf':config});
  assert.equal((await createUnrtfCommand({limits:{outputBytes:1}}).execute(limited.context)).exitCode,1);
  assert.deepEqual(limited.stdout,[]);
  assert.match(new TextDecoder().decode(Uint8Array.from(limited.stderr)),/E_LIMIT.*outputBytes/);
});
