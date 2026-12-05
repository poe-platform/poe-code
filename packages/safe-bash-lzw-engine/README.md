# Rust LZW encoder

Encode TIFF strips and PDF streams with one streaming Rust implementation, usable
through WebAssembly in Node, browsers and Workers, or directly from Rust.

```ts
import {RustLzwEncoder} from "safe-bash-lzw-engine";

const encoder = new RustLzwEncoder(4096);
try {
  for await (const input of source) {
    for (const output of encoder.push(input)) await sink.write(output);
  }
  for (const output of encoder.push(new Uint8Array(), true)) await sink.write(output);
} finally {
  encoder.close();
}
```

The encoder uses TIFF/PDF early-change codes and a bounded dictionary. Input is
unchanged; output chunks own their bytes and are at most the requested size,
capped at 64 KiB. Exhaust each push before starting another. Finishing or cancelling
a push closes the encoder; `close()` also releases an abandoned input stream.

Workers use a statically imported Wasm module. Other environments compile the
embedded module on first use. Neither path reads host files or accesses the network.
