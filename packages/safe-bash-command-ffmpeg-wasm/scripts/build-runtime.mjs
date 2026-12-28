import { brotliCompressSync, constants } from 'node:zlib';
import { readFile, mkdir, copyFile, writeFile, cp, unlink } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeBuild } from '../../safe-bash-media-wasm/scripts/native-build.mjs';
import { defaultCaptionFont } from '../../safe-bash-command-imagemagick/src/font/default.ts';
import { createWasmPatch } from './wasm-patch.mjs';
import { restoreWasm } from '../src/wasm-patch.ts';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const build = await nativeBuild('ffmpeg-wasm');
const sources = JSON.parse(await readFile(new URL('./sources.json', import.meta.url), 'utf8'));
for (const entry of sources) await build.source(entry);
const { root, prefix, run, env, emscripten } = build;
run('patch', ['--batch', '--forward', '--directory', join(root, 'fontconfig-2.16.0'), '-p1', '-i',
  fileURLToPath(new URL('./font-cache.patch', import.meta.url))]);
const gperf = join(root, 'gperf-3.3'), hostTools = join(root, 'host-tools');
run('./configure', ['--prefix=' + hostTools, 'CC=gcc', 'CXX=g++', 'AR=ar', 'RANLIB=ranlib', 'CFLAGS=-O2', 'CXXFLAGS=-O2', 'LDFLAGS='], gperf);
run('make', ['-j4'], gperf);
run('make', ['install'], gperf);
env.PATH = join(hostTools, 'bin') + ':' + env.PATH;
Object.assign(env, { CFLAGS: '-O2 -pthread', CXXFLAGS: '-O2 -pthread' });
const zlib = join(root, 'zlib-1.3.1');
run('./configure', ['--prefix=' + prefix, '--static'], zlib);
run('make', ['-j4'], zlib);
run('make', ['install'], zlib);
// DASH parses local MPDs with libxml2; XML network access stays disabled.
const libxml = join(root, 'libxml2-build');
run('cmake', ['-S', join(root, 'libxml2-2.15.4'), '-B', libxml,
  '-DCMAKE_TOOLCHAIN_FILE=' + join(emscripten, 'cmake/Modules/Platform/Emscripten.cmake'),
  '-DCMAKE_INSTALL_PREFIX=' + prefix, '-DCMAKE_BUILD_TYPE=Release',
  '-DCMAKE_C_FLAGS=-O2 -pthread', '-DBUILD_SHARED_LIBS=OFF',
  '-DLIBXML2_WITH_PYTHON=OFF', '-DLIBXML2_WITH_PROGRAMS=OFF', '-DLIBXML2_WITH_TESTS=OFF',
  '-DLIBXML2_WITH_ICONV=OFF', '-DLIBXML2_WITH_HTTP=OFF']);
