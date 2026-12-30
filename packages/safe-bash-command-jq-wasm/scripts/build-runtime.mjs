import { readFile, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeBuild } from '../../safe-bash-media-wasm/scripts/native-build.mjs';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const build = await nativeBuild('jq-wasm');
const sources = JSON.parse(await readFile(new URL('./sources.json', import.meta.url), 'utf8'));
for (const entry of sources) await build.source(entry);
const { root, prefix, run, env, emscripten } = build;
const destination = join(packageRoot, 'dist/runtime');
await mkdir(destination, { recursive: true });
Object.assign(env, { CFLAGS: '-O2', CXXFLAGS: '-O2 -fexceptions', CPPFLAGS: '-I' + join(prefix, 'include'), LDFLAGS: '-L' + join(prefix, 'lib') });
const link = ['-O2', '-sMODULARIZE=1', '-sEXPORT_NAME=createMedia', '-sENVIRONMENT=web,worker,node',
  '--js-library', fileURLToPath(new URL('../../safe-bash-media-wasm/scripts/timezone.jslib', import.meta.url)),
  '-sINVOKE_RUN=0', '-sEXIT_RUNTIME=1', '-sALLOW_MEMORY_GROWTH=1', '-sIMPORTED_MEMORY=1',
  '-sINITIAL_MEMORY=33554432', '-sMAXIMUM_MEMORY=268435456', '-sSTACK_SIZE=2097152',
  '-sEXPORTED_RUNTIME_METHODS=SYSCALLS,HEAPU8,mmapAlloc,FS,callMain,ENV', '-sEXPORTED_FUNCTIONS=_main,_free', '-sFORCE_FILESYSTEM=1'];
const directory = join(root, 'jq-1.8.2');
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/module-order.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/zero-width.patch')]);
run('patch', ['--batch', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/stdout-buffer.patch')]);
run('patch', ['--batch', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/directory-input.patch')]);
run('patch', ['--batch', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/input-buffer.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/cancellation-poll.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/timezone-name.patch')]);
run('patch', ['--batch', '--forward', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/localtime-instant.patch')]);
run('./configure', ['--host=wasm32-unknown-none', '--disable-shared', '--enable-static',
  '--disable-docs', '--with-oniguruma=builtin', '--disable-maintainer-mode'], directory);
// Emscripten's linkable pthread stubs satisfy configure, but this build cannot
// create threads. Disable jq's threaded tests and thread-local allocator paths.
run('make', ['-j4', 'CPPFLAGS=' + env.CPPFLAGS + ' -UHAVE_PTHREAD'], directory);
run(join(emscripten, 'emcc'), [...link, join(directory, 'src/main.o'), join(directory, '.libs/libjq.a'),
  join(directory, 'vendor/oniguruma/src/.libs/libonig.a'), '-lm', '-o', join(destination, 'jq.cjs')]);
const licenses = ['jq-1.8.2/COPYING', 'jq-1.8.2/vendor/oniguruma/COPYING'];
const notices = await Promise.all(licenses.map(async name => name + '\n\n' + await readFile(join(root, name), 'utf8')));
notices.push(await readFile(join(emscripten, 'LICENSE'), 'utf8'));
await writeFile(join(destination, 'THIRD_PARTY_LICENSES.txt'), notices.join('\n\n'));
await rm(root, { recursive: true, force: true });
