# safe-bash-checksum-engine

Portable Rust/WebAssembly digests shared with native Safe Bash: MD5, SHA-1, SHA-2, SHA-3, BLAKE2b, SM3, POSIX CRC, CRC32, BSD and SysV checksums. Inputs stream through a fixed 64 KiB buffer without filesystem or network access. Import `sha256` from `safe-bash-checksum-engine/sha256` or `md5` from `safe-bash-checksum-engine/md5` for hashing without command registration; call the function with bytes, or use `.create()` for incremental `update`, `clone`, `digest`, `digestInto` and `destroy`.
