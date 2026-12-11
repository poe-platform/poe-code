import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { x } from 'tar';

const target = new URL('../dist/runtime/', import.meta.url);
const digest = '6c24914c201019e8b39ee132d02dd96ff79e50a515621a6927b44cbcde5d9766';
let current;
try { current = await readFile(new URL('sha256', target), 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
if (current !== digest) {
  const response = await fetch('https://github.com/ruby/ruby.wasm/releases/download/2.10.1/ruby-4.0-wasm32-unknown-wasip1-full.tar.gz');
  if (!response.ok) throw new Error(`Ruby runtime download failed: ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('Ruby runtime integrity mismatch');
  await rm(target, { recursive: true, force: true });
  await mkdir(target, { recursive: true });
  const prefix = 'ruby-4.0-wasm32-unknown-wasip1-full/usr/local/';
  await pipeline(Readable.from([bytes]), x({ cwd: fileURLToPath(target), strip: 1,
    filter: path => path.startsWith(prefix + 'lib/') || path === prefix + 'bin/ruby' }));
  await rename(new URL('usr/local/bin/ruby', target), new URL('ruby.wasm', target));
  await writeFile(new URL('sha256', target), digest);
}
