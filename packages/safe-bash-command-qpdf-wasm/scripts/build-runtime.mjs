import { readFile, mkdir, copyFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeBuild } from '../../safe-bash-media-wasm/scripts/native-build.mjs';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const build = await nativeBuild('qpdf-wasm');
const sources = JSON.parse(await readFile(new URL('./sources.json', import.meta.url), 'utf8'));
for (const entry of sources) await build.source(entry);
const { root, prefix, run, env, emscripten } = build;
const destination = join(packageRoot, 'dist/runtime');
await mkdir(destination, { recursive: true });
Object.assign(env, { CFLAGS: '-O2', CXXFLAGS: '-O2 -fexceptions', CPPFLAGS: '-I' + join(prefix, 'include'), LDFLAGS: '-L' + join(prefix, 'lib') });
const link = ['-O2', '-sMODULARIZE=1', '-sEXPORT_NAME=createMedia', '-sENVIRONMENT=web,worker,node',
  '-sINVOKE_RUN=0', '-sEXIT_RUNTIME=1', '-sALLOW_MEMORY_GROWTH=1', '-sIMPORTED_MEMORY=1',
  '-sINITIAL_MEMORY=33554432', '-sMAXIMUM_MEMORY=268435456', '-sSTACK_SIZE=2097152',
  '-sEXPORTED_RUNTIME_METHODS=SYSCALLS,HEAPU8,mmapAlloc,FS,callMain,ENV', '-sEXPORTED_FUNCTIONS=_main,_free', '-sFORCE_FILESYSTEM=1'];
for (const [name, flags] of [
  ['zlib-1.3.1', ['--static']], ['jpeg-9f', []],
 ]) {
  const directory = join(root, name);
  console.log('Building ' + name);
  run('./configure', ['--prefix=' + prefix, ...flags,
    ...(name.startsWith('zlib') ? [] : ['--host=wasm32-unknown-none', '--disable-shared', '--enable-static'])], directory);
  run('make', ['-j4'], directory); run('make', ['install'], directory);
}
const directory = join(root, 'qpdf-12.4.3'), compiled = join(root, 'qpdf-build');
run('patch', ['--batch', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/secure-random.patch')]);
run('patch', ['--batch', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/annotation-relationships.patch')]);
run('patch', ['--batch', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/stdout-buffer.patch')]);
run('cmake', ['-S', directory, '-B', compiled,
  '-DCMAKE_TOOLCHAIN_FILE=' + join(emscripten, 'cmake/Modules/Platform/Emscripten.cmake'),
  '-DCMAKE_BUILD_TYPE=Release', '-DCMAKE_FIND_ROOT_PATH=' + prefix, '-DCMAKE_CXX_FLAGS=-fexceptions',
  '-DCMAKE_EXE_LINKER_FLAGS=' + [...link, '-fexceptions'].join(' '),
  '-DBUILD_SHARED_LIBS=OFF', '-DBUILD_STATIC_LIBS=ON', '-DBUILD_DOC=OFF', '-DINSTALL_EXAMPLES=OFF',
  '-DUSE_IMPLICIT_CRYPTO=OFF', '-DREQUIRE_CRYPTO_NATIVE=ON', '-DWERROR=OFF']);
run('cmake', ['--build', compiled, '--target', 'qpdf', '-j', '4']);
for (const [from, to] of [['qpdf.js', 'qpdf.cjs'], ['qpdf.wasm', 'qpdf.wasm']]) {
  await copyFile(join(compiled, 'qpdf', from), join(destination, to));
}
const licenses = ['qpdf-12.4.3/Artistic-2.0', 'qpdf-12.4.3/LICENSE.txt', 'zlib-1.3.1/README', 'jpeg-9f/README'];
const notices = await Promise.all(licenses.map(async name => name + '\n\n' + await readFile(join(root, name), 'utf8')));
notices.push(await readFile(join(emscripten, 'LICENSE'), 'utf8'));
await writeFile(join(destination, 'THIRD_PARTY_LICENSES.txt'), notices.join('\n\n'));
await rm(root, { recursive: true, force: true });
