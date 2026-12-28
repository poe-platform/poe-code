import { readFile, mkdir, writeFile, rm, cp } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeBuild } from '../../safe-bash-media-wasm/scripts/native-build.mjs';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const build = await nativeBuild('libvips-wasm');
const sources = JSON.parse(await readFile(new URL('./sources.json', import.meta.url), 'utf8'));
for (const entry of sources) await build.source(entry);
const { root, prefix, run, env, emscripten } = build;
const destination = join(packageRoot, 'dist/runtime');
await mkdir(destination, { recursive: true });
Object.assign(env, { CFLAGS: '-O2 -pthread', CXXFLAGS: '-O2 -pthread', CPPFLAGS: '-I' + join(prefix, 'include'),
  LDFLAGS: '-pthread -L' + join(prefix, 'lib'), PKG_CONFIG_PATH: join(prefix, 'lib/pkgconfig') });
for (const [name, flags] of [
  ['zlib-1.3.1', ['--static']], ['jpeg-9f', []], ['libpng-1.6.53', ['--disable-tools', '--disable-tests']],
  ['lcms2-2.17', ['--without-jpeg', '--without-tiff']],
  ['libexif-0.6.26', ['--disable-docs', '--disable-nls']],
  ['expat-2.11.0', ['--without-xmlwf', '--without-docbook', '--without-examples', '--without-tests',
    '--without-getrandom', '--without-sys-getrandom', '--without-arc4random', '--without-arc4random-buf']],
  ['libffi-3.8.3', ['--disable-builddir', '--disable-multi-os-directory', '--disable-raw-api', '--disable-structs', '--disable-docs']],
]) {
  console.log('Building ' + name);
  const directory = join(root, name);
  run('./configure', ['--prefix=' + prefix, ...flags,
    ...(name.startsWith('zlib') ? [] : ['--host=wasm32-unknown-linux', '--disable-shared', '--enable-static'])], directory);
  run('make', ['-j4'], directory); run('make', ['install'], directory);
}
for (const [name, flags] of [
  ['libwebp-1.6.0', ['-DWEBP_BUILD_ANIM_UTILS=OFF', '-DWEBP_BUILD_CWEBP=OFF', '-DWEBP_BUILD_DWEBP=OFF',
    '-DWEBP_BUILD_GIF2WEBP=OFF', '-DWEBP_BUILD_IMG2WEBP=OFF', '-DWEBP_BUILD_VWEBP=OFF', '-DWEBP_BUILD_WEBPINFO=OFF',
    '-DWEBP_BUILD_WEBPMUX=OFF', '-DWEBP_BUILD_EXTRAS=OFF', '-DWEBP_ENABLE_SIMD=OFF', '-DWEBP_USE_THREAD=OFF']],
  ['tiff-4.7.1', ['tiff-tools', 'tiff-tests', 'tiff-contrib', 'tiff-docs', 'lzma', 'zstd', 'webp', 'jbig', 'lerc', 'libdeflate'].map(name => '-D' + name + '=OFF')],
]) {
  console.log('Building ' + name);
  const compiled = join(root, name + '-build');
  run('cmake', ['-S', join(root, name), '-B', compiled,
    '-DCMAKE_TOOLCHAIN_FILE=' + join(emscripten, 'cmake/Modules/Platform/Emscripten.cmake'),
    '-DCMAKE_BUILD_TYPE=Release', '-DCMAKE_INSTALL_PREFIX=' + prefix, '-DCMAKE_FIND_ROOT_PATH=' + prefix,
    '-DBUILD_SHARED_LIBS=OFF', ...flags]);
  run('cmake', ['--build', compiled, '-j', '4']); run('cmake', ['--install', compiled]);
}
const ninja = join(root, 'ninja-1.13.1');
run('env', ['CC=gcc', 'CXX=g++', 'AR=ar', 'python3', 'configure.py', '--bootstrap'], ninja);
env.PATH = ninja + ':' + env.PATH;
const cross = join(root, 'emscripten.ini');
await writeFile(cross, `[binaries]
c = '${join(emscripten, 'emcc')}'
cpp = '${join(emscripten, 'em++')}'
ar = '${join(emscripten, 'emar')}'
strip = '${join(emscripten, 'emstrip')}'
pkg-config = ['pkg-config', '--static']
[built-in options]
c_thread_count = 0
cpp_thread_count = 0
[host_machine]
system = 'emscripten'
cpu_family = 'wasm32'
cpu = 'wasm32'
endian = 'little'
[properties]
needs_exe_wrapper = true
`);
const glib = sources.find(entry => entry.directory.startsWith('glib-')).directory;
const vips = sources.find(entry => entry.directory.startsWith('libvips-')).directory;
const gvdb = sources.find(entry => entry.directory.startsWith('gvdb-')).directory;
// The CLI frees option groups through a one-argument destroy callback.
// GLib's cast to the two-argument foreach ABI traps in WebAssembly.
run('patch', ['--batch', '--directory', join(root, glib), '-p1', '-i', join(packageRoot, 'scripts/glib-list-cleanup.patch')]);
await cp(join(root, gvdb), join(root, glib, 'subprojects/gvdb'), { recursive: true });
const meson = join(root, 'meson-1.9.2/meson.py');
for (const [name, flags] of [
  [glib, ['--force-fallback-for=gvdb', '-Dintrospection=disabled', '-Dselinux=disabled', '-Dxattr=false',
    '-Dlibmount=disabled', '-Dsysprof=disabled', '-Dnls=disabled', '-Dglib_debug=disabled', '-Dtests=false',
    '-Dglib_assert=false', '-Dglib_checks=false']],
  [vips, ['-Dexamples=false', '-Dman=false', '-Dpo=false', '-Dtests=false', '-Dtools=false', '-Dcplusplus=false',
    '-Dauto_features=disabled', '-Dmodules=disabled', '-Djpeg=enabled', '-Dpng=enabled', '-Dtiff=enabled', '-Dwebp=enabled', '-Dlcms=enabled', '-Dexif=enabled']],
]) {
  console.log('Building ' + name);
  const compiled = join(root, name + '-build');
  run('python3', [meson, 'setup', compiled, join(root, name), '--cross-file=' + cross, '--prefix=' + prefix,
    '--libdir=lib', '--default-library=static', '--buildtype=release', '--wrap-mode=nodownload', ...flags]);
  run('ninja', ['-C', compiled, '-j4']); run('ninja', ['-C', compiled, 'install']);
}
const names = ['vips', 'vipsheader', 'vipsthumbnail', 'vipsedit'];
const cflags = run('pkg-config', ['--cflags', 'vips']).trim().split(' ').filter(Boolean);
const libraries = run('pkg-config', ['--static', '--libs', 'vips']).trim().split(' ').filter(Boolean);
for (const name of names) {
  run(join(emscripten, 'emcc'), ['-O2', '-pthread', '-DHAVE_CONFIG_H', '-I' + join(root, vips + '-build'),
    '-I' + join(root, vips, 'libvips/include'), ...cflags, '-Dmain=' + name + '_main',
    '-c', join(root, vips, 'tools', name + '.c'), '-o', join(root, name + '.o')]);
}
const main = join(root, 'main.c');
await writeFile(main, '#include <string.h>\n' + names.map(name => `int ${name}_main(int, char **);`).join('\n') +
  '\nint main(int argc, char **argv) {\n' + names.map(name => `  if (strcmp(argv[0], "${name}") == 0) return ${name}_main(argc, argv);`).join('\n') + '\n  return 127;\n}\n');
