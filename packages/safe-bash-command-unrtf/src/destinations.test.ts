import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/fs/memory';
import { mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createCommandArguments, type CommandContext } from 'safe-bash-contracts/command';
import { createUnrtfCommand, unrtf, renderRtfSync, type UnrtfCommandOptions } from './index.js';

async function convert(input:string, args:string[], options?:UnrtfCommandOptions, existing?:string) {
  const fs = createMemoryFuseFileSystem(), stdout:number[] = [], stderr:number[] = [];
  await mkdirFusePath(fs,'/work');
  if (existing) await writeFuseFile(fs,'/work/pict001.png',new TextEncoder().encode(existing));
  const carrier = createCommandArguments(args);
  const context = {command:'unrtf',args:carrier.args,argumentValues:carrier,cwd:'/work',env:{},fs,
    signal:new AbortController().signal,
    stdin:(async function* () { for (const byte of new TextEncoder().encode(input)) yield Uint8Array.of(byte); })(),
    stdout:{async write(bytes:Uint8Array) { stdout.push(...bytes); }},
    stderr:{async write(bytes:Uint8Array) { stderr.push(...bytes); }},
  } as unknown as CommandContext;
  const result = options ? await unrtf(context,options) : await createUnrtfCommand().execute(context);
  return {fs,status:result.exitCode,output:new TextDecoder().decode(Uint8Array.from(stdout)),error:new TextDecoder().decode(Uint8Array.from(stderr))};
}
const metadata = String.raw`{\rtf1{\info{\title Quarterly}{\author Alice}}{\header HIDDEN}{\footer HIDDEN}Before}`;
// GNU UnRTF 0.21.10, archive pinned in contracts.ts, --text/--html --quiet.
const textReference = '\nTITLE: Quarterly\n\nAUTHOR: Alice\n\n-----------------\nBefore';
const htmlReference = '<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN">\n<html>\n<head>\n<meta http-equiv="content-type" content="text/html; charset=utf-8">\n<title>Quarterly</title>\n<meta name="author" content="Alice">\n</head>\n<body>Before</body>\n</html>\n';

test('GNU metadata matches the recorded reference through CLI, SDK and synchronous rendering', async () => {
  for (const [format,expected] of [['text',textReference],['html',htmlReference]]) {
    const settings = {profile:'gnu-0.21.10' as const,format:format!,quiet:true};
    for (const sdk of [false,true]) {
      const result = await convert(metadata,['--profile=gnu-0.21.10','--'+format,'--quiet'],sdk ? settings : undefined);
      assert.equal(result.status,0); assert.equal(result.error,''); assert.equal(result.output,expected);
    }
    assert.equal(renderRtfSync(new TextEncoder().encode(metadata),{...settings,signal:new AbortController().signal}),expected);
  }
});

test('embedded picture bytes export to cwd and the HTML refers to the generated filename', async () => {
  const input = String.raw`{\rtf1 Before{\pict\pngblip 89504e470d0a1a0a}After{\object SECRET}{\*\fldinst SECRET}}`;
  for (const sdk of [false,true]) {
    const result = await convert(input,['--html'],sdk ? {format:'html'} : undefined);
    assert.equal(result.status,0); assert.equal(result.error,'');
    assert.ok(result.output.includes('Before')); assert.ok(result.output.includes('After'));
    assert.ok(result.output.includes('<img src="pict001.png">')); assert.ok(!result.output.includes('SECRET'));
    assert.deepEqual(await readFuseFile(result.fs,'/work/pict001.png'),Uint8Array.of(137,80,78,71,13,10,26,10));
  }
});

test('binary images preserve raw delimiters and multiple image types get separate names', async () => {
  const result = await convert('{\\rtf1 A{\\pict\\pngblip\\bin5 {\\\r\u0000}}B{\\pict\\jpegblip ffd8ff}C}',['--html','--profile=gnu-0.21.10','--quiet']);
  assert.equal(result.status,0); assert.equal(result.error,'');
  assert.deepEqual(await readFuseFile(result.fs,'/work/pict001.png'),Uint8Array.of(123,92,13,0,125));
  assert.deepEqual(await readFuseFile(result.fs,'/work/pict002.jpg'),Uint8Array.of(255,216,255));
  assert.ok(result.output.includes('A<img src="pict001.png">B<img src="pict002.jpg">C'));
});

test('nopict has CLI and SDK parity without touching an existing image', async () => {
  const input = String.raw`{\rtf1 A{\pict\pngblip 8950}B}`;
  for (const args of [['--text','--nopict'],['--text','-n']]) {
    for (const sdk of [false,true]) {
      const result = await convert(input,args,sdk ? {format:'text',nopict:true} : undefined,'keep');
      assert.equal(result.status,0); assert.equal(result.error,''); assert.equal(result.output,'AB');
      assert.equal(new TextDecoder().decode(await readFuseFile(result.fs,'/work/pict001.png')),'keep');
    }
  }
});

