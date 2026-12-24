import { readFile, mkdir, writeFile, rm, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeBuild } from '../../safe-bash-media-wasm/scripts/native-build.mjs';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const build = await nativeBuild('mupdf-wasm');
const [source] = JSON.parse(await readFile(new URL('./sources.json', import.meta.url), 'utf8'));
const directory = await build.source(source);
build.run('patch', ['--batch', '--directory', directory, '-p1', '-i', join(packageRoot, 'scripts/cancellation-poll.patch')]);
const destination = join(packageRoot, 'dist/runtime');
await mkdir(destination, { recursive: true });
const link = ['-fwasm-exceptions', '-sSUPPORT_LONGJMP=wasm',
  '-sMODULARIZE=1', '-sEXPORT_NAME=createMedia', '-sENVIRONMENT=web,worker,node',
  '-sINVOKE_RUN=0', '-sEXIT_RUNTIME=1', '-sALLOW_MEMORY_GROWTH=1', '-sIMPORTED_MEMORY=1',
  '-sINITIAL_MEMORY=33554432', '-sMAXIMUM_MEMORY=536870912', '-sSTACK_SIZE=2097152',
  '-sEXPORTED_RUNTIME_METHODS=SYSCALLS,HEAPU8,mmapAlloc,FS,callMain,ENV',
  '-sEXPORTED_FUNCTIONS=_main,_free', '-sFORCE_FILESYSTEM=1'];
const executable = join(destination, 'mutool.cjs');
build.run('make', ['-j4', 'OS=wasm', 'build=small', 'threading=no', 'mujs=no',
  'HAVE_CURL=no', 'HAVE_LIBCRYPTO=no', 'XCFLAGS=-DTOFU_CJK_EXT',
  'XEXE_LDFLAGS=' + link.join(' '), 'MUTOOL_EXE=' + executable, executable], directory);

const notices = ['MuPDF source: ' + source.url + '\nSHA-256: ' + source.sha256,
  await readFile(join(directory, 'COPYING'), 'utf8')];
for (const root of ['thirdparty', 'resources']) {
  for (const entry of await readdir(join(directory, root), { recursive: true, withFileTypes: true })) {
    const name = entry.name.toUpperCase();
    const filename = join(entry.parentPath, entry.name);
    const path = relative(directory, filename);
    if (entry.isFile() && (name.startsWith('COPYING') || name.startsWith('LICENSE') || name.startsWith('NOTICE')
      || name.startsWith('COPYRIGHT') || name === 'OFL.TXT' || name === 'FTL.TXT'
      || path === 'thirdparty/libjpeg/README' || path.startsWith('resources/hyphen/license/'))) {
      notices.push(path + '\n\n' + await readFile(filename, 'utf8'));
    }
  }
}
notices.push(await readFile(join(build.emscripten, 'LICENSE'), 'utf8'));
await writeFile(join(destination, 'THIRD_PARTY_LICENSES.txt'), notices.join('\n\n'));
await rm(build.root, { recursive: true, force: true });
