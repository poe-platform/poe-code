import { brotliCompressSync, constants } from 'node:zlib';
import { readFile, mkdir, copyFile, writeFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeBuild } from '../../safe-bash-media-wasm/scripts/native-build.mjs';
import { interruptImageMagickLoops } from '../dist/wasm.js';
import { defaultCaptionFont } from '../../safe-bash-command-imagemagick/src/font/default.ts';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const build = await nativeBuild('imagemagick-wasm');
const sources = JSON.parse(await readFile(new URL('./sources.json', import.meta.url), 'utf8'));
for (const entry of sources) await build.source(entry);
const { root, prefix, run, env, emscripten } = build;
Object.assign(env, { CFLAGS: '-O2', CXXFLAGS: '-O2', CPPFLAGS: '-I' + join(prefix, 'include'), LDFLAGS: '-L' + join(prefix, 'lib') });
run('patch', ['--batch', '--forward', '--directory', join(root, 'libpng-1.6.53'), '-p1', '-i',
  join(packageRoot, 'scripts/libpng-mng-transparency.patch')]);
for (const [name, flags] of [
  ['zlib-1.3.1', ['--static']], ['libpng-1.6.53', []], ['jpeg-9f', []],
  ['xz-5.8.2', ['--disable-threads', '--disable-xz', '--disable-xzdec', '--disable-lzmadec', '--disable-lzmainfo', '--disable-scripts', '--disable-doc', '--disable-nls']],
  ['freetype-2.14.1', ['--without-bzip2', '--without-harfbuzz', '--without-brotli']],
  ['lcms2-2.17', ['--without-pthreads']],
  ['fftw-3.3.10', ['--disable-fortran', '--disable-threads', '--disable-openmp']],
  ['libwebp-1.6.0', ['--disable-threading', '--disable-sse4.1', '--disable-sse2', '--disable-neon']],
]) {
  const directory = join(root, name);
  console.log('Building ' + name);
  run('./configure', ['--prefix=' + prefix, ...flags,
    ...(name.startsWith('zlib') ? [] : ['--host=wasm32-unknown-none', '--disable-shared', '--enable-static'])], directory);
  run('make', ['-j4'], directory); run('make', ['install'], directory);
}
const bzip2 = join(root, 'bzip2-1.0.8');
console.log('Building bzip2 1.0.8');
run('make', ['-j4', 'libbz2.a', 'CC=' + env.CC, 'AR=' + env.AR, 'RANLIB=' + env.RANLIB, 'CFLAGS=' + env.CFLAGS], bzip2);
await copyFile(join(bzip2, 'libbz2.a'), join(prefix, 'lib/libbz2.a'));
await copyFile(join(bzip2, 'bzlib.h'), join(prefix, 'include/bzlib.h'));
run('patch', ['--batch', '--forward', '--directory', join(root, 'libheif-1.23.7'), '-p1', '-i',
  fileURLToPath(new URL('../../image-ast/scripts/heif/c-api-only.patch', import.meta.url))]);
run('patch', ['--batch', '--forward', '--directory', join(root, 'libheif-1.23.7'), '-p1', '-i',
  fileURLToPath(new URL('../../image-ast/scripts/heif/kvazaar-chroma.patch', import.meta.url))]);
run('patch', ['--batch', '--forward', '--directory', join(root, 'libheif-1.23.7'), '-p1', '-i',
  join(packageRoot, 'scripts/heif-alpha-transform.patch')]);
