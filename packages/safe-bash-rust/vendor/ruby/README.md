Ruby 4.0.0 WASI and its bundled libraries from ruby.wasm 2.10.1:
https://github.com/ruby/ruby.wasm/releases/download/2.10.1/ruby-4.0-wasm32-unknown-wasip1-full.tar.gz

These are the prepared runtime bytes from `safe-bash-command-ruby` (see its
`scripts/build-runtime.mjs` for integrity verification, stripping, optimization,
and cancellation checkpoints). `libraries.zip` contains its `usr/local/lib`
files, excluding the static linker archive and gem download cache. Optional
`safe-bash-ruby-libraries` bundles are not included. The adjacent LICENSE
contains upstream notices and source distribution links.

Execution embeds these assets, never downloads code or runs a host process.

SHA-256 `ruby.wasm`: `fa449559f6d4810ff25767f0238885a09d3e70148c89e850171844c497de50d4`.
SHA-256 `libraries.zip`: `90dba2c79de037c4c4f956304856cbb5caeab2170ae0add186d2034f77bde40c`.
