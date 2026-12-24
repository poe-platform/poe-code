import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { unzipSync } from 'fflate';
import { interruptPandocLoops } from '../dist/wasm.js';

const target = new URL('../dist/runtime/', import.meta.url);
const digest = '0a8b2878dd7eb446387f52fc3b2fc5a51c2ce507c745a49900e597c13958b27c';
const revision = createHash('sha256').update(digest).update(await readFile(new URL('../dist/wasm.js', import.meta.url))).digest('hex');
let current;
try { current = JSON.parse(await readFile(new URL('sha256', target), 'utf8')); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
if (current?.revision === revision) {
  for (const [name, hash] of Object.entries(current.files)) {
    if (createHash('sha256').update(await readFile(new URL(name, target))).digest('hex') !== hash) throw new Error(`Pandoc asset integrity mismatch: ${name}`);
  }
} else {
  const response = await fetch('https://github.com/jgm/pandoc/releases/download/3.15/pandoc-3.15-wasm.zip');
  if (!response.ok) throw new Error(`Pandoc runtime download failed: ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('Pandoc runtime integrity mismatch');
  const archive = unzipSync(bytes);
  await mkdir(target, { recursive: true });
  const files = {};
  for (const name of ['pandoc.wasm', 'COPYRIGHT', 'COPYING.md']) {
    const original = archive['pandoc-3.15-wasm/' + name];
    if (!original) throw new Error(`Pandoc runtime is missing ${name}`);
    const payload = name === 'pandoc.wasm' ? interruptPandocLoops(original) : original;
    await writeFile(new URL(name, target), payload);
    files[name] = createHash('sha256').update(payload).digest('hex');
  }
  await writeFile(new URL('sha256', target), JSON.stringify({ revision, files }));
}
