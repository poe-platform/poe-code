import { brotliCompressSync, constants } from 'node:zlib';
import { readFile, mkdir, copyFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeBuild } from '../../safe-bash-media-wasm/scripts/native-build.mjs';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const build = await nativeBuild('poppler-wasm');
const sources = JSON.parse(await readFile(new URL('./sources.json', import.meta.url), 'utf8'));
for (const entry of sources) await build.source(entry);
const { root, prefix, run, env, emscripten } = build;
const destination = join(packageRoot, 'dist/runtime');
await rm(destination, { recursive: true, force: true });
await mkdir(destination, { recursive: true });
Object.assign(env, { CFLAGS: '-O2', CXXFLAGS: '-O2 -fexceptions', CPPFLAGS: '-I' + join(prefix, 'include'),
  LDFLAGS: '-L' + join(prefix, 'lib'), PKG_CONFIG_PATH: join(prefix, 'lib/pkgconfig') });
const link = ['-O2', '-sMODULARIZE=1', '-sEXPORT_NAME=createMedia', '-sENVIRONMENT=web,worker,node',
  '--js-library', fileURLToPath(new URL('../../safe-bash-media-wasm/scripts/timezone.jslib', import.meta.url)),
  '-sINVOKE_RUN=0', '-sEXIT_RUNTIME=1', '-sALLOW_MEMORY_GROWTH=1', '-sIMPORTED_MEMORY=1',
  '-sINITIAL_MEMORY=33554432', '-sMAXIMUM_MEMORY=268435456', '-sSTACK_SIZE=2097152',
  '-sEXPORTED_RUNTIME_METHODS=SYSCALLS,HEAPU8,mmapAlloc,FS,callMain,ENV', '-sEXPORTED_FUNCTIONS=_main,_free', '-sFORCE_FILESYSTEM=1'];
for (const [name, flags] of [
  ['zlib-1.3.1', ['--static']], ['jpeg-9f', []],
  ['libpng-1.6.53', []], ['freetype-2.14.1', ['--without-bzip2', '--without-harfbuzz', '--without-brotli']],
  ['lcms2-2.17', ['--without-pthreads']],
 ]) {
  const directory = join(root, name);
  console.log('Building ' + name);
  run('./configure', ['--prefix=' + prefix, ...flags,
    ...(name.startsWith('zlib') ? [] : ['--host=wasm32-unknown-none', '--disable-shared', '--enable-static'])], directory);
  run('make', ['-j4'], directory); run('make', ['install'], directory);
}
const openjpeg = join(root, 'openjpeg-build');
run('cmake', ['-S', join(root, 'openjpeg-2.5.4'), '-B', openjpeg,
  '-DCMAKE_TOOLCHAIN_FILE=' + join(emscripten, 'cmake/Modules/Platform/Emscripten.cmake'),
  '-DCMAKE_BUILD_TYPE=Release', '-DCMAKE_INSTALL_PREFIX=' + prefix, '-DBUILD_SHARED_LIBS=OFF',
  '-DBUILD_CODEC=OFF', '-DBUILD_TESTING=OFF']);
run('cmake', ['--build', openjpeg, '-j', '4']); run('cmake', ['--install', openjpeg]);
const tiff = join(root, 'tiff-build');
run('cmake', ['-S', join(root, 'tiff-4.7.1'), '-B', tiff,
  '-DCMAKE_TOOLCHAIN_FILE=' + join(emscripten, 'cmake/Modules/Platform/Emscripten.cmake'),
  '-DCMAKE_BUILD_TYPE=Release', '-DCMAKE_INSTALL_PREFIX=' + prefix, '-DCMAKE_FIND_ROOT_PATH=' + prefix,
  '-DBUILD_SHARED_LIBS=OFF', ...['tiff-tools', 'tiff-tests', 'tiff-contrib', 'tiff-docs',
    'lzma', 'zstd', 'webp', 'jbig', 'lerc', 'libdeflate'].map(name => '-D' + name + '=OFF')]);
