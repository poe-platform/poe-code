#!/usr/bin/env bash
set -euo pipefail

# Rebuild on Linux x86_64 after installing this package's pinned dependencies.
# Ordinary package builds use the qualified binary and download no toolchain.
package_dir=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "$package_dir/../../out"
build_dir=$(mktemp -d "$package_dir/../../out/csvkit-runtime-build.XXXXXX")
trap 'rm -rf "$build_dir"' EXIT
export TMPDIR="$build_dir"

download() {
  curl --fail --location --silent --show-error "$1" -o "$build_dir/$3"
  (cd "$build_dir" && echo "$2  $3" | sha256sum --check)
}

download https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-20/wasi-sdk-20.0-linux.tar.gz \
  7030139d495a19fbeccb9449150c2b1531e15d8fb74419872a719a7580aad0f9 sdk.tar.gz
download https://github.com/vmware-archive/webassembly-language-runtimes/releases/download/python/3.12.0%2B20231211-040d5a6/libpython-3.12.0-wasi-sdk-20.0.tar.gz \
  f46bc497afbebc90966f3bc03a0de9697338227cc94a99abf8f1bebd2a7f087a python.tar.gz
download https://github.com/kateinoigakukun/wasi-vfs/releases/download/v0.4.0/libwasi_vfs-wasm32-unknown-unknown.zip \
  ad61d05859f1c0ebb5516f1961ab799cb717b26a355bafb74ddc254cb26b44ce vfs.zip
download https://github.com/kateinoigakukun/wasi-vfs/releases/download/v0.4.0/wasi-vfs-cli-x86_64-unknown-linux-gnu.zip \
  702c2ec07dfb3f8c929664f64ee7ce4c4cfefb4f5f104017af762c5223215c57 vfs-cli.zip
download https://github.com/WebAssembly/binaryen/releases/download/version_123/binaryen-version_123-x86_64-linux.tar.gz \
  e959f2170af4c20c552e9de3a0253704d6a9d2766e8fdb88e4d6ac4bae9388fe binaryen.tar.gz

mkdir -p "$build_dir/python" "$build_dir/vfs"
tar -xzf "$build_dir/sdk.tar.gz" -C "$build_dir"
tar -xzf "$build_dir/python.tar.gz" -C "$build_dir/python"
tar -xzf "$build_dir/binaryen.tar.gz" -C "$build_dir"
unzip -q "$build_dir/vfs.zip" -d "$build_dir/vfs"
unzip -q "$build_dir/vfs-cli.zip" -d "$build_dir/vfs"

# The upstream library archive contains separately compiled bytecode. Preserve
# the exact standard library from the interpreter CSVKit already ships.
cd "$package_dir"
node --input-type=module - "$build_dir/python/usr/local/lib/python312.zip" <<'NODE'
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {WASI,File,OpenFile,ConsoleStdout,PreopenDirectory} from '@bjorn3/browser_wasi_shim';
const chunks=[];
let stderr='';
const wasi=new WASI(['python','-B','-c',"import sys;sys.stdout.buffer.write(open('/usr/local/lib/python312.zip','rb').read())"],[],[
 new OpenFile(new File([])),new ConsoleStdout(bytes=>chunks.push(Buffer.from(bytes))),
 new ConsoleStdout(bytes=>stderr+=new TextDecoder().decode(bytes)),new PreopenDirectory('/',new Map())
],{debug:false});
const bytes=readFileSync(createRequire(import.meta.url).resolve('@antonz/python-wasi/dist/python.wasm'));
const {instance}=await WebAssembly.instantiate(bytes,{wasi_snapshot_preview1:wasi.wasiImport});
assert.equal(wasi.start(instance),0,stderr);
assert.equal(stderr,'');
writeFileSync(process.argv[2],Buffer.concat(chunks));
NODE

# Let the outer Brotli stream share repeated bytecode across ZIP entries.
python3 - "$build_dir/python/usr/local/lib/python312.zip" <<'PY'
import sys
from zipfile import ZipFile, ZIP_STORED
path = sys.argv[1]
with ZipFile(path) as source:
    entries = [(info, source.read(info)) for info in source.infolist()]
with ZipFile(path, 'w') as target:
    for info, data in entries:
        target.writestr(info, data, compress_type=ZIP_STORED)
PY

"$build_dir/wasi-sdk-20.0/bin/clang" "$package_dir/vendor/python/main.c" \
  -I"$build_dir/python/include/python3.12" \
  "$build_dir/python/lib/wasm32-wasi/libpython3.12.a" "$build_dir/vfs/libwasi_vfs.a" \
  -Wl,-z,stack-size=524288 -Wl,--stack-first -Wl,--initial-memory=10485760 \
  -lwasi-emulated-getpid -lwasi-emulated-signal -lwasi-emulated-process-clocks \
  -o "$build_dir/python.wasm"
# wasi-vfs snapshots host file metadata; byte-identical rebuilds are not assumed.
"$build_dir/vfs/wasi-vfs" pack "$build_dir/python.wasm" \
  --mapdir "/usr::$build_dir/python/usr" -o "$build_dir/packed.wasm"
BINARYEN_CORES=2 "$build_dir/binaryen-version_123/bin/wasm-opt" -O2 --strip-debug --strip-producers \
  "$build_dir/packed.wasm" -o "$package_dir/vendor/python/python.wasm"
sha256sum "$package_dir/vendor/python/python.wasm"
