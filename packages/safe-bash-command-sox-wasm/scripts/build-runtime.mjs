import { readFile, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeBuild } from '../../safe-bash-media-wasm/scripts/native-build.mjs';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const build = await nativeBuild('sox-wasm');
const sources = JSON.parse(await readFile(new URL('./sources.json', import.meta.url), 'utf8'));
for (const entry of sources) await build.source(entry);
const { root, prefix, run, env, emscripten } = build;
const destination = join(packageRoot, 'dist/runtime');
await mkdir(destination, { recursive: true });
Object.assign(env, { CFLAGS: '-O2', CXXFLAGS: '-O2 -fexceptions', CPPFLAGS: '-I' + join(prefix, 'include'),
  LDFLAGS: '-L' + join(prefix, 'lib'), PKG_CONFIG_PATH: join(prefix, 'lib/pkgconfig') });
const link = ['-O2', '-sMODULARIZE=1', '-sEXPORT_NAME=createMedia', '-sENVIRONMENT=web,worker,node',
  '-sINVOKE_RUN=0', '-sEXIT_RUNTIME=1', '-sALLOW_MEMORY_GROWTH=1', '-sIMPORTED_MEMORY=1',
  '-sINITIAL_MEMORY=33554432', '-sMAXIMUM_MEMORY=268435456', '-sSTACK_SIZE=2097152',
  '-sEXPORTED_RUNTIME_METHODS=SYSCALLS,HEAPU8,mmapAlloc,FS,callMain,ENV', '-sEXPORTED_FUNCTIONS=_main,_free', '-sFORCE_FILESYSTEM=1'];
for (const name of ['zlib-1.3.1', 'libpng-1.6.53', 'libogg-1.3.5', 'libvorbis-1.3.7']) {
  const directory = join(root, name);
  run('./configure', ['--prefix=' + prefix, ...(name.startsWith('zlib') ? ['--static']
    : ['--host=wasm32-unknown-none', '--disable-shared', '--enable-static'])], directory);
  run('make', ['-j4'], directory); run('make', ['install'], directory);
}
const flac = join(root, 'flac-1.5.0');
run('./configure', ['--prefix=' + prefix, '--host=wasm32-unknown-none', '--disable-shared', '--enable-static',
  '--disable-cpplibs', '--disable-programs', '--disable-examples', '--disable-ogg', '--disable-asm-optimizations', '--disable-doxygen-docs'], flac);
run('make', ['-j4'], flac); run('make', ['install'], flac);
const directory = join(root, 'sox-14.4.2');
run('patch', ['--batch', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/stdio.patch')]);
run('patch', ['--batch', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/stdin-detection.patch')]);
run('patch', ['--batch', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/processing-errors.patch')]);
env.ac_cv_func_popen = 'no';
run('./configure', ['--prefix=' + prefix, '--host=wasm32-unknown-none', '--disable-shared', '--enable-static',
  '--disable-openmp', '--without-libltdl', '--without-magic', '--with-png', '--without-ladspa',
  '--without-alsa', '--without-ao', '--without-pulseaudio', '--without-coreaudio', '--without-sndio',
  '--without-oss', '--without-sunaudio', '--without-waveaudio', '--without-mad', '--without-lame',
  '--without-twolame', '--without-id3tag', '--with-oggvorbis', '--without-opus', '--without-amrwb',
  '--without-amrnb', '--without-wavpack', '--without-sndfile', '--with-flac'], directory);
run('make', ['-C', 'libgsm', '-j4'], directory);
run('make', ['-C', 'lpc10', '-j4'], directory);
run('make', ['-C', 'src', '-j4', 'libsox.la', 'sox.o'], directory);
run(join(emscripten, 'emcc'), [...link, join(directory, 'src/sox.o'), join(directory, 'src/.libs/libsox.a'),
  join(prefix, 'lib/libvorbisfile.a'), join(prefix, 'lib/libvorbisenc.a'),
  join(prefix, 'lib/libvorbis.a'), join(prefix, 'lib/libogg.a'), join(prefix, 'lib/libFLAC.a'), join(prefix, 'lib/libpng16.a'), join(prefix, 'lib/libz.a'),
  '-lm', '-o', join(destination, 'sox.cjs')]);
const licenses = ['sox-14.4.2/COPYING', 'sox-14.4.2/LICENSE.GPL', 'sox-14.4.2/LICENSE.LGPL',
  'libogg-1.3.5/COPYING', 'libvorbis-1.3.7/COPYING', 'flac-1.5.0/COPYING.Xiph', 'zlib-1.3.1/README', 'libpng-1.6.53/LICENSE'];
const notices = await Promise.all(licenses.map(async name => name + '\n\n' + await readFile(join(root, name), 'utf8')));
notices.push(await readFile(join(emscripten, 'LICENSE'), 'utf8'));
// The bundled GSM code refers to this notice from its original maintainers.
notices.push(await readFile(new URL('./GSM-COPYRIGHT', import.meta.url), 'utf8'));
await writeFile(join(destination, 'THIRD_PARTY_LICENSES.txt'), notices.join('\n\n'));
await rm(root, { recursive: true, force: true });