run('cmake', ['--build', tiff, '-j', '4']); run('cmake', ['--install', tiff]);
const ninja = join(root, 'ninja-1.13.1');
run('env', ['CC=gcc', 'CXX=g++', 'AR=ar', 'python3', 'configure.py', '--bootstrap'], ninja);
env.PATH = ninja + ':' + env.PATH;
const cross = join(root, 'emscripten.ini');
await writeFile(cross, `[binaries]
c = '${join(emscripten, 'emcc')}'
cpp = '${join(emscripten, 'em++')}'
ar = '${join(emscripten, 'emar')}'
strip = '${join(emscripten, 'emstrip')}'
pkg-config = 'pkg-config'
[host_machine]
system = 'emscripten'
cpu_family = 'wasm32'
cpu = 'wasm32'
endian = 'little'
[properties]
needs_exe_wrapper = true
`);
for (const [name, flags] of [
  ['pixman-0.44.2', ['-Dgtk=disabled', '-Dlibpng=disabled', '-Dtests=disabled', '-Ddemos=disabled', '-Dopenmp=disabled']],
  ['cairo-1.18.4', ['-Dfreetype=enabled', '-Dpng=enabled', '-Dzlib=enabled', '-Dfontconfig=disabled',
    '-Dxcb=disabled', '-Dxlib=disabled', '-Dxlib-xcb=disabled', '-Dglib=disabled', '-Dlzo=disabled',
    '-Dtests=disabled', '-Dgtk2-utils=disabled', '-Dgtk_doc=false', '-Dspectre=disabled', '-Dsymbol-lookup=disabled']],
]) {
  console.log('Building ' + name);
  const compiled = join(root, name + '-build');
  run('patch', ['--batch', '--directory', join(root, name), '-p1', '-i',
    join(packageRoot, 'scripts', name.startsWith('cairo') ? 'cairo-single-thread.patch' : 'pixman-single-thread.patch')]);
  if (name.startsWith('cairo')) run('patch', ['--batch', '--directory', join(root, name), '-p1', '-i',
    join(packageRoot, 'scripts/cairo-temporary.patch')]);
  run('python3', [join(root, 'meson-1.9.2/meson.py'), 'setup', compiled, join(root, name),
    '--cross-file=' + cross, '--prefix=' + prefix, '--libdir=lib', '--default-library=static', '--buildtype=release', ...flags]);
  run('ninja', ['-C', compiled, '-j4']); run('ninja', ['-C', compiled, 'install']);
}
const assets = join(root, 'assets');
await mkdir(join(assets, 'fonts'), { recursive: true });
for (const [name, legacy] of [
  ['NimbusMonoPS-Regular', 'n022003l'], ['NimbusMonoPS-Bold', 'n022004l'], ['NimbusMonoPS-BoldItalic', 'n022024l'], ['NimbusMonoPS-Italic', 'n022023l'],
  ['NimbusSans-Regular', 'n019003l'], ['NimbusSans-Bold', 'n019004l'], ['NimbusSans-BoldItalic', 'n019024l'], ['NimbusSans-Italic', 'n019023l'],
  ['NimbusRoman-Regular', 'n021003l'], ['NimbusRoman-Bold', 'n021004l'], ['NimbusRoman-BoldItalic', 'n021024l'], ['NimbusRoman-Italic', 'n021023l'],
  ['StandardSymbolsPS', 's050000l'], ['D050000L', 'd050000l'],
]) await copyFile(join(root, 'urw-base35-fonts-20200910/fonts', name + '.t1'), join(assets, 'fonts', legacy + '.pfb'));
run('make', ['install', 'prefix=' + assets], join(root, 'poppler-data-0.4.12'));
const directory = join(root, 'poppler-26.12.0'), compiled = join(root, 'poppler-build');
run('patch', ['--batch', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/font-directory.patch')]);
run('patch', ['--batch', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/complete-array.patch')]);
run('patch', ['--batch', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/pdfunite-size.patch')]);
run('patch', ['--batch', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/structure-classes.patch')]);
run('patch', ['--batch', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/attachment-names.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/usage-write.patch')]);
run('patch', ['--batch', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/pnm-buffer.patch')]);
const names = ['pdftotext', 'pdftoppm', 'pdftocairo', 'pdfinfo', 'pdfunite', 'pdfseparate', 'pdfimages', 'pdftohtml', 'pdftops', 'pdfdetach', 'pdfattach', 'pdffonts'];
// Link the upstream CLI entrypoints together so fonts, character maps and the
// PDF engine are packaged once. Each invocation still gets its own worker.
await writeFile(join(directory, 'utils/wasm-main.cc'), '#include <cstring>\n' +
  names.map(name => `int ${name}_main(int, char **);`).join('\n') +
  '\nint main(int argc, char **argv) {\n' +
  names.map(name => `  if (std::strcmp(argv[0], "${name}") == 0) return ${name}_main(argc, argv);`).join('\n') +
  '\n  return 127;\n}\n');
const cmake = join(directory, 'utils/CMakeLists.txt');
await writeFile(cmake, await readFile(cmake, 'utf8') + `
set(wasm_sources wasm-main.cc)
set(wasm_libraries)
set(wasm_includes)
foreach(command ${names.join(' ')})
  get_target_property(command_sources \${command} SOURCES)
  get_target_property(command_libraries \${command} LINK_LIBRARIES)
  get_target_property(command_includes \${command} INCLUDE_DIRECTORIES)
  if(command_includes)
    list(APPEND wasm_includes \${command_includes})
  endif()
  list(APPEND wasm_sources \${command_sources})
  list(APPEND wasm_libraries \${command_libraries})
  set_source_files_properties(\${command}.cc PROPERTIES COMPILE_DEFINITIONS main=\${command}_main)
endforeach()
list(REMOVE_DUPLICATES wasm_sources)
list(REMOVE_DUPLICATES wasm_libraries)
add_executable(poppler-wasm \${wasm_sources})
target_link_libraries(poppler-wasm \${wasm_libraries} "${join(prefix, 'lib/libpixman-1.a')}")
target_include_directories(poppler-wasm PRIVATE \${wasm_includes})
`);

run('cmake', ['-S', directory, '-B', compiled,
  '-DCMAKE_TOOLCHAIN_FILE=' + join(emscripten, 'cmake/Modules/Platform/Emscripten.cmake'),
  '-DCMAKE_BUILD_TYPE=Release', '-DCMAKE_INSTALL_PREFIX=/.media-runtime', '-DCMAKE_FIND_ROOT_PATH=' + prefix,
  '-DCMAKE_CXX_FLAGS=-fexceptions', '-DCMAKE_EXE_LINKER_FLAGS=' + [...link, '-fexceptions', '--embed-file', assets + '@/'].join(' '),
  '-DBUILD_SHARED_LIBS=OFF', '-DFONT_CONFIGURATION=generic', '-DENABLE_UTILS=ON', '-DENABLE_LIBOPENJPEG=ON',
  '-DENABLE_LIBJPEG=ON', '-DENABLE_LCMS=ON', '-DENABLE_LIBTIFF=ON',
  ...['BUILD_MANUAL_TESTS', 'BUILD_CPP_TESTS', 'BUILD_GTK_TESTS', 'BUILD_QT5_TESTS', 'BUILD_QT6_TESTS',
    'ENABLE_CPP', 'ENABLE_GLIB', 'ENABLE_GOBJECT_INTROSPECTION', 'ENABLE_QT5', 'ENABLE_QT6', 'ENABLE_BOOST',
    'ENABLE_BROTLI', 'ENABLE_LIBCURL', 'ENABLE_NSS3', 'ENABLE_GPGME', 'ENABLE_HARFBUZZ'].map(name => '-D' + name + '=OFF')]);
run('cmake', ['--build', compiled, '--target', 'poppler-wasm', '-j', '4']);
await copyFile(join(compiled, 'utils/poppler-wasm.js'), join(destination, 'poppler.cjs'));
await writeFile(join(destination, 'poppler.wasm.br'), brotliCompressSync(await readFile(join(compiled, 'utils/poppler-wasm.wasm')), { params: {
  [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_LGWIN]: 24
} }));
await rm(join(destination, 'poppler.wasm'), { force: true });
const licenses = ['poppler-26.12.0/COPYING', 'zlib-1.3.1/README', 'jpeg-9f/README', 'libpng-1.6.53/LICENSE',
  'freetype-2.14.1/docs/FTL.TXT', 'freetype-2.14.1/docs/GPLv2.TXT', 'lcms2-2.17/LICENSE', 'openjpeg-2.5.4/LICENSE',
  'urw-base35-fonts-20200910/LICENSE', 'urw-base35-fonts-20200910/COPYING', 'poppler-data-0.4.12/COPYING',
  'poppler-data-0.4.12/COPYING.adobe', 'poppler-data-0.4.12/COPYING.gpl2',
  'cairo-1.18.4/COPYING', 'cairo-1.18.4/COPYING-LGPL-2.1', 'cairo-1.18.4/COPYING-MPL-1.1',
  'pixman-0.44.2/COPYING', 'tiff-4.7.1/LICENSE.md'];
const notices = await Promise.all(licenses.map(async name => name + '\n\n' + await readFile(join(root, name), 'utf8')));
notices.push(await readFile(join(emscripten, 'LICENSE'), 'utf8'));
await writeFile(join(destination, 'THIRD_PARTY_LICENSES.txt'), notices.join('\n\n'));
await rm(root, { recursive: true, force: true });