run('cmake', ['--build', libxml, '-j', '4']);
run('cmake', ['--install', libxml]);
run('autoreconf', ['-fi'], join(root, 'zimg-release-3.0.6'));
for (const [name, flags] of [
  ['zimg-release-3.0.6', ['--disable-simd']],
  ['x264-c24e06c2e184345ceb33eb20a15d1024d9fd3497', ['--host=wasm32-unknown-linux', '--enable-static', '--disable-cli', '--disable-thread', '--disable-asm', '--disable-opencl', '--bit-depth=all', '--chroma-format=all', '--extra-cflags=-O2 -pthread', '--extra-ldflags=-pthread']],
  ['lame-3.100', ['--disable-frontend', '--disable-decoder', '--disable-asm']],
  ['libogg-1.3.5', []],
  ['libunibreak-6.1', []],
  ['libvorbis-1.3.7', ['--with-ogg=' + prefix]],
  ['libwebp-1.6.0', ['--disable-threading', '--disable-sse4.1', '--disable-sse2', '--disable-neon', '--enable-libwebpmux']],
  ['opus-1.5.2', ['--disable-intrinsics', '--disable-rtcd', '--disable-extra-programs', '--disable-doc', '--disable-dred', '--disable-osce']],
]) {
  const directory = join(root, name);
  console.log('Building ' + name);
  run('./configure', ['--prefix=' + prefix, ...flags,
    ...(name.startsWith('x264') ? [] : ['--host=wasm32-unknown-none', '--disable-shared', '--enable-static'])], directory);
  run('make', ['-j4'], directory);
  run('make', ['install'], directory);
}
for (const [name, flags] of [
  ['freetype-2.14.1', ['--without-bzip2', '--without-harfbuzz', '--without-brotli']],
  ['expat-2.11.0', ['--without-docbook', '--without-examples', '--without-tests', '--without-xmlwf']],
  ['fontconfig-2.16.0', ['--disable-docs', '--disable-cache-build', '--with-default-fonts=/.media-runtime/fonts', '--with-cache-dir=' + join(prefix, 'var/cache/fontconfig'), '--with-configdir=' + join(prefix, 'etc/fonts')]],
]) {
  const directory = join(root, name);
  console.log('Building ' + name);
  run('./configure', ['--prefix=' + prefix, '--host=wasm32-unknown-none', '--disable-shared', '--enable-static', ...flags], directory);
  run('make', ['-j4'], directory);
  run('make', ['install'], directory);
}
const fribidi = join(root, 'fribidi-1.0.18');
run('./configure', ['--prefix=' + prefix, '--host=wasm32-unknown-none', '--disable-shared', '--enable-static'], fribidi);
run('make', ['-j4', 'SUBDIRS=gen.tab lib'], fribidi);
run('make', ['install', 'SUBDIRS=gen.tab lib'], fribidi);
const harfbuzz = join(root, 'harfbuzz-build');
run('cmake', ['-S', join(root, 'harfbuzz-863d3f7787c6df18d20e4535c5906bf3eb803bd5'), '-B', harfbuzz,
  '-DCMAKE_TOOLCHAIN_FILE=' + join(emscripten, 'cmake/Modules/Platform/Emscripten.cmake'),
  '-DCMAKE_INSTALL_PREFIX=' + prefix, '-DCMAKE_FIND_ROOT_PATH=' + prefix,
  '-DCMAKE_BUILD_TYPE=Release', '-DBUILD_SHARED_LIBS=OFF', '-DHB_HAVE_FREETYPE=ON', '-DHB_BUILD_UTILS=OFF', '-DHB_BUILD_SUBSET=OFF']);
run('cmake', ['--build', harfbuzz, '-j', '4']);
run('cmake', ['--install', harfbuzz]);
const libass = join(root, 'libass-0.17.5');
run('./configure', ['--prefix=' + prefix, '--host=wasm32-unknown-none', '--disable-shared', '--enable-static', '--disable-asm', '--enable-libunibreak'], libass);
run('make', ['-j4'], libass);
run('make', ['install'], libass);
// WebAssembly requires the scalar FFT callbacks to match their indirect-call signatures.
run('patch', ['--batch', '--forward', '--directory', join(root, 'soxr-0.1.3-Source'), '-p1', '-i',
  fileURLToPath(new URL('./soxr-callbacks.patch', import.meta.url))]);
const soxr = join(root, 'soxr-build');
run('cmake', ['-S', join(root, 'soxr-0.1.3-Source'), '-B', soxr,
  '-DCMAKE_TOOLCHAIN_FILE=' + join(emscripten, 'cmake/Modules/Platform/Emscripten.cmake'),
  '-DCMAKE_INSTALL_PREFIX=' + prefix, '-DCMAKE_BUILD_TYPE=Release',
  '-DCMAKE_C_FLAGS=-O2 -pthread', '-DBUILD_SHARED_LIBS=OFF', '-DBUILD_TESTS=OFF',
  '-DWITH_OPENMP=OFF', '-DWITH_LSR_BINDINGS=OFF', '-DWITH_CR32S=OFF', '-DWITH_CR64S=OFF']);
