import { readFile, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeBuild } from '../../safe-bash-media-wasm/scripts/native-build.mjs';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const build = await nativeBuild('xmllint-wasm');
const sources = JSON.parse(await readFile(new URL('./sources.json', import.meta.url), 'utf8'));
for (const entry of sources) await build.source(entry);
const { root, run, env, emscripten } = build;
const destination = join(packageRoot, 'dist/runtime');
await mkdir(destination, { recursive: true });
Object.assign(env, { CFLAGS: '-O2' });
const directory = join(root, 'libxml2-2.13.8');
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/cancellation-poll.patch')]);
run('./configure', ['--host=wasm32-unknown-emscripten', '--disable-shared', '--enable-static',
  '--without-python', '--without-http', '--without-ftp', '--without-zlib', '--without-lzma',
  '--without-iconv', '--without-threads', '--without-modules', '--without-readline'], directory);
run('make', ['-j4', 'libxml2.la'], directory);
run(join(emscripten, 'emcc'), ['-O2', 'xmllint.c', '.libs/libxml2.a', '-Iinclude', '-I.',
  '-sMODULARIZE=1', '-sEXPORT_NAME=createMedia', '-sENVIRONMENT=web,worker,node',
  '-sINVOKE_RUN=0', '-sEXIT_RUNTIME=1', '-sALLOW_MEMORY_GROWTH=1', '-sIMPORTED_MEMORY=1',
  '-sINITIAL_MEMORY=33554432', '-sMAXIMUM_MEMORY=268435456', '-sSTACK_SIZE=2097152',
  '-sEXPORTED_RUNTIME_METHODS=SYSCALLS,HEAPU8,mmapAlloc,FS,callMain,ENV',
  '-sEXPORTED_FUNCTIONS=_main,_free', '-sFORCE_FILESYSTEM=1', '-o', join(destination, 'xmllint.cjs')], directory);
const notices = [await readFile(join(directory, 'Copyright'), 'utf8')];
for (const name of ['dict.c', 'list.c']) {
  const source = await readFile(join(directory, name), 'utf8');
  notices.push(source.slice(0, source.indexOf('*/') + 2));
}
notices.push(await readFile(join(emscripten, 'LICENSE'), 'utf8'));
await writeFile(join(destination, 'THIRD_PARTY_LICENSES.txt'), notices.join('\n\n'));
await rm(root, { recursive: true, force: true });
