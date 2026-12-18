import { readFile, mkdir, copyFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeBuild } from '../../safe-bash-media-wasm/scripts/native-build.mjs';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const build = await nativeBuild('ffmpeg-wasm');
const sources = JSON.parse(await readFile(new URL('./sources.json', import.meta.url), 'utf8'));
for (const entry of sources) await build.source(entry);
const { root, prefix, run, env, emscripten } = build;
Object.assign(env, { CFLAGS: '-O2 -pthread', CXXFLAGS: '-O2 -pthread' });
const zlib = join(root, 'zlib-1.3.1');
run('./configure', ['--prefix=' + prefix, '--static'], zlib);
run('make', ['-j4'], zlib);
run('make', ['install'], zlib);
for (const [name, flags] of [
  ['x264-c24e06c2e184345ceb33eb20a15d1024d9fd3497', ['--host=wasm32-unknown-linux', '--enable-static', '--disable-cli', '--disable-thread', '--disable-asm', '--disable-opencl', '--bit-depth=all', '--chroma-format=all', '--extra-cflags=-O2 -pthread', '--extra-ldflags=-pthread']],
  ['lame-3.100', ['--disable-frontend', '--disable-decoder', '--disable-asm']],
  ['libogg-1.3.5', []],
  ['libvorbis-1.3.7', ['--with-ogg=' + prefix]],
  ['opus-1.5.2', ['--disable-intrinsics', '--disable-rtcd', '--disable-extra-programs', '--disable-doc', '--disable-dred', '--disable-osce']],
]) {
  const directory = join(root, name);
  console.log('Building ' + name);
  run('./configure', ['--prefix=' + prefix, ...flags,
    ...(name.startsWith('x264') ? [] : ['--host=wasm32-unknown-none', '--disable-shared', '--enable-static'])], directory);
  run('make', ['-j4'], directory);
  run('make', ['install'], directory);
}
const directory = join(root, 'ffmpeg-8.0.1');
const link = ['--pre-js', join(packageRoot, 'scripts/thread-bootstrap.js'), '--js-library', join(packageRoot, 'scripts/thread-cpu.js'),
  '-O2', '-pthread', '-sMODULARIZE=1', '-sEXPORT_NAME=createMedia', '-sENVIRONMENT=node', '-sINVOKE_RUN=0', '-sEXIT_RUNTIME=1',
  '-sPROXY_TO_PTHREAD=1', '-sPTHREAD_POOL_SIZE=8', '-sPTHREAD_POOL_SIZE_STRICT=2', '-sALLOW_MEMORY_GROWTH=1',
  '-sINITIAL_MEMORY=33554432', '-sMAXIMUM_MEMORY=268435456', '-sSTACK_SIZE=2097152', '-sDEFAULT_PTHREAD_STACK_SIZE=1048576',
  '-sEXPORTED_RUNTIME_METHODS=SYSCALLS,HEAPU8,mmapAlloc,FS,callMain,PThread,ENV', '-sEXPORTED_FUNCTIONS=_main,_free', '-sFORCE_FILESYSTEM=1', '-L' + join(prefix, 'lib')];
console.log('Building FFmpeg 8.0.1');
run('./configure', ['--cc=emcc', '--cxx=em++', '--ar=emar', '--ranlib=emranlib', '--nm=emnm',
  '--arch=wasm32', '--target-os=none', '--enable-cross-compile', '--disable-asm', '--disable-x86asm', '--disable-doc',
  '--disable-debug', '--disable-autodetect', '--disable-network', '--disable-indevs', '--enable-indev=lavfi', '--disable-outdevs',
  '--disable-ffplay', '--enable-pthreads', '--pkg-config-flags=--static', '--enable-gpl', '--enable-libx264',
  '--enable-libmp3lame', '--enable-libvorbis', '--enable-libopus', '--enable-zlib', '--extra-cflags=-O2 -pthread -I' + join(prefix, 'include'),
  '--extra-ldflags=' + link.join(' '), '--progs-suffix=.js', '--disable-stripping'], directory);
run('make', ['-j4', 'ffmpeg.js', 'ffprobe.js'], directory);
const destination = join(packageRoot, 'dist/runtime');
await mkdir(destination, { recursive: true });
for (const name of ['ffmpeg', 'ffprobe']) {
  await copyFile(join(directory, name + '.js'), join(destination, name + '.cjs'));
  await copyFile(join(directory, name + '.wasm'), join(destination, name + '.wasm'));
}
const notices = await Promise.all(['ffmpeg-8.0.1/COPYING.GPLv2', 'x264-c24e06c2e184345ceb33eb20a15d1024d9fd3497/COPYING',
  'lame-3.100/COPYING', 'libogg-1.3.5/COPYING', 'libvorbis-1.3.7/COPYING', 'opus-1.5.2/COPYING', 'zlib-1.3.1/README']
  .map(async name => name + '\n\n' + await readFile(join(root, name), 'utf8')));
notices.push(await readFile(join(emscripten, 'LICENSE'), 'utf8'));
await writeFile(join(destination, 'THIRD_PARTY_LICENSES.txt'), notices.join('\n\n'));
console.log('Prepared FFmpeg runtime; build directory: ' + root);