for (const [name, flags] of [
  ['libxml2-2.15.4', ['-DLIBXML2_WITH_PYTHON=OFF', '-DLIBXML2_WITH_PROGRAMS=OFF', '-DLIBXML2_WITH_TESTS=OFF', '-DLIBXML2_WITH_ICONV=OFF', '-DLIBXML2_WITH_THREADS=OFF', '-DLIBXML2_WITH_HTTP=OFF']],
  ['libdeflate-1.25', ['-DLIBDEFLATE_BUILD_SHARED_LIB=OFF', '-DLIBDEFLATE_BUILD_GZIP=OFF', '-DLIBDEFLATE_BUILD_TESTS=OFF']],
  ['Imath-3.2.3', ['-DBUILD_TESTING=OFF', '-DIMATH_INSTALL_PKG_CONFIG=ON', '-DIMATH_USE_DEFAULT_VISIBILITY=OFF']],
  ['openexr-3.5.5', ['-DBUILD_TESTING=OFF', '-DOPENEXR_BUILD_TOOLS=OFF', '-DOPENEXR_BUILD_EXAMPLES=OFF', '-DOPENEXR_ENABLE_THREADING=OFF', '-DOPENEXR_INSTALL_TOOLS=OFF', '-DCMAKE_DISABLE_FIND_PACKAGE_Python3=ON']],
  ['tiff-4.7.1', ['-Dtiff-tools=OFF', '-Dtiff-tests=OFF', '-Dtiff-contrib=OFF', '-Dtiff-docs=OFF', '-Dlzma=OFF', '-Dzstd=OFF', '-Dwebp=OFF', '-Djbig=OFF', '-Dlerc=OFF', '-Dlibdeflate=OFF']],
  ['libde265-1.0.16', ['-DENABLE_SDL=OFF', '-DENABLE_DECODER=OFF', '-DENABLE_ENCODER=OFF']],
  ['kvazaar-96aa3ed05a9a86b422d307b8618c91d12919bc73', ['-DBUILD_TESTS=OFF', '-DBUILD_KVAZAAR_BINARY=OFF', '-DKVZ_BIT_DEPTHS=8', '-DCMAKE_C_FLAGS=-DKVZ_NO_SIMD', '-DCMAKE_HAVE_LIBC_PTHREAD=1', '-DLINUX=ON']],
  ['libaom-3.12.1', ['-DAOM_TARGET_CPU=generic', '-DENABLE_DOCS=OFF', '-DENABLE_EXAMPLES=OFF', '-DENABLE_TESTS=OFF', '-DENABLE_TOOLS=OFF', '-DCONFIG_MULTITHREAD=0', '-DCONFIG_RUNTIME_CPU_DETECT=0', '-DCONFIG_WEBM_IO=0']],
  ['libheif-1.23.7', ['-DWITH_LIBDE265=ON', '-DWITH_KVAZAAR=ON', '-DWITH_AOM_DECODER=ON', '-DWITH_AOM_ENCODER=ON', '-DWITH_X265=OFF', '-DWITH_X264=OFF', '-DWITH_OpenH264_DECODER=OFF', '-DWITH_EXAMPLES=OFF', '-DWITH_GDK_PIXBUF=OFF', '-DWITH_LIBSHARPYUV=OFF', '-DENABLE_PLUGIN_LOADING=OFF', '-DENABLE_MULTITHREADING_SUPPORT=OFF', '-DENABLE_PARALLEL_TILE_DECODING=OFF', '-DENABLE_EXPERIMENTAL_MINI_FORMAT=ON', '-DBUILD_TESTING=OFF']],
]) {
  const directory = join(root, name + '-build');
  console.log('Building ' + name);
  run('cmake', ['-S', join(root, name), '-B', directory, '-DCMAKE_TOOLCHAIN_FILE=' + join(emscripten, 'cmake/Modules/Platform/Emscripten.cmake'),
    '-DCMAKE_BUILD_TYPE=Release', '-DCMAKE_CXX_FLAGS=-fexceptions', '-DCMAKE_INSTALL_PREFIX=' + prefix, '-DCMAKE_FIND_ROOT_PATH=' + prefix, '-DBUILD_SHARED_LIBS=OFF', ...flags]);
  run('cmake', ['--build', directory, '-j', '4']); run('cmake', ['--install', directory]);
}
const ghostscript = join(root, 'ghostscript-10.08.1');
console.log('Building Ghostscript 10.08.1 PDF renderer');
// Share the same codec/font libraries with ImageMagick in one Wasm module.
for (const name of ['jpeg', 'freetype', 'lcms2mt', 'libpng']) await rename(join(ghostscript, name), join(ghostscript, name + '.unused'));
Object.assign(env, { PKGCONFIG: 'pkg-config', CCAUX: 'gcc', CFLAGSAUX: '-O2',
  CPPFLAGS: '-I' + join(prefix, 'include') + ' -I' + join(prefix, 'include/freetype2') });
