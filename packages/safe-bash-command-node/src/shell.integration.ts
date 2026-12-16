import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { Shell } from '../../safe-bash/src/shell/shell.js';
import { standardCommands } from '../../safe-bash/src/commands/index.js';
import { nodeCommands } from './commands/node/index.js';
import { rsvgConvertCommands } from '../../safe-bash-command-rsvg-convert/src/index.js';
import { readZipArchiveEntries } from '@poe-code/office-package/zip-sync';
import { reactDom, reactIcons, pptxgenjs, docx } from '@poe-platform/safe-bash-node-libraries';

test('QuickJS evaluates modern JavaScript without ambient host capabilities', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(standardCommands()).use(nodeCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec(`node -p 'JSON.stringify([2n ** 10n + "", typeof fetch, typeof process.binding])'`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '["1024","undefined","undefined"]\n');
});

test('script, CommonJS modules, and binary data use the same safe-fs as the shell', async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/module.cjs', new TextEncoder().encode('module.exports = 42;'));
  await writeFuseFile(fs, '/main.cjs', new TextEncoder().encode(`
    const fs = require('node:fs');
    fs.writeFileSync('/result', Buffer.from([0, 255, require('./module.cjs')]));
    console.log(fs.readFileSync('/result')[1], process.argv[2]);
  `));
  const shell = new Shell({ fs }).use(standardCommands()).use(nodeCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec('node /main.cjs hello');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '255 hello\n');
  assert.deepEqual(await readFuseFile(fs, '/result'), new Uint8Array([0, 255, 42]));
});

test('child_process dispatches shell syntax and literal argv through safe-bash', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(standardCommands()).use(nodeCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec(`node -e 'const cp = require("node:child_process"); console.log(cp.execSync("printf hello | cat", {encoding:"utf8"})); console.log(cp.execFileSync("printf", ["%s", "a; echo unsafe"], {encoding:"utf8"}));'`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'hello\na; echo unsafe\n');
});

test('binary stdin and stdout survive shell pipelines and redirects', async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = Uint8Array.of(0, 255, 128, 65, 10);
  await writeFuseFile(fs, '/input', bytes);
  const shell = new Shell({ fs }).use(standardCommands()).use(nodeCommands());
  try {
    const result = await shell.exec(`cat /input | node -e 'process.stdout.write(require("fs").readFileSync(0))' | cat > /output`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(fs, '/output'), bytes);
  } finally { await shell.dispose(); }
});

test('streaming zlib preserves binary shell input through compression and filesystem redirects',async t=>{
  const fs=createMemoryFuseFileSystem(),bytes=Uint8Array.from({length:150000},(_,i)=>i%251);
  await writeFuseFile(fs,'/input',bytes);
  const shell=new Shell({fs}).use(standardCommands()).use(nodeCommands());
  t.after(async()=>{await shell.dispose();await fs.destroy();});
  const encoded=await shell.exec(`cat /input | node -e 'process.stdin.pipe(require("zlib").createGzip()).pipe(process.stdout)' | cat > /archive.gz`);
  assert.equal(encoded.exitCode,0,encoded.stderr);
  assert.deepEqual(new Uint8Array(gunzipSync(await readFuseFile(fs,'/archive.gz'))),bytes);
  const decoded=await shell.exec(`cat /archive.gz | node -e 'process.stdin.pipe(require("zlib").createGunzip()).pipe(process.stdout)' | cat > /roundtrip`);
  assert.equal(decoded.exitCode,0,decoded.stderr);
  assert.deepEqual(await readFuseFile(fs,'/roundtrip'),bytes);
});

test('a DOCX generator reads piped JSON and streams its binary document through shell redirects', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/config.json', new TextEncoder().encode(JSON.stringify({text:'Piped report — café 😀'})));
  await writeFuseFile(fs, '/generate.mjs', new TextEncoder().encode(`
    import {Document,Packer,Paragraph} from 'docx';
    import {pipeline} from 'node:stream/promises';
    let input='';process.stdin.setEncoding('utf8');
    for await(const chunk of process.stdin)input+=chunk;
    const {text}=JSON.parse(input);
    await pipeline(Packer.toStream(new Document({sections:[{children:[new Paragraph(text)]}]})),process.stdout);
  `));
  const shell = new Shell({fs}).use(standardCommands()).use(nodeCommands({libraries:[docx]}));
  try {
    const result = await shell.exec('cat /config.json | node /generate.mjs | cat > /report.docx');
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stdout,'');
    const entries=readZipArchiveEntries(await readFuseFile(fs,'/report.docx'));
    assert.match(new TextDecoder().decode(entries.get('word/document.xml')),/Piped report — café 😀/);
  } finally {await shell.dispose();}
});