run('cmake', ['--build', soxr, '-j', '4']);
run('cmake', ['--install', soxr]);
// The upstream single-file build includes the C API, FFT and resampler.
const rubberband = join(root, 'rubberband-3.3.0');
run('em++', ['-O2', '-pthread', '-std=c++11', '-fno-rtti', '-I' + rubberband,
  '-c', join(rubberband, 'single/RubberBandSingle.cpp'), '-o', join(rubberband, 'rubberband.o')]);
run('emar', ['rcs', join(prefix, 'lib/librubberband.a'), join(rubberband, 'rubberband.o')]);
await mkdir(join(prefix, 'include/rubberband'), { recursive: true });
await copyFile(join(rubberband, 'rubberband/rubberband-c.h'), join(prefix, 'include/rubberband/rubberband-c.h'));
await writeFile(join(prefix, 'lib/pkgconfig/rubberband.pc'),
  `prefix=${prefix}\nlibdir=\${prefix}/lib\nincludedir=\${prefix}/include\nName: rubberband\nDescription: Audio time stretching and pitch shifting\nVersion: 3.3.0\nLibs: -L\${libdir} -lrubberband\nCflags: -I\${includedir}\n`);
// Match native finite-difference directions during motion fitting.
run('patch', ['--batch', '--forward', '--directory', join(root, 'vid.stab-1.1.1'), '-p1', '-i',
  fileURLToPath(new URL('./vidstab-gradient.patch', import.meta.url))]);
run('patch', ['--batch', '--forward', '--directory', join(root, 'vid.stab-1.1.1'), '-p1', '-i',
  fileURLToPath(new URL('./vidstab-fields.patch', import.meta.url))]);
const vidstab = join(root, 'vidstab-build');
run('cmake', ['-S', join(root, 'vid.stab-1.1.1'), '-B', vidstab,
  '-DCMAKE_TOOLCHAIN_FILE=' + join(emscripten, 'cmake/Modules/Platform/Emscripten.cmake'),
  '-DCMAKE_INSTALL_PREFIX=' + prefix, '-DCMAKE_BUILD_TYPE=Release',
  '-DCMAKE_C_FLAGS=-O2 -pthread', '-DBUILD_SHARED_LIBS=OFF', '-DUSE_OMP=OFF']);
run('cmake', ['--build', vidstab, '-j', '4']);
run('cmake', ['--install', vidstab]);
// Compile upstream libvmaf and its default models into the sandboxed runtime.
console.log('Building libvmaf 3.0.0');
const ninja = join(root, 'ninja-1.13.1');
run('env', ['CXX=g++', 'AR=ar', 'CXXFLAGS=-O2', 'LDFLAGS=', 'python3', 'configure.py', '--bootstrap'], ninja);
env.NINJA = join(ninja, 'ninja');
const meson = join(root, 'meson-1.9.2/meson.py'), vmaf = join(root, 'vmaf-build');
const cross = join(root, 'vmaf-cross.ini');
await writeFile(cross, `[binaries]
c = '${join(emscripten, 'emcc')}'
cpp = '${join(emscripten, 'em++')}'
ar = '${join(emscripten, 'emar')}'
[host_machine]
system = 'emscripten'
cpu_family = 'wasm32'
cpu = 'wasm32'
endian = 'little'
[properties]
needs_exe_wrapper = true
[built-in options]
c_args = ['-O2', '-pthread']
cpp_args = ['-O2', '-pthread']
c_link_args = ['-pthread']
cpp_link_args = ['-pthread']
`);
run('python3', [meson, 'setup', vmaf, join(root, 'vmaf-3.0.0/libvmaf'), '--cross-file', cross,
  '--prefix=' + prefix, '--libdir=lib', '--default-library=static', '-Dc_thread_count=0', '-Dcpp_thread_count=0',
  '-Denable_asm=false', '-Denable_avx512=false', '-Denable_tests=false', '-Denable_docs=false', '-Dbuilt_in_models=true']);
