# safe-bash-base-encoding-engine

Stream Base64, Base32, hexadecimal, binary and Z85 through Safe Bash's
`base64`, `base32` and `basenc` commands. Wrapping, ignored characters,
input limits and cancellation retain their command behavior. Base64, Base32,
hexadecimal and binary encoding and decoding share bounded Rust implementations with the
native shell and run through WebAssembly in portable environments.