const link = ['--pre-js', join(packageRoot, 'scripts/thread-bootstrap.js'), '--js-library', join(packageRoot, 'scripts/thread-cpu.js'),
  '-O2', '-pthread', '-sMODULARIZE=1', '-sEXPORT_NAME=createMedia', '-sENVIRONMENT=web,worker,node', '-sINVOKE_RUN=0', '-sEXIT_RUNTIME=1',
  '-sPROXY_TO_PTHREAD=1', '-sPTHREAD_POOL_SIZE=8', '-sPTHREAD_POOL_SIZE_STRICT=2', '-sALLOW_MEMORY_GROWTH=1', '-sALLOW_TABLE_GROWTH=1',
  '-sINITIAL_MEMORY=33554432', '-sMAXIMUM_MEMORY=536870912', '-sSTACK_SIZE=2097152', '-sDEFAULT_PTHREAD_STACK_SIZE=1048576',
  '-sEXPORTED_RUNTIME_METHODS=SYSCALLS,HEAPU8,mmapAlloc,FS,callMain,PThread,ENV', '-sEXPORTED_FUNCTIONS=_main,_free', '-sFORCE_FILESYSTEM=1'];
run(join(emscripten, 'emcc'), [main, ...names.map(name => join(root, name + '.o')), ...libraries, ...link, '-o', join(destination, 'vips.cjs')]);
const licenses = [vips + '/LICENSE', vips + '/libvips/foreign/libnsgif/COPYING', glib + '/COPYING', gvdb + '/COPYING', 'libffi-3.8.3/LICENSE',
  'expat-2.11.0/COPYING', 'zlib-1.3.1/README', 'jpeg-9f/README', 'libpng-1.6.53/LICENSE',
  'lcms2-2.17/LICENSE', 'libexif-0.6.26/COPYING', 'libwebp-1.6.0/COPYING', 'tiff-4.7.1/LICENSE.md'];
const notices = await Promise.all(licenses.map(async name => name + '\n\n' + await readFile(join(root, name), 'utf8')));
notices.push(await readFile(join(emscripten, 'LICENSE'), 'utf8'));
await writeFile(join(destination, 'THIRD_PARTY_LICENSES.txt'), notices.join('\n\n'));
await rm(root, { recursive: true, force: true });