run(env.NINJA, ['-C', vmaf, '-j4', 'src/libvmaf.a']);
run('python3', [meson, 'install', '-C', vmaf, '--no-rebuild', '--tags', 'devel']);
// AV1's built-in decoder requires hardware; use dav1d's portable software path.
const dav1d = join(root, 'dav1d-build');
run('python3', [meson, 'setup', dav1d, join(root, 'dav1d-1.5.3'), '--cross-file', cross,
  '--prefix=' + prefix, '--libdir=lib', '--default-library=static', '--buildtype=release',
  '-Dc_thread_count=0', '-Dcpp_thread_count=0', '-Denable_asm=false', '-Denable_tools=false',
  '-Denable_tests=false', '-Denable_docs=false']);
run(env.NINJA, ['-C', dav1d, '-j4']);
run('python3', [meson, 'install', '-C', dav1d, '--no-rebuild']);
const assets = join(root, 'assets');
await mkdir(join(assets, 'fonts'), { recursive: true });
await writeFile(join(assets, 'fonts/fallback.otf'), defaultCaptionFont);
await writeFile(join(assets, 'fonts.conf'), '<fontconfig><dir>/.media-runtime/fonts</dir><cachedir>/.media-runtime/cache</cachedir></fontconfig>\n');
const directory = join(root, 'ffmpeg-8.0.1');
// Preserve FFmpeg 7's final flat-MOV packet span after applying track edits.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./mov-final-packet-duration.patch', import.meta.url))]);
// Infer H.264 fragment packet durations with FFmpeg 7's demux/parser rules.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./h264-fragment-duration.patch', import.meta.url))]);
// Preserve FFmpeg 7 timestamp precision after setpts during CFR conversion.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./setpts-frame-rate.patch', import.meta.url))]);
// Preset ar sets the encoder rate after filtering, preserving sample frames.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./audio-preset-rate.patch', import.meta.url))]);
// Preserve FFmpeg 7's integer word-threshold scoring and candidate selection.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./signature-word-thresholds.patch', import.meta.url))]);
// Calculate inverse jitter directly so stationary motion stays positive zero.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./deshake-motion.patch', import.meta.url))]);
// Preserve native signed chroma wrapping in separate-channel histogram history.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./ahistogram-chroma.patch', import.meta.url))]);
// Give the first group-delay bin a defined reference before using adjacent bins.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./showfreqs-delay.patch', import.meta.url))]);
// Preserve native single-precision face selection at padded cubemap corners.
await copyFile(new URL('./v360-asinf.h', import.meta.url), join(directory, 'libavfilter/v360-asinf.h'));
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./v360-corner-rounding.patch', import.meta.url))]);
// Keep SSIM360 tape samples stable when either input uses rotated cube faces.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./ssim360-cubemap-rounding.patch', import.meta.url))]);
// Compile the bounded portable GraphDef subset without a TensorFlow dependency.
await copyFile(new URL('./derain.c', import.meta.url), join(directory, 'libavfilter/vf_derain.c'));
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./derain.patch', import.meta.url))]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./dnn-processing.patch', import.meta.url))]);
// Load bounded OpenVINO IR analytics using the already bundled Expat parser.
await copyFile(new URL('./dnn-analytics.c', import.meta.url), join(directory, 'libavfilter/vf_dnn_analytics.c'));
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./dnn-analytics.patch', import.meta.url))]);
// Evaluate the bounded grayscale GraphDef profile without a native ML runtime.
await copyFile(new URL('./sr.c', import.meta.url), join(directory, 'libavfilter/vf_sr.c'));
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./sr.patch', import.meta.url))]);
// An unused donor must not truncate the primary freezeframes input.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./freezeframes-eof.patch', import.meta.url))]);
// Bundle the onecol0r source without loading host frei0r plugins.
await copyFile(new URL('./onecol0r.c', import.meta.url), join(directory, 'libavfilter/vsrc_onecol0r.c'));
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./onecol0r.patch', import.meta.url))]);
// Build the concrete frei0r effect without a host plugin loader.
await copyFile(new URL('./frei0r.c', import.meta.url), join(directory, 'libavfilter/vf_frei0r.c'));
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./frei0r-builtin.patch', import.meta.url))]);
// Schedule response video through the end of each aiir audio block.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./aiir-timing.patch', import.meta.url))]);
// Preserve FFmpeg 7 mcdeint format negotiation and native chroma scaling.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./mcdeint-chroma.patch', import.meta.url))]);
// Keep column convolution blocks within each thread's remaining plane width.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./convolution-column.patch', import.meta.url))]);
// Keep geq sampling compatible with the recorded FFmpeg 7 expressions.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./geq-bilinear.patch', import.meta.url))]);
// Preserve graphmonitor's visible muxed sink names across upstream versions.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./graphmonitor-sink-names.patch', import.meta.url))]);
// Audio frame color fields are not valid properties of the generated graph video.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./adrawgraph-color.patch', import.meta.url))]);
// Restrict anequalizer RGBA negotiation to its optional video output.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./anequalizer-curves.patch', import.meta.url))]);
// FFmpeg 8 removed pp; retain the upstream 7.0.2 postprocessor.
await cp(join(root, 'ffmpeg-7.0.2/libpostproc'), join(directory, 'libavfilter/libpostproc'), { recursive: true });
await copyFile(join(root, 'ffmpeg-7.0.2/libavfilter/vf_pp.c'), join(directory, 'libavfilter/vf_pp.c'));
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./pp-restore.patch', import.meta.url))]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./ffprobe-stdout.patch', import.meta.url))]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./wav-extensible.patch', import.meta.url))]);
// Keep only the winning DESCRIPTION/comment group in Ogg stream metadata.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./ogg-description.patch', import.meta.url))]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./random-seed.patch', import.meta.url))]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./rgba64-layout.patch', import.meta.url))]);
// Deliver video commands only when downstream requests their triggering frame.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./sendcmd-activate.patch', import.meta.url))]);
// Activate audio selection and drain queued frames/status after forwarding to a sink.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./aselect-activate.patch', import.meta.url))]);
// Consume the pending clean/main pair before acknowledging either input's EOF.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./fieldmatch-ppsrc.patch', import.meta.url))]);
// Pack a pending view before forwarding its input's EOF.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./framepack-eof.patch', import.meta.url))]);
// Keep high-depth hue processing in the original planar sample depth.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./hue-depth.patch', import.meta.url))]);
// Keep at least one unsharp slice when a frame is smaller than the luma kernel overlap.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./unsharp-small-frames.patch', import.meta.url))]);
// Allocate full-width alpha filter state before processing YUVA planes.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./unsharp-alpha.patch', import.meta.url))]);
// Keep authored subtitle RGB colors independent of ASS YCbCr range metadata.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./ass-rgb-range.patch', import.meta.url))]);
// Collapse WAV track aliases before FFmpeg's multikey metadata conversion.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./wav-track.patch', import.meta.url))]);
// Preserve last-group-wins FLAC aliases across probing and metadata export.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./flac-aliases.patch', import.meta.url))]);
// Reject invalid encoder settings before opening and truncating output files.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./defer-output-open.patch', import.meta.url))]);
// Admit Matroska audio codecs before creating or truncating destinations.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./matroska-audio-admission.patch', import.meta.url))]);
// Treat PNG Latin-1 bytes as unsigned before forming UTF-8 leading bytes.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./png-latin1.patch', import.meta.url))]);
// Keep finite APNG playback at EOF when probing reads the terminal chunk again.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./apng-loop-eof.patch', import.meta.url))]);
// Request feedback only while a cropped frame is outstanding to avoid cycling on empty input.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./feedback-request.patch', import.meta.url))]);
// Preserve half-sine fade gains at double-to-PCM rounding boundaries.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./hsin-rounding.patch', import.meta.url))]);
// Match native fspp threshold boundaries; keep the full inverse-DCT rounding.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./fspp-rounding.patch', import.meta.url))]);
// Preserve native RDFT butterfly rounding at fftfilt's half-integer pixels.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./fftfilt-rounding.patch', import.meta.url))]);
// Reuse the same FFT rounding for phase-sensitive showspatial dots.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./showspatial-rounding.patch', import.meta.url))]);
// Preserve phase unwrapping at quiet sinc bins with the same native FFT rounding.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./sinc-phase-rounding.patch', import.meta.url))]);
// Match native SAB prefilter per-tap fixed-point truncation.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./sab-rounding.patch', import.meta.url))]);
// Share native forward-DCT rounding across 8-bit codecs and SPP.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./fdct-rounding.patch', import.meta.url))]);
// Keep greyedge illumination reductions separate from derivative samples.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./greyedge-reduction.patch', import.meta.url))]);
// Preserve native Snow motion-search rounding and serialize USPP accumulation.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./uspp-rounding.patch', import.meta.url))]);
// Preserve FFmpeg 7 RGB-to-gray8/16 range conversion.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./rgb-gray-rounding.patch', import.meta.url))]);
// Match native per-component truncation in unscaled YUV420-to-RGB24 conversion.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./yuv-rgb-rounding.patch', import.meta.url))]);
// Convert negative integer blend results through signed int before narrowing.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./blend-integer-wrap.patch', import.meta.url))]);
// Preserve native YUVA chroma rounding and keep alpha reads ahead of compositing.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./overlay-chroma.patch', import.meta.url))]);
// Skip non-finite XYZ chromaticities before Wasm saturates them to pixel zero.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./ciescope-finite-coordinates.patch', import.meta.url))]);
// Preserve native single-precision SSIM360 tape coordinates.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./ssim360-rounding.patch', import.meta.url))]);
// Consume the staged magnitude/phase pair before acknowledging its input EOF.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./spectrumsynth-eof.patch', import.meta.url))]);
// Honor the child input range only when frame and filter ranges are unspecified.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./scale-src-range.patch', import.meta.url))]);
// Preserve an explicit negotiated output range over the scaler child fallback.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./scale-dst-range.patch', import.meta.url))]);
// Keep the gamma pass on its owning context; sliced copies lose its tables.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./scale-gamma.patch', import.meta.url))]);
// Encoder options are applied before the first frame; keep explicit chroma signaling.
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i',
  fileURLToPath(new URL('./chroma-location.patch', import.meta.url))]);
