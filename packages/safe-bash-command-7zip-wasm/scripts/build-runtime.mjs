import { readFile, mkdir, writeFile, rm, copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeBuild } from '../../safe-bash-media-wasm/scripts/native-build.mjs';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const build = await nativeBuild('7zip-wasm');
const sources = JSON.parse(await readFile(new URL('./sources.json', import.meta.url), 'utf8'));
for (const entry of sources) await build.source(entry);
const { root, run, emscripten } = build;
const destination = join(packageRoot, 'dist/runtime');
await mkdir(destination, { recursive: true });
const link = ['-O2', '-fexceptions', '-sMODULARIZE=1', '-sEXPORT_NAME=createMedia', '-sENVIRONMENT=web,worker,node',
  '-sINVOKE_RUN=0', '-sEXIT_RUNTIME=1', '-sALLOW_MEMORY_GROWTH=1', '-sIMPORTED_MEMORY=1',
  '-sINITIAL_MEMORY=33554432', '-sMAXIMUM_MEMORY=536870912', '-sSTACK_SIZE=2097152',
  '-sEXPORTED_RUNTIME_METHODS=SYSCALLS,HEAPU8,mmapAlloc,FS,callMain,ENV', '-sEXPORTED_FUNCTIONS=_main,_free', '-sFORCE_FILESYSTEM=1'];
const source = join(root, '7zip-25.01');
const objects = join(root, 'objects');
for (const patch of ['wasm-memory.patch', 'secure-random.patch']) {
  run('patch', ['--batch', '--directory', source, '-p1', '-i', join(packageRoot, 'scripts', patch)]);
}
// Use upstream's single-threaded full console build, without native assembly.
run('make', ['-f', 'makefile.gcc', '-j4', 'ST_MODE=1', 'PROG=7zz.cjs', 'O=' + objects,
  'CC=' + join(emscripten, 'emcc'), 'CXX=' + join(emscripten, 'em++'),
  'CXXFLAGS_EXTRA=-fexceptions', 'LFLAGS_NOEXECSTACK=', 'LFLAGS_STRIP=', 'LIB2=',
  'LDFLAGS=' + [...link, join(packageRoot, 'scripts/hard-link.c')].join(' ')], join(source, 'CPP/7zip/Bundles/Alone2'));
for (const filename of ['7zz.cjs', '7zz.wasm']) await copyFile(join(objects, filename), join(destination, filename));
const licenses = ['DOC/License.txt', 'DOC/copying.txt', 'DOC/unRarLicense.txt'];
const notices = await Promise.all(licenses.map(async name => '7zip-25.01/' + name + '\n\n' + await readFile(join(source, name), 'utf8')));
notices.push(await readFile(join(emscripten, 'LICENSE'), 'utf8'));
await writeFile(join(destination, 'THIRD_PARTY_LICENSES.txt'), notices.join('\n\n'));
await rm(root, { recursive: true, force: true });