test('image collisions fail without overwriting existing data or emitting a broken reference', async () => {
  const result = await convert(String.raw`{\rtf1 A{\pict\pngblip 8950}B}`,['--html'],undefined,'keep');
  assert.equal(result.status,1); assert.ok(result.error.includes('EEXIST'));
  assert.ok(!result.output.includes('<img'));
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs,'/work/pict001.png')),'keep');
});

test('malformed images and image quotas fail before creating files', async () => {
  for (const [payload,limits,code] of [
    ['895',{},'E_PARSE'],['zz',{},'E_PARSE'],['\\bin8 ab',{},'E_PARSE'],
    ['8950',{images:0},'E_LIMIT'],['8950',{imageBytes:1},'E_LIMIT'],
    ['\\bin2 ab',{binaryBytes:1},'E_LIMIT'],['8950',{outputBytes:1},'E_LIMIT'],
  ] as const) {
    const input = '{\\rtf1{\\pict\\pngblip '+payload+'}}';
    const result = await convert(input,[],{format:'text',limits});
    assert.equal(result.status,1); assert.ok(result.error.includes(code),result.error);
    await assert.rejects(readFuseFile(result.fs,'/work/pict001.png'),{code:'ENOENT'});
  }
});

test('metadata preserves Unicode, dates, counts and escaping while layout exclusions stay inert', async () => {
  const input = String.raw`{\rtf1{\info{\title <\u945?>}{\author A"&B}{\subject Search}{\revtim\yr2026\mo12\dy17}{\nofpages3}{\*\unknown SECRET}}{\header HIDDEN}{\headerl HIDDEN}{\headerr HIDDEN}{\headerf HIDDEN}{\footer HIDDEN}{\footerl HIDDEN}{\footerr HIDDEN}{\footerf HIDDEN}A{\b B}C}`;
  for (const profile of ['standards-strict','gnu-0.21.10'] as const) {
    const result = await convert(input,[],{format:'html',profile,quiet:true,noremap:profile === 'gnu-0.21.10'});
    assert.equal(result.status,0); assert.equal(result.error,'');
    assert.ok(result.output.includes(profile === 'gnu-0.21.10' ? '&lt;&alpha;&gt;' : '&lt;α&gt;'),result.output); assert.ok(result.output.includes('A&quot;&amp;B'));
    assert.ok(result.output.includes('Search')); assert.ok(result.output.includes('yr=2026 mo=12 dy=17'));
    assert.ok(result.output.includes(profile === 'gnu-0.21.10' ? 'name="rtf-nofpages" content="3"' : '<dt>nofpages</dt><dd>3</dd>'));
    assert.ok(!result.output.includes('SECRET')); assert.ok(!result.output.includes('HIDDEN'));
    assert.ok(result.output.includes(profile === 'gnu-0.21.10' ? 'A<b>B</b>C' : '<strong>B</strong>'));
  }
});

test('strict rendering preserves metadata in both streaming and synchronous projections', async () => {
  for (const format of ['text','html']) {
    const result = await convert(metadata,[],{format});
    assert.equal(result.status,0); assert.equal(result.error,'');
    assert.ok(result.output.includes('Quarterly')); assert.ok(result.output.includes('Alice'));
    assert.equal(renderRtfSync(new TextEncoder().encode(metadata),{format,signal:new AbortController().signal}),result.output);
  }
});

test('picture-only table cells preserve their structure in both HTML renderers', async () => {
  for (const profile of ['standards-strict','gnu-0.21.10'] as const) {
    const result = await convert(String.raw`{\rtf1\trowd{\pict\pngblip 8950}\cell\row}`,[],{format:'html',profile,quiet:true});
    assert.equal(result.status,0); assert.equal(result.error,'');
    assert.ok(result.output.includes('<tr><td><img src="pict001.png"></td>'));
  }
});

test('synchronous picture writers receive bytes and share image output limits', () => {
  const input = new TextEncoder().encode(String.raw`{\rtf1 A{\pict\pngblip 8950}B}`);
  for (const profile of ['standards-strict','gnu-0.21.10'] as const) {
    const files = new Map<string,Uint8Array>();
    const output = renderRtfSync(input,{format:'html',profile,signal:new AbortController().signal,
      writePicture(name,data) { files.set(name,data); },
    });
    assert.ok(output.includes('<img src="pict001.png">'));
    assert.deepEqual(files.get('pict001.png'),Uint8Array.of(137,80));
  }
});
