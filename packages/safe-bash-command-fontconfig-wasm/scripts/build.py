import hashlib
import json
import os
import shutil
import subprocess
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LOCAL = ROOT / '.local'
DIST = ROOT / 'dist'
LOCAL.mkdir(exist_ok=True)
DIST.mkdir(exist_ok=True)


def download(url, sha256):
    path = LOCAL / url.rsplit('/', 1)[-1]
    if not path.exists():
        print('Downloading ' + path.name, flush=True)
        with urllib.request.urlopen(url, timeout=120) as response, path.open('wb') as output:
            shutil.copyfileobj(response, output)
    if hashlib.sha256(path.read_bytes()).hexdigest() != sha256:
        raise ValueError('Source checksum mismatch: ' + path.name)
    return path


def run(args, cwd=LOCAL, env=None):
    result = subprocess.run([str(arg) for arg in args], cwd=cwd, env=env, text=True,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if result.returncode:
        raise RuntimeError(' '.join(str(arg) for arg in args) + '\n' + result.stdout[-12000:])
    return result.stdout


def sources():
    sdk = LOCAL / 'install'
    if not sdk.exists():
        archive = download('https://storage.googleapis.com/webassembly/emscripten-releases-builds/linux/32b8ae819674cb42b8ac2191afeb9571e33ad5e2/wasm-binaries.tar.xz',
                           '2ad887035e3e5cac78abcaeca3b3881897f03b9919d008cbc0ef41d7641247c9')
        run(['tar', '-xf', archive])
    for entry in json.loads((ROOT / 'sources.lock.json').read_text()):
        archive = download(entry['url'], entry['sha256'])
        if not (LOCAL / entry['directory']).exists():
            run(['tar', '-xf', archive])
    return sdk


def fontconfig():
    sdk = sources()
    prefix = LOCAL / 'prefix'
    prefix.mkdir(exist_ok=True)
    # Patch only FreeType's ANSI stream, leaving the shared VFS untouched.
    ftsystem = LOCAL / 'ftsystem.c'
    patched = run(['patch', '--silent', '--output=-',
                   LOCAL / 'freetype-2.14.1/src/base/ftsystem.c', ROOT / 'src/ftsystem.patch'])
    if not ftsystem.exists() or ftsystem.read_text() != patched:
        ftsystem.write_text(patched)
        (prefix / 'lib/libfreetype.a').unlink(missing_ok=True)
    temp = LOCAL / 'tmp'
    temp.mkdir(exist_ok=True)
    # Check the backend while its headers are present; cached dist restores
    # intentionally do not contain the downloaded FreeType build tree.
    run(['cc', '-DFT2_BUILD_LIBRARY', '-Wall', '-Wextra', '-Werror',
         '-I' + str(LOCAL / 'freetype-2.14.1/include'), '-I' + str(LOCAL),
         ROOT / 'src/ftsystem.test.c', '-o', LOCAL / 'stream-test'],
        env={**os.environ, 'TMPDIR': str(temp)})
    run([LOCAL / 'stream-test', ROOT / 'src/fixtures/DejaVuSansMono.ttf.gz'])
    config = LOCAL / 'em-config'
    config.write_text(f'LLVM_ROOT = {str(sdk / "bin")!r}\nBINARYEN_ROOT = {str(sdk)!r}\nNODE_JS = {shutil.which("node")!r}\n')
    em = sdk / 'emscripten'
    # Emscripten's link() is a stub; use Fontconfig's upstream directory locks.
    env = {**os.environ, 'TMPDIR': str(temp), 'EM_CONFIG': str(config), 'EM_CACHE': str(LOCAL / 'em-cache'),
           'ac_cv_func_link': 'no', 'EMCC_CORES': '1', 'CC': str(em / 'emcc'), 'CXX': str(em / 'em++'), 'AR': str(em / 'emar'),
           'RANLIB': str(em / 'emranlib'), 'CFLAGS': '-O2', 'CXXFLAGS': '-O2',
           'CPPFLAGS': '-I' + str(prefix / 'include'), 'LDFLAGS': '-L' + str(prefix / 'lib'),
           'PKG_CONFIG_LIBDIR': str(prefix / 'lib/pkgconfig'), 'PATH': str(em) + ':' + os.environ['PATH']}
    host = LOCAL / 'host'
    if not (host / 'bin/gperf').exists():
        run(['./configure', '--prefix=' + str(host)], LOCAL / 'gperf-3.3')
        run(['make', '-j4'], LOCAL / 'gperf-3.3')
        run(['make', 'install'], LOCAL / 'gperf-3.3')
    env['PATH'] = str(host / 'bin') + ':' + env['PATH']
    for name, library, options in [
        ('freetype-2.14.1', 'libfreetype.a', ['--without-zlib', '--without-png', '--without-bzip2', '--without-harfbuzz', '--without-brotli']),
        ('expat-2.11.0', 'libexpat.a', ['--without-docbook', '--without-examples', '--without-tests', '--without-xmlwf']),
        ('fontconfig-2.16.0', 'libfontconfig.a', ['--disable-docs', '--disable-cache-build', '--with-default-fonts=/usr/share/fonts', '--with-cache-dir=/var/cache/fontconfig', '--with-add-fonts=/usr/local/share/fonts', '--with-baseconfigdir=/etc/fonts', '--with-configdir=/etc/fonts/conf.d']),
    ]:
        if (prefix / 'lib' / library).exists():
            continue
        print('Building ' + name, flush=True)
        directory = LOCAL / name
        run(['./configure', '--prefix=' + str(prefix), '--host=wasm32-unknown-none', '--disable-shared', '--enable-static', *options], directory, env)
        if name.startswith('fontconfig'):
            run(['make', '-j4', 'SUBDIRS=src'], directory, env)
            run(['make', 'install'], directory / 'src', env)
        else:
            stream = ['FTSYS_SRC=' + str(ftsystem)] if name.startswith('freetype') else []
            run(['make', '-j4', *stream], directory, env)
            run(['make', 'install', *stream], directory, env)
    fc = LOCAL / 'fontconfig-2.16.0'
    runtime = DIST / 'runtime'
    runtime.mkdir(exist_ok=True)
    commands = ['fc-list', 'fc-match', 'fc-scan', 'fc-query', 'fc-cache', 'fc-pattern']
    objects = []
    for command in commands:
        obj = LOCAL / (command + '.o')
        run([em / 'emcc', '-O2', '-DHAVE_CONFIG_H', '-Dmain=' + command.replace('-', '_') + '_main', '-Dlongopts=' + command.replace('-', '_') + '_longopts',
             '-I' + str(fc), '-I' + str(prefix / 'include'), '-I' + str(fc / command), '-I' + str(prefix / 'include/freetype2'),
             '-c', fc / command / (command + '.c'), '-o', obj], env=env)
        objects.append(obj)
    run([em / 'emcc', '-O2', ROOT / 'src/main.c', *objects, prefix / 'lib/libfontconfig.a',
         prefix / 'lib/libfreetype.a', prefix / 'lib/libexpat.a', '-lm',
         '-sMODULARIZE=1', '-sEXPORT_NAME=createMedia', '-sENVIRONMENT=web,worker,node', '-sINVOKE_RUN=0',
         '-sEXIT_RUNTIME=1', '-sALLOW_MEMORY_GROWTH=1', '-sIMPORTED_MEMORY=1', '-sINITIAL_MEMORY=33554432',
         '-sMAXIMUM_MEMORY=134217728', '-sSTACK_SIZE=2097152',
         '-sEXPORTED_RUNTIME_METHODS=SYSCALLS,HEAPU8,mmapAlloc,FS,callMain,ENV',
         '-sEXPORTED_FUNCTIONS=_main,_free', '-sFORCE_FILESYSTEM=1', '-o', runtime / 'fontconfig.cjs'], env=env)
    licenses = DIST / 'licenses'
    shutil.rmtree(licenses, ignore_errors=True)
    licenses.mkdir()
    for source in ['LICENSE', 'system/lib/libc/musl/COPYRIGHT', 'system/lib/compiler-rt/LICENSE.TXT']:
        shutil.copyfile(em / source, licenses / ('emscripten-' + source.replace('/', '-')))
    for directory, source in [('fontconfig-2.16.0', 'COPYING'), ('freetype-2.14.1', 'docs/FTL.TXT'), ('freetype-2.14.1', 'docs/GPLv2.TXT'), ('expat-2.11.0', 'COPYING')]:
        shutil.copyfile(LOCAL / directory / source, licenses / (directory + '-' + Path(source).name))


if __name__ == "__main__":
    fontconfig()
