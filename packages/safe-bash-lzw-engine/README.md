# Rust LZW codec

Encode and decode TIFF strips and PDF streams with one streaming Rust implementation, usable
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

`RustLzwDecoder` takes the PDF `EarlyChange` value (default `1`). Its
`push(input, output)` writes into your output buffer and returns `read`, `written`
and `status` (`LzwStatus.Input`, `Output`, `End` or `Invalid`). Both transfers are
capped at 64 KiB per call. Keep unread input and call again when output fills;
an empty output buffer can still consume clear and end codes. The fixed dictionary
does not grow with decoded output. Always call `close()` when finished. Callers
choose whether an input ending before `End` is recoverable or truncated.

Workers use a statically imported Wasm module. Other environments compile the
embedded module on first use. Neither path reads host files or accesses the network.
