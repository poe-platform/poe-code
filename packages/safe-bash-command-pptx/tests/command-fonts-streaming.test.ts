import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, writeFuseFile } from '@poe-code/safe-fs';
import { createPptxCommandEngine } from '../src/command-engine.js';
import { storedArchive } from '../../safe-bash-presentation-engine/tests/fixtures/archive.js';
const encode = (text: string) => new TextEncoder().encode(text);
function deck(payload: string) {
  return storedArchive([
    {name:'[Content_Types].xml',bytes:encode('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="bin" ContentType="application/x-fontdata"/><Default Extension="xml" ContentType="application/xml"/></Types>')},
    {name:'object.bin',bytes:encode(payload)},
    {name:'deck.xml',bytes:encode('<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:embeddedFontLst><p:embeddedFont><p:font typeface="'+payload+'"/><p:regular r:id="font"/></p:embeddedFont></p:embeddedFontLst></p:presentation>')},
    {name:'_rels/deck.xml.rels',bytes:encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="font" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/font" Target="object.bin"/></Relationships>')},
    {name:'_rels/.rels',bytes:encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="o" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/font" Target="object.bin"/><Relationship Id="main" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="deck.xml"/></Relationships>')},
    {name:'_rels/object.bin.rels',bytes:encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="external" Type="urn:external" TargetMode="External" Target="https://example.com/'+payload+'"/></Relationships>')}
  ]);
}
for (const json of [false,true]) it(`streams font inventory, json=${json}`, async()=> {
 const bytes=deck('payload'),fs=createMemoryFuseFileSystem(),signal=new AbortController().signal,engine=createPptxCommandEngine(),chunks:Uint8Array[]=[];
 const args=['fonts','list','/deck.pptx',...(json?['--json']:[])].map(encode);
 const expected=await engine.execute({args,signal,readInput:async()=>bytes});
 const result=await engine.execute({args,signal,readInput:async()=>{throw new Error('whole input forbidden');},streaming:{workingStorage:{fs,directory:'/',cacheBytes:16384},openInput:async()=>({size:bytes.length,async read(p,n){return bytes.subarray(p,p+n);},async *stream(){yield bytes;}}),stdout:{async write(bytes){chunks.push(new Uint8Array(bytes));}},stderr:{async write(){throw new Error('unexpected stderr');}}}});
 expect(result.exitCode).toBe(expected.exitCode);expect(Buffer.concat([...chunks,result.stdout])).toEqual(Buffer.from(expected.stdout));expect(result.stderr).toEqual(expected.stderr);expect(await readFuseDirectory(fs, '/')).toEqual([]);
});
for (const mode of ['success', 'limit', 'sink', 'cancel', 'storage'] as const) it(`stages font inventory output with bounded caller IO and cleanup: ${mode}`, async () => {
  const bytes = deck('x'.repeat(80000));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(); let written = 0, outstanding = 0, peak = 0, handles = 0;
  const native = fs, createAnonymous = native.createAnonymous!.bind(native), write = native.write!.bind(native), release = native.release.bind(native);
  native.createAnonymous = async (...args) => { const entry = await createAnonymous(...args); handles++; return entry; };
  native.write = async (...args) => {
    if (mode === 'storage') throw new Error('injected storage failure');
    const length = args[3].length; written += length; outstanding += length; peak = Math.max(peak, outstanding);
    try { await Promise.resolve(); return await write(...args); } finally { outstanding -= length; }
  };
  native.release = async (...args) => { handles--; await release(...args); };
  const engine = createPptxCommandEngine(mode === 'limit' ? { maxOutputBytes: 100 } : {}), args = ['fonts', 'list', '/deck.pptx', '--json'].map(encode), chunks: Uint8Array[] = [], reused = new Uint8Array(16384);
  const execution = engine.execute({ args, signal: controller.signal, readInput: async () => { throw new Error('buffered input forbidden'); }, streaming: {
    workingStorage: { fs, directory: '/', cacheBytes: 16384 }, openInput: async () => ({ size: bytes.length, async read(p, n) { const size = Math.min(n, reused.length, bytes.length - p); reused.set(bytes.subarray(p, p + size)); return reused.subarray(0, size); },
      async *stream() { for (let p = 0; p < bytes.length; p += reused.length) { const size = Math.min(reused.length, bytes.length - p); reused.set(bytes.subarray(p, p + size)); yield reused.subarray(0, size); reused.fill(255); } } }),
    stdout: { async write(bytes) { if (mode === 'sink') throw new Error('injected sink failure'); if (mode === 'cancel') controller.abort(); await Promise.resolve(); expect(bytes.length).toBeLessThanOrEqual(16384); chunks.push(new Uint8Array(bytes)); } }, stderr: { async write() { throw new Error('unexpected diagnostics'); } }
  } });
  if (mode === 'sink') await expect(execution).rejects.toThrow('injected sink failure');
  else if (mode === 'cancel') await expect(execution).rejects.toMatchObject({ code: 'cancelled' });
  else {
    const result = await execution;
    if (mode === 'storage') { expect(result.exitCode).toBe(3); expect(chunks).toEqual([]); }
    else {
      const expected = await engine.execute({ args, signal: controller.signal, readInput: async () => bytes });
      expect(result.exitCode).toBe(expected.exitCode); expect(Buffer.concat([...chunks, result.stdout])).toEqual(Buffer.from(expected.stdout));
      expect(written).toBeGreaterThan(16384 * 4); expect(peak).toBeLessThanOrEqual(16384); if (mode === 'limit') expect(chunks).toEqual([]);
    }
  }
  expect(handles).toBe(0); expect(await readFuseDirectory(fs, '/')).toEqual([]);
});

for (const stdin of [false, true]) it(`routes the default adapter through retained input, stdin=${stdin}`, async () => {
  const { createPptxCommand } = await import('../src/index.js');
  const { createCommandArguments } = await import('safe-bash-contracts');
  const owner = createMemoryFuseFileSystem(), bytes = deck('payload');
  await writeFuseFile(owner, '/deck.pptx', bytes); await mkdirFusePath(owner, '/scratch'); let retained = 0;
  const fs = owner, native = fs, open = native.open.bind(native);
  native.open = async (...args) => { retained++; return open(...args); };
  const args = createCommandArguments(['fonts', 'list', stdin ? '-' : '/deck.pptx', '--json']), chunks: Uint8Array[] = [];
  const result = await createPptxCommand().execute({ command: 'pptx', args: args.args, argumentValues: args, cwd: '/', env: { TMPDIR: '/scratch' }, fs, signal: new AbortController().signal,
    stdin: (async function* () { if (stdin) yield bytes; })(), stdout: { async write(bytes) { chunks.push(new Uint8Array(bytes)); } }, stderr: { async write() { throw new Error('unexpected diagnostic'); } } });
  expect(result.exitCode, Buffer.concat(chunks).toString()).toBe(0); if (!stdin) expect(retained).toBeGreaterThan(0);
  expect(JSON.parse(Buffer.concat(chunks).toString())).toMatchObject({ ok: true, data: { fonts: [{ kind: 'font' }] } });
  expect(await readFuseDirectory(owner, '/scratch')).toEqual([]);
});

