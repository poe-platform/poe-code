#!/usr/bin/env bash
set -euo pipefail

# Rebuild the checked-in interpreter on Linux x86_64; ordinary package builds
# copy the qualified binary and never download a toolchain.
package_dir=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "$package_dir/../../out"
build_dir=$(mktemp -d "$package_dir/../../out/python-runtime-build.XXXXXX")
trap 'rm -rf "$build_dir"' EXIT

download() {
  curl --fail --location --silent --show-error "$1" -o "$build_dir/$3"
  (cd "$build_dir" && echo "$2  $3" | sha256sum --check)
}

download https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-20/wasi-sdk-20.0-linux.tar.gz \
  7030139d495a19fbeccb9449150c2b1531e15d8fb74419872a719a7580aad0f9 sdk.tar.gz
# This is the wasi-libc revision shipped in SDK 20. Keep its two-path
# translation buffers distinct without changing the runtime/toolchain versions.
download https://raw.githubusercontent.com/WebAssembly/wasi-libc/1dfe5c302d1c5ab621f7abf04620fae92700fd22/libc-bottom-half/sources/posix.c \
  701a43a5c3c00f8fd6936fb8af7af625f07b008e7b94c808c8ee26cff12cb1d4 posix.c
patch --directory="$build_dir" -p1 < "$package_dir/src/vendor/wasi-libc-linkat.patch"
download https://github.com/vmware-archive/webassembly-language-runtimes/releases/download/python/3.12.0%2B20231211-040d5a6/libpython-3.12.0-wasi-sdk-20.0.tar.gz \
  f46bc497afbebc90966f3bc03a0de9697338227cc94a99abf8f1bebd2a7f087a python.tar.gz
download https://github.com/kateinoigakukun/wasi-vfs/releases/download/v0.6.3/libwasi_vfs-wasm32-unknown-unknown.zip \
  f94dc7fdabdefc0fed78b70f1ab100207db0558cbabb004dd9e5a0bdeec4256f vfs.zip
download https://github.com/kateinoigakukun/wasi-vfs/releases/download/v0.6.3/wasi-vfs-cli-x86_64-unknown-linux-gnu.zip \
  c9ee8179f6f0882abc37024fbe0cd678311aa8a29083fa364915ed4d29a69485 vfs-cli.zip
download https://github.com/WebAssembly/binaryen/releases/download/version_134.a/binaryen-version_134.a-x86_64-linux.tar.gz \
  1d36402f83ccef82f7d53ed5cc4a1f55b73b4e9e141e469397cdcdc33d46f6dd binaryen.tar.gz

mkdir -p "$build_dir/python" "$build_dir/vfs"
tar -xzf "$build_dir/sdk.tar.gz" -C "$build_dir"
tar -xzf "$build_dir/python.tar.gz" -C "$build_dir/python"
tar -xzf "$build_dir/binaryen.tar.gz" -C "$build_dir"
unzip -q "$build_dir/vfs.zip" -d "$build_dir/vfs"
unzip -q "$build_dir/vfs-cli.zip" -d "$build_dir/vfs"

# Let the runtime's outer Brotli stream share repeated bytecode across modules.
# Preserve each module's bytes and ZIP metadata; per-member DEFLATE hides them.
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

wrap=()
for symbol in pthread_create pthread_self pthread_key_create pthread_key_delete \
  pthread_getspecific pthread_setspecific pthread_mutex_init pthread_mutex_lock \
  pthread_mutex_trylock pthread_mutex_unlock pthread_cond_init pthread_cond_signal \
  pthread_cond_wait pthread_cond_timedwait clock_nanosleep; do
  wrap+=("-Wl,--wrap=$symbol")
done
"$build_dir/wasi-sdk-20.0/bin/clang" -O2 \
  -I"$build_dir/python/include/python3.12" "$package_dir/src/vendor/threads.c" \
  "$package_dir/src/vendor/process-clocks.c" \
  "$build_dir/posix.c" \
  -L"$build_dir/python/lib/wasm32-wasi" -lpython3.12 \
  -lwasi-emulated-getpid -lwasi-emulated-signal -lwasi-emulated-process-clocks \
  -Wl,-z,stack-size=524288 -Wl,--stack-first -Wl,--initial-memory=10485760 \
  -Wl,--max-memory=268435456 -Wl,--export=__stack_pointer "${wrap[@]}" \
  "$build_dir/vfs/libwasi_vfs.a" -Wl,-u,__wasi_vfs_force_link_init \
  -o "$build_dir/python.wasm"
"$build_dir/vfs/wasi-vfs" pack "$build_dir/python.wasm" \
  --dir "$build_dir/python/usr::/usr" -o "$build_dir/packed.wasm"
"$build_dir/binaryen-version_134.a/bin/wasm-opt" "$build_dir/packed.wasm" -O2 \
  --asyncify --pass-arg=asyncify-imports@python_threads.yield \
  --stack-check --enable-bulk-memory --enable-sign-ext -o "$build_dir/ready.wasm"
mv "$build_dir/ready.wasm" "$package_dir/src/vendor/python.wasm"
sha256sum "$package_dir/src/vendor/python.wasm"