run('./configure', ['--host=wasm32-unknown-emscripten', '--build=x86_64-pc-linux-gnu', '--prefix=' + prefix,
  '--disable-threading', '--disable-sse2', '--disable-neon', '--without-tesseract', '--disable-cups', '--disable-dbus',
  '--disable-fontconfig', '--without-x', '--disable-gtk', '--without-libidn', '--without-libpaper', '--without-pdftoraster',
  '--without-ijs', '--without-libtiff', '--without-local-zlib', '--disable-contrib',
  '--with-drivers=pngalpha,png16m,ppmraw,pamcmyk32,pbmraw', '--with-memory-alignment=4', '--with-libiconv=no'], ghostscript);
run('make', ['-j4', 'bin/gs.a', 'obj/sarc4.o', 'AR=' + join(emscripten, 'emar'), 'RANLIB=' + join(emscripten, 'emranlib')], ghostscript);
// The PDF interpreter references the legacy encrypted-PDF filter even when
// this minimal driver selection omits it from the generated library list.
run(join(emscripten, 'emar'), ['r', 'bin/gs.a', 'obj/sarc4.o'], ghostscript);
await copyFile(join(ghostscript, 'bin/gs.a'), join(prefix, 'lib/libgs.a'));
await mkdir(join(prefix, 'include/ghostscript'));
for (const [directory, name] of [['psi', 'iapi.h'], ['psi', 'ierrors.h'], ['base', 'gserrors.h'], ['devices', 'gdevdsp.h']]) {
  await copyFile(join(ghostscript, directory, name), join(prefix, 'include/ghostscript', name));
}
const directory = join(root, 'ImageMagick-7.1.2-38');
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/ipl-gray-frames.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/dcm-selection.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/dcm-planar.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/dcm-endian.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/dcm-planar-frames.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/dcm-rle-offsets.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/dcm-rle-polarity.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/dcm-one-bit.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/dcm-compact.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/dcm-signed.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/dcm-window.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/dcm-ybr422.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/dcm-ybr.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/dcm-palette8.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/dcm-palette-range.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/cin-endian.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/cin-gray.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/heif-sequence-alpha.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/heif-sequence-timing.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/heif-sequence-write-repetitions.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/heif-sequence-repetitions.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/exr-channel-names.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/exr-opaque-alpha.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/exr-luminance.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/exr-inclusive-window.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/exr-part-selection.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/exr-chroma.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/exr-linear-colorspace.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/dds-channel-masks.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/dds-arrays.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/dpx-rgba10.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/dpx-rgba10-output.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/dpx-filled-method-b.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/dpx-packed-samples.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/dpx-rgba12.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/dpx-row-padding.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/dpx-file-size.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/dpx-float-samples.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/dpx-float-output.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/dpx-gray12-output.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/dpx-gray10-order.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/fits-float-output.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/psd-indexed-transparency.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/psd-mask-background.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/psd-mask-flags.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/psd-float-output.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/psd-composite-zip.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/psb-empty-layer-alpha.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/tga-palette-alpha.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/tga-grayalpha.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/miff-lzma-output.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/miff-compression.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/miff-lzma-read.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/stdout-buffer.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./convert-quiet.patch', import.meta.url))]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./svg-gradient-defaults.patch', import.meta.url))]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./svg-namespace.patch', import.meta.url))]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./synchronize.patch', import.meta.url))]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./jpeg2000-output.patch', import.meta.url))]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./font-stream.patch', import.meta.url))]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./png-srgb-gamma.patch', import.meta.url))]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./png-chromaticity.patch', import.meta.url))]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/mng-background.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/mng-crop.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/mng-nearest.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/mng-palette-alpha.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/mng-horizontal.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/mng-single-axis.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/mng-alpha.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/mng-unit-factor.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/mng-interpolation.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./djvu-jpeg.patch', import.meta.url))]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./composite-order.patch', import.meta.url))]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./time-limit.patch', import.meta.url))]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./icon-directory.patch', import.meta.url))]);
await copyFile(join(packageRoot, 'scripts/apng-reader.c'), join(directory, 'coders/apng-reader.c'));
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/apng-read.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./apng-encode.patch', import.meta.url))]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/sgi-rle-output.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/sun-rle-padding.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/rle-indexed.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/rle-sample-extent.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/rla-gray.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/rla-depth.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/viff-scalar-normalization.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/viff-gray-output.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/pict-input-stream.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/bitmap-input-stream.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/pict-rowbytes.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/pict-rgb555.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/pict-picture-size.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/pict-short-rows.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/pict-pack-type.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/otb-packed-size.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/pdb-compact.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/pdb-input-stream.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/mtv-input-stream.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/pdb-gray-output.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/palm-palette-index.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/palm-indexed-transparency.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/palm-color-output.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/palm-gray-output.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/palm-transparency.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/wpg-palette-colors.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/wpg-compact.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/wpg-palette-offset.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/wpg-xor.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/wpg-frame-palette.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/mat-name-endian.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/mat-name-padding.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/mat-rectangular-output.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/mat-packed-data.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/mat-compressed-frames.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/mat-array-flags.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/mat-gray-frames.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/mat-magic.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/mat4-short-header.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/mat4-precision.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/mat-complex-alignment.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/mat-signed-values.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/mat-complex-padding.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/mat4-endian.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/gray-uint64.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/mat-incomplete.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/mat-packed-imaginary.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/mat-complex-real.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/pgx-precision.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/pgx-endian.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/pgx-input-stream.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/pgx-output.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/ipl-scalar-types.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/ipl-endian.patch')]);
console.log('Building ImageMagick 7.1.2-38 Q16 HDRI');
env.LIBS = '-llcms2 -lfreetype -lpng16 -ljpeg -llzma -lbz2 -lz';
env.CXXFLAGS = '-O2 -fexceptions';
run('./configure', ['--prefix=' + prefix, '--host=wasm32-unknown-none', '--disable-shared', '--enable-static',
  '--disable-openmp', '--without-threads', '--without-modules', '--without-perl', '--without-x', '--without-magick-plus-plus',
  '--with-quantum-depth=16', '--enable-hdri', '--with-bzlib=yes', '--with-lzma=yes', '--with-png=yes', '--with-jpeg=yes', '--with-webp=yes', '--with-freetype=yes',
  '--with-lcms=yes', '--with-tiff=yes', '--with-heic=yes', '--with-gslib=yes', '--with-xml=yes', '--with-openexr=yes', '--with-fftw=yes', '--without-fontconfig'], directory);