test('child input, cwd and environment reach the real shell without changing its parent', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/child.cjs', new TextEncoder().encode(`
    const cp = require('child_process');
    const fs = require('fs');
    fs.mkdirSync('/work');
    process.env.MARK = 'guest';
    cp.execSync('cat > result; printf "%s" "$MARK" > env', {cwd:'/work',input:Buffer.from([0,255,128])});
    console.log(cp.execSync('printf "%s:%s" "$ONLY" "$MARK"', {env:{ONLY:'replacement'},encoding:'utf8'}));
    try { cp.execSync('printf out; printf err >&2; exit 7', {encoding:'utf8'}); }
    catch(e) { console.log(e.status, e.stdout, e.stderr); }
    console.log(process.cwd());
    process.chdir('/work');
    fs.writeFileSync('after-chdir', 'changed');
    process.stdout.write(cp.execSync('pwd'));
  `));
  const shell = new Shell({ fs, env: { MARK: 'parent' } }).use(standardCommands()).use(nodeCommands());
  try {
    const result = await shell.exec('node /child.cjs; printf "%s:" "$MARK"; pwd');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'replacement:\n7 out err\n/\n/work\nparent:/\n');
    assert.equal(result.stderr, 'err');
    assert.deepEqual(await readFuseFile(fs, '/work/result'), Uint8Array.of(0, 255, 128));
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/work/env')), 'guest');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/work/after-chdir')), 'changed');
  } finally { await shell.dispose(); }
});

test('stdin scripts and guest failures report the correct status', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(standardCommands()).use(nodeCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec(`printf 'console.log(6*7)' | node`);
  assert.equal(result.stdout, '42\n');
  assert.equal((await shell.exec(`node -e 'throw new Error("guest failure")'`)).exitCode, 1);
  assert.equal((await shell.exec(`node -e 'process.exitCode = 7'`)).exitCode, 7);
});

test('bounds terminate infinite execution and excessive output', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(standardCommands()).use(nodeCommands({limits:{timeoutMs:100, outputBytes:100}}));
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  assert.notEqual((await shell.exec(`node -e 'while(true) {}'`)).exitCode, 0);
  assert.notEqual((await shell.exec(`node -e 'console.log("x".repeat(101))'`)).exitCode, 0);
});

test('filesystem errors retain codes and unavailable native modules fail closed', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(standardCommands()).use(nodeCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec(`node -e 'try {require("fs").readFileSync("/absent")} catch(e) { console.log(e.code) }'`);
  assert.equal(result.stdout, 'ENOENT\n');
  assert.notEqual((await shell.exec(`node -e 'require("node:net")'`)).exitCode, 0);
});

test('React SVG icons render through the shell and become PptxGenJS slide images', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/slides.cjs', new TextEncoder().encode(`
    const React = require('react');
    const { renderToStaticMarkup } = require('react-dom/server');
    const { FaCheckCircle } = require('react-icons/fa');
    const PptxGenJS = require('pptxgenjs');
    const fs = require('fs');
    (async () => {
      const svg = renderToStaticMarkup(React.createElement(FaCheckCircle, { color: '#247a42', size: 96 }));
      fs.writeFileSync('/check.svg', svg);
      require('child_process').execFileSync('rsvg-convert', ['-o', '/check.png', '/check.svg']);
      const deck = new PptxGenJS();
      const slide = deck.addSlide();
      slide.addText('Verified icon', { x: 0.5, y: 0.5, w: 5, h: 0.5 });
      slide.addImage({ path: '/check.png', x: 1, y: 1.5, w: 2, h: 2 });
      await deck.writeFile({ fileName: '/icons.pptx' });
    })()
  `));
  const shell = new Shell({ fs: fs }).use(standardCommands()).use(rsvgConvertCommands()).use(nodeCommands({ libraries: [reactDom, reactIcons, pptxgenjs] }));
  try {
    const result = await shell.exec('node /slides.cjs');
    assert.equal(result.exitCode, 0, result.stderr);
    const png = await readFuseFile(fs, '/check.png');
    assert.deepEqual(png.subarray(0, 8), new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]));
    const size = new DataView(png.buffer, png.byteOffset, png.byteLength);
    assert.equal(size.getUint32(16), 96);
    assert.equal(size.getUint32(20), 96);
    const entries = readZipArchiveEntries(await readFuseFile(fs, '/icons.pptx'));
    const media = [...entries].find(([name]) => name.startsWith('ppt/media/') && name.endsWith('.png'));
    assert.ok(media);
    assert.deepEqual(media[1], png);
  } finally { await shell.dispose(); }
});

test('asynchronous children share the shell filesystem, stdin, status and timer scheduler', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs}).use(standardCommands()).use(nodeCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec(`node -e '
    const cp = require("child_process");
    const child = cp.spawn("cat");
    child.stdout.pipe(process.stdout);
    child.on("close", code => {
      console.log("close", code);
      cp.exec("printf saved > /child-result; printf err >&2; exit 7", (error, out, err) => console.log(error.code, err));
    });
    setImmediate(() => child.stdin.end("streamed\\n"));
    process.on("beforeExit", () => console.log(require("fs").readFileSync("/child-result", "utf8")));
  '`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'streamed\nclose 0\n7 err\nsaved\n');
  assert.equal(result.stderr, '');
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/child-result')), 'saved');
});