const link = ['--pre-js', join(packageRoot, 'scripts/thread-bootstrap.js'), '--js-library', join(packageRoot, 'scripts/thread-cpu.js'),
  '-O2', '-pthread', '-sMODULARIZE=1', '-sEXPORT_NAME=createMedia', '-sENVIRONMENT=web,worker,node', '-sINVOKE_RUN=0', '-sEXIT_RUNTIME=1',
  '-sPROXY_TO_PTHREAD=1', '-sPTHREAD_POOL_SIZE=8', '-sPTHREAD_POOL_SIZE_STRICT=2', '-sALLOW_MEMORY_GROWTH=1',
  '-sINITIAL_MEMORY=33554432', '-sMAXIMUM_MEMORY=536870912', '-sSTACK_SIZE=2097152', '-sDEFAULT_PTHREAD_STACK_SIZE=1048576',
  '-sEXPORTED_RUNTIME_METHODS=SYSCALLS,HEAPU8,mmapAlloc,FS,callMain,PThread,ENV', '-sEXPORTED_FUNCTIONS=_main,_free', '-sFORCE_FILESYSTEM=1',
  '--embed-file', assets + '@/', '-L' + join(prefix, 'lib')];
console.log('Building FFmpeg 8.0.1');
run('./configure', ['--cc=emcc', '--cxx=em++', '--ld=em++', '--ar=emar', '--ranlib=emranlib', '--nm=emnm',
  '--arch=wasm32', '--target-os=none', '--enable-cross-compile', '--disable-asm', '--disable-x86asm', '--disable-doc',
  '--disable-debug', '--disable-autodetect', '--disable-network', '--disable-indevs', '--enable-indev=lavfi', '--disable-outdevs',
  '--disable-ffplay', '--enable-pthreads', '--pkg-config-flags=--static', '--enable-gpl', '--enable-libx264',
  '--enable-libxml2', '--enable-demuxer=dash',
  '--enable-libdav1d', '--enable-libsoxr', '--enable-libvmaf', '--enable-libvidstab', '--enable-librubberband', '--enable-libzimg', '--enable-libmp3lame', '--enable-libvorbis', '--enable-libopus', '--enable-libwebp', '--enable-zlib',
  '--enable-libfreetype', '--enable-libharfbuzz', '--enable-libfribidi', '--enable-libfontconfig', '--enable-libass',
  '--extra-cflags=-O2 -pthread -I' + join(prefix, 'include'),
  '--extra-ldflags=' + link.join(' '), '--progs-suffix=.js', '--disable-stripping'], directory);