run('make', ['-j4', 'MagickCore/libMagickCore-7.Q16HDRI.la', 'MagickWand/libMagickWand-7.Q16HDRI.la', 'utilities/magick.o'], directory);
run(join(emscripten, 'em++'), ['-O2', '-fexceptions', '-DMAGICKCORE_QUANTUM_DEPTH=16',
  '-DMAGICKCORE_HDRI_ENABLE=1', '-I' + directory,
  ...run('pkg-config', ['--cflags', 'OpenEXR']).trim().split(/\s+/),
  '-c', join(packageRoot, 'scripts/exr-chroma.cpp'), '-o', join(root, 'exr-chroma.o')]);
const assets = join(root, 'assets');
await mkdir(assets);
await writeFile(join(assets, 'fallback.otf'), defaultCaptionFont);
for (const name of ['colors.xml', 'configure.xml', 'thresholds.xml', 'mime.xml', 'english.xml']) await copyFile(join(directory, 'config', name), join(assets, name));
await writeFile(join(assets, 'type.xml'), '<typemap><type name="helvetica" fullname="Z003 Medium Italic" family="Z003" style="Italic" weight="500" stretch="Normal" format="otf" glyphs="/.media-runtime/fallback.otf"/></typemap>\n');
// Let the caller's Wasm heap ceiling govern pixel-cache allocation. A 24 MP
// resize needs about 413 MiB across its source, result and intermediate caches.
await writeFile(join(assets, 'policy.xml'), '<policymap><policy domain="delegate" rights="none" pattern="*"/>' +
  ['gs', 'ps:alpha', 'ps:mono', 'ps:cmyk', 'svg:decode'].map(name => `<policy domain="delegate" rights="execute" pattern="${name}"/>`).join('') +
  '<policy domain="resource" name="map" value="0"/><policy domain="resource" name="memory" value="512MiB"/><policy domain="resource" name="disk" value="512MiB"/><policy domain="resource" name="thread" value="1"/></policymap>\n');
await writeFile(join(assets, 'delegates.xml'), '<delegatemap>' +
  [['alpha', 'pngalpha'], ['mono', 'pbmraw'], ['cmyk', 'pamcmyk32']].map(([name, device]) =>
    `<delegate decode="ps:${name}" stealth="True" command="gs -sstdout=%%stderr -dQUIET -dSAFER -dBATCH -dNOPAUSE -dNOPROMPT -sDEVICE=${device} -dTextAlphaBits=%u -dGraphicsAlphaBits=%u -r%s %s &quot;-sOutputFile=%s&quot; &quot;-f%s&quot; &quot;-f%s&quot;"/>`).join('') + '</delegatemap>\n');