run('make', ['-j4', 'ffmpeg.js', 'ffprobe.js'], directory);
const destination = join(packageRoot, 'dist/runtime');
await mkdir(destination, { recursive: true });
for (const name of ['ffmpeg', 'ffprobe']) {
  await copyFile(join(directory, name + '.js'), join(destination, name + '.cjs'));
  await copyFile(join(directory, name + '.wasm'), join(destination, name + '.wasm'));
}
const base = await readFile(join(destination, 'ffmpeg.wasm'));
const probe = await readFile(join(destination, 'ffprobe.wasm'));
const patch = await createWasmPatch(base, probe);
assert.ok(Buffer.from(await restoreWasm(base, patch)).equals(probe), 'FFprobe patch must restore the exact linked binary');
await writeFile(join(destination, 'ffprobe.wasm.patch.gz'), patch);
await unlink(join(destination, 'ffprobe.wasm'));
await writeFile(join(destination, 'ffmpeg.wasm.br'), brotliCompressSync(base, { params: {
  [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_LGWIN]: 24
} }));
await unlink(join(destination, 'ffmpeg.wasm'));
const notices = await Promise.all(['dav1d-1.5.3/COPYING', 'soxr-0.1.3-Source/LICENCE', 'vmaf-3.0.0/LICENSE', 'vid.stab-1.1.1/LICENSE', 'rubberband-3.3.0/COPYING', 'ffmpeg-8.0.1/COPYING.GPLv2', 'x264-c24e06c2e184345ceb33eb20a15d1024d9fd3497/COPYING',
  'zimg-release-3.0.6/COPYING', 'lame-3.100/COPYING', 'libogg-1.3.5/COPYING', 'libvorbis-1.3.7/COPYING', 'libwebp-1.6.0/COPYING', 'opus-1.5.2/COPYING', 'zlib-1.3.1/README',
  'freetype-2.14.1/docs/FTL.TXT', 'freetype-2.14.1/docs/GPLv2.TXT', 'expat-2.11.0/COPYING', 'fribidi-1.0.18/COPYING', 'libxml2-2.15.4/Copyright',
  'fontconfig-2.16.0/COPYING', 'harfbuzz-863d3f7787c6df18d20e4535c5906bf3eb803bd5/COPYING', 'libass-0.17.5/COPYING', 'libunibreak-6.1/LICENCE']
  .map(async name => name + '\n\n' + await readFile(join(root, name), 'utf8')));
notices.push(await readFile(join(emscripten, 'LICENSE'), 'utf8'));
notices.push(await readFile(join(directory, 'COPYING.LGPLv2.1'), 'utf8'));
notices.push(await readFile(new URL('./v360-asinf.h', import.meta.url), 'utf8'));
notices.push(await readFile(new URL('../../safe-bash-command-imagemagick/src/font/Z003-LICENSE.txt', import.meta.url), 'utf8'));
await writeFile(join(destination, 'THIRD_PARTY_LICENSES.txt'), notices.join('\n\n'));
console.log('Prepared FFmpeg runtime; build directory: ' + root);