const destination = join(packageRoot, 'dist/runtime');
await mkdir(destination, { recursive: true });
run(join(emscripten, 'em++'), ['-O2', '-fexceptions', join(directory, 'utilities/magick.o'),
  join(root, 'exr-chroma.o'),
  join(directory, 'MagickWand/.libs/libMagickWand-7.Q16HDRI.a'), join(directory, 'MagickCore/.libs/libMagickCore-7.Q16HDRI.a'),
  ...['fftw3', 'gs', 'xml2', 'OpenEXR-3_5', 'OpenEXRCore-3_5', 'Iex-3_5', 'IlmThread-3_5', 'Imath-3_2', 'deflate',
    'heif', 'de265', 'kvazaar', 'aom', 'tiff', 'lcms2', 'freetype', 'jpeg', 'png16', 'webpmux', 'webpdemux', 'webp', 'sharpyuv', 'lzma', 'bz2', 'z'].map(name => join(prefix, 'lib', 'lib' + name + '.a')),
  '-lm', '--embed-file', assets + '@/', '-sMODULARIZE=1', '-sEXPORT_NAME=createMedia', '-sENVIRONMENT=web,worker,node',
  '-sINVOKE_RUN=0', '-sEXIT_RUNTIME=1', '-sALLOW_MEMORY_GROWTH=1', '-sIMPORTED_MEMORY=1', '-sINITIAL_MEMORY=33554432',
  '-sMAXIMUM_MEMORY=536870912', '-sSTACK_SIZE=2097152', '-sEXPORTED_RUNTIME_METHODS=SYSCALLS,HEAPU8,mmapAlloc,FS,callMain,ENV', '-sEXPORTED_FUNCTIONS=_main,_free', '-sFORCE_FILESYSTEM=1',
  '-o', join(destination, 'magick.cjs')]);
// Instrument the final optimized binary: subsequent optimization could remove
// the host checkpoints. The original ImageMagick and delegate code stays intact.
const wasm = join(destination, 'magick.wasm');
await writeFile(wasm + '.br', brotliCompressSync(interruptImageMagickLoops(await readFile(wasm)), { params: {
  [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_LGWIN]: 24
} }));
await unlink(wasm);
const licenses = ['ImageMagick-7.1.2-38/LICENSE', 'ghostscript-10.08.1/LICENSE', 'ghostscript-10.08.1/DroidSansFallback.NOTICE',
  'ghostscript-10.08.1/brotli/LICENSE', 'ghostscript-10.08.1/openjpeg/LICENSE', 'ghostscript-10.08.1/jbig2dec/LICENSE',
  'libxml2-2.15.4/Copyright', 'openexr-3.5.5/LICENSE.md', 'Imath-3.2.3/LICENSE.md', 'libdeflate-1.25/COPYING',
  'fftw-3.3.10/COPYING', 'zlib-1.3.1/README', 'bzip2-1.0.8/LICENSE', 'xz-5.8.2/COPYING', 'xz-5.8.2/COPYING.0BSD', 'libpng-1.6.53/LICENSE', 'jpeg-9f/README',
  'freetype-2.14.1/docs/FTL.TXT', 'freetype-2.14.1/docs/GPLv2.TXT', 'lcms2-2.17/LICENSE', 'libwebp-1.6.0/COPYING',
  'tiff-4.7.1/LICENSE.md', 'libheif-1.23.7/COPYING', 'libde265-1.0.16/COPYING', 'kvazaar-96aa3ed05a9a86b422d307b8618c91d12919bc73/LICENSE', 'libaom-3.12.1/LICENSE', 'libaom-3.12.1/PATENTS'];
const notices = await Promise.all(licenses.map(async name => name + '\n\n' + await readFile(join(root, name), 'utf8')));
notices.push(await readFile(join(emscripten, 'LICENSE'), 'utf8'));
notices.push(await readFile(new URL('../../safe-bash-command-imagemagick/src/font/Z003-LICENSE.txt', import.meta.url), 'utf8'));
await writeFile(join(destination, 'THIRD_PARTY_LICENSES.txt'), notices.join('\n\n'));
console.log('Prepared ImageMagick runtime; build directory: ' + root);
