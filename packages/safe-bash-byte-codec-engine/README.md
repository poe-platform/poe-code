# Rust byte codecs

Encode and decode TIFF/PSD PackBits, PDF RunLength and TIFF/PDF LZW; decode
GIF LZW and PDF ASCIIHex/ASCII85; encode and decode GNU Base64, Base32,
hexadecimal, binary and Z85 encodings, plus PEM decoding, shell escape decoding, diagnostic quoting, Unicode case conversion
and streaming raw DEFLATE, zlib and gzip, plus PNG pass layouts, row filtering, pixel expansion and QOI encoding/decoding.
The shared Rust implementations run through WebAssembly in Node,
browsers and Workers, or directly from Rust.

`safe-bash-byte-codec-engine/quote` provides `quoteBytes(bytes, shell, unicode = false)`.
It returns owned UTF-8 bytes using GNU diagnostic quoting (`false`), shell quoting (`true`),
or filename quoting (`"filename"`, leaving safe names unquoted). The Unicode mode uses
a fixed glibc 2.31 printable-character profile and escapes invalid UTF-8 bytes.
Rust callers use `quote::quote(bytes, style, unicode)`.

`safe-bash-byte-codec-engine/case` provides `convertCaseCharacter(character, uppercase, unicode)`
and `convertCaseChunk(bytes, uppercase, unicode, firstOnly = false)`. Simple character mappings
preserve `ß` and avoid contextual final sigma; byte locales change ASCII only. Each chunk returns
owned `bytes` and a `read` count, consuming at most 1027 bytes without splitting valid UTF-8.
Invalid bytes remain unchanged. With `firstOnly`, only the first byte or UTF-8 character is consumed.

```ts
import {RustLzwEncoder} from "safe-bash-byte-codec-engine";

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

`RustByteCodec` (also exported as `RustByteDecoder`) accepts `CodecFormat.Lzw` (default), `Hex`, `Ascii85`,
`RunLength`, `Gif`, `PackBits`, `Base64`, `Base64Url`, `Base32`, `Base32Hex`,
`Base16`, `Base2Msbf`, `Base2Lsbf`, `Z85` or decode-only `Base64Permissive`. Its second argument is the LZW
`EarlyChange` value (default `1`), the GIF minimum code size (default `8`),
or the base decoder's ignore-garbage flag (default `false`). Base decoders
preserve GNU padding validation and return any decoded prefix before `Invalid`.
For base encoding, pass `true` as the third argument and the wrapping width
as the second (`0` disables wrapping). Encoding emits complete symbols as input
arrives and pads the final group only when the caller marks the input final.
Z85 requires complete four-byte input groups and rejects NUL even with ignored
garbage. For GNU-compatible Z85 error output, validate each 30 KiB input block
before encoding it.
`push(input, output, final?)` writes into your output buffer and returns `read`,
`written` and `status` (`CodecStatus.Input`, `Output`, `End`, `Finalize` or a format error).
Both transfers are capped at 64 KiB per call. Keep unread input and call again
when output fills; an empty output buffer can still consume end markers.
`Finalize` stops at a text delimiter before recovering a partial group. Close
the input source, discard unread input and push empty input with `final: true`.
Final input preserves PDF recovery for odd hex digits, partial ASCII85 groups
and truncated PDF runs. PackBits validates complete literal packets before emitting pixels,
ignores no-op bytes and reports truncated literal/repeat packets. LZW callers choose whether missing end codes are recoverable.
Decoder state stays bounded independently of output size. Always call `close()`
when finished.

`RustByteCodec` accepts an optional fourth argument with
`reserve(bytes): () => void`; `RustInflater` accepts it as the second argument.
Reservation happens before native state construction, and `close()` releases it
once. Byte-codec charges include the session and its boxed dictionary. Inflate
reserves the session plus a conservative 64 KiB for the pinned zlib implementation's
history, tables and alignment. Input/output buffers, the shared Wasm runtime and
its fixed transfer buffers remain caller/runtime overhead. Omit this argument to
retain the existing behavior; share one budget across concurrent instances.

`encodeBase64(input, wrap = 0)` returns standard padded Base64 text, using the
same Rust encoder with bounded transfers. A positive width wraps lines without
adding a trailing newline; the default leaves the text unwrapped.
`encodeBase64Chunks(input, signal)` accepts an async byte stream and yields
unwrapped Base64 text in chunks of at most 4096 characters. It preserves
backpressure and releases the encoder when the stream ends or is cancelled.
`decodePem(input)` validates a single PEM envelope and returns owned decoded bytes.
BEGIN/END labels must match; whitespace and arbitrary Base64 line wrapping are accepted.
Rust callers use `pem::decode(input)` to retain the label alongside the decoded bytes.

`RustPngRowDecoder(stride, filter)` reconstructs one PNG row in place. Pass each
row chunk and the corresponding previous-row bytes to `push(row, previous)`;
missing previous-row bytes are zero. Pixel strides are 1–8 bytes and filters are
0–4. Predictor history survives chunk boundaries; use a new decoder for each row
and call `close()` when finished. Rust callers use `png::unfilter` directly.
`pngPasses(width, height, interlaced)` returns nonempty scanline passes in stream order,
with pixel origins (`x`, `y`), steps (`dx`, `dy`), and pass dimensions (`width`, `height`).
Rust callers use `png::passes`; both paths share the Adam7 layout and skip empty passes.

`unfilterPngRow(row, previous, stride, filter)` reconstructs a complete row in place
with bounded transfers and no retained state. It also accepts PDF component strides
larger than eight bytes, without allocating a full row in Wasm. Missing previous-row
bytes are zero; the previous row remains unchanged.
`filterPngRow(row, previous, stride, filter)` filters a row in place and returns
the filter used. Filters 0–4 are explicit; 5 selects the smallest sum of absolute
signed residuals, choosing the lowest filter on ties. It uses bounded scratch
buffers even for wide rows. Native Rust callers use `png::filter` and `png::scores`.

`unfilterTiffRows(bytes, colors, depth, columns)` reconstructs complete PDF TIFF Predictor 2
rows in place. Short rows are batched through Wasm. It supports 1-, 2-, 4-, 8- and 16-bit big-endian samples, clears packed
padding, and keeps Wasm transfers bounded even for wide multicomponent pixels.
Rust callers use `pdf::unfilter_tiff`; 8-bit samples reuse the PNG Sub predictor.

`writePngPixels(row, rgba, depth, color, palette?, transparency?, rgba16?, stride?)`
expands packed, indexed, grayscale, RGB and RGBA samples into caller-owned output.
It preserves 16-bit samples in `rgba16` and gaps between Adam7 pixels when `stride`
is greater than one. Transfers are bounded to 4096 pixels. Native Rust callers use
`png::PixelDecoder` for the same palette lookup and full-precision transparency.

`RustQoiEncoder(alpha)` accepts complete RGBA pixels with `push(bytes, final)` and
yields owned QOI opcode chunks. Color indexes and runs survive chunk boundaries;
`alpha = false` makes pixels opaque. Pass `final = true` to flush the last run and
close the encoder, or call `close()` when abandoning input. Each Wasm transfer is
bounded to 4096 pixels. The caller supplies the QOI header and end marker.
Native Rust callers use `qoi::Encoder` with the same compression rules.
`RustQoiDecoder(count, alpha)` accepts opcode bytes and the end marker with
`push(bytes, final)`, yielding owned RGBA blocks of at most 4096 bytes. It validates
runs against the admitted pixel count, retains partial opcodes between pushes,
and stops at the first end marker (`done` becomes true), ignoring trailing bytes.
Mark the last input final to reject truncation. Exhaust each push and call `close()`
when abandoning input. Rust callers use `qoi::Decoder::push(input, pixels)` for
consumed-byte and written-pixel counts, and `finish()` to reject incomplete input.

`safe-bash-byte-codec-engine/escapes` exports `escapeBytes(input, zeroOctal?,
bareOctal?, unicode?, literalFormat?)` for `echo` and `printf` escape rules.
It accepts strings or raw bytes and returns owned `bytes` plus a `stop` flag for
`\c`. Set `unicode` to `{utf8, missingDigit}` to enable locale-aware Unicode
escapes and missing-digit diagnostics. Rust callers use `escapes::decode`, which
also supports ANSI-C quoting and stops at a caller-selected work boundary after
finishing the current escape.
`decodeEscapeChunk(input, options)` exposes the same bounded decoder to callers
that need cancellation checkpoints or output admission. It consumes up to 1024
bytes plus the remainder of the current escape, returning owned `bytes`, numeric
`warnings`, `read` and `stop`. Pass the remaining input on each call; `read` tells
you where to resume. Options are `zeroOctal`, `bareOctal`, `unicode` (true for
UTF-8, false for C locale, omitted to disable Unicode escapes), `literal` and
`shell` (`"quote"` for `$'…'`, `"parameter"` for `${value@E}`). Both shell modes
decode control escapes and stop at NUL; parameter mode leaves a backslash after
`\c\` available to start the next escape.

`RustInflater(windowBits)` decodes raw DEFLATE (`-15`), zlib (`15`), gzip (`31`)
or either wrapper (`47`). `push(input, output)` returns zlib's numeric `status`,
`message`, and `read`/`written` byte counts, including decoded bytes before a
checksum error. Transfers are capped at 64 KiB. Status `1` marks one complete
stream; unread bytes remain with the caller. `gzip` identifies a consumed gzip
header. `reset()` starts another stream with the same framing, and `close()`
releases the state. Callers control member handling, truncation recovery and
output limits.

`RustDeflater(windowBits, level = 6)` encodes raw DEFLATE (`-15`), zlib (`15`) or
gzip (`31`) at levels `0`–`9` (`-1` selects level `6`). `push(input, output, final?)`
returns numeric zlib `status`, `message`, and `read`/`written` byte counts. Transfers
are capped at 64 KiB; retain unread input and call again when output fills. Mark
the last input final, or send an empty final push. Status `1` means the wrapper
and checksum are complete. Always call `close()` to release the encoder.
Rust callers use `zlib::Encoder::new(level, windowBits)` with the same framing.

Rust callers use `deflate::deflate(input, level, header, emit)` for the shell's
legacy-hash DEFLATE output at levels 1–9. The returned bytes include the supplied
header; `emit` receives completed block prefixes with the existing PNG flush
boundaries. `deflate::pixel_runs(input, header)` encodes fixed-Huffman pixel runs.
Both accept whole input buffers and leave wrapper checksums to the caller.
`deflate::Encoder::new(level)` exposes the same raw encoder incrementally through
`push(input, output, final_chunk)`, returning `read`, `written` and `status`.
Retain unread input when output fills and mark the last input final (an empty
final push also works). History, tokens and pending output remain bounded;
input and output chunk boundaries do not change compressed bytes.

`encodePackBits(input)` encodes one TIFF/PSD row segment. Exhaust the returned
iterator before reusing input. Output chunks own their bytes and are at most
64 KiB; the codec uses fixed Wasm buffers and has no session to close. Row and
caller chunk boundaries remain the caller's responsibility. Set the second argument
`repeatPairs` to `true` for PDF RunLength packet choices; append PDF's `128` end marker
after all chunks.

Workers use a statically imported Wasm module. Other environments compile the
embedded module on first use. Neither path reads host files or accesses the network.

`decodeBase64(input)` accepts text or encoded byte views and returns bytes using the existing key and signature input rules: standard and URL symbols are accepted, unrelated characters are ignored, missing padding and noncanonical trailing bits are tolerated, and padded groups can be concatenated. Padding in either of the first two positions of a group ends decoding. GNU command decoding keeps its stricter validation.

`safe-bash-byte-codec-engine/ssh` formats and parses unencrypted OpenSSH Ed25519
keys with the same Rust binary codec as the native shell.
`formatOpenSshEd25519PrivateKey(seed, publicKey, comment, check)` accepts 32-byte
keys and a caller-generated random check integer. `parseOpenSshEd25519PrivateKey`
returns `{seed, pubKey, comment}`; `parseOpenSshEd25519PublicKey` returns
`{pubKey, comment}`. Invalid records return `undefined`.
`sshEd25519PubkeyBlob(publicKey)` produces the binary public-key record used for
fingerprints and signatures. Comments are not limited to a fixed Wasm buffer, and
temporary key buffers in Wasm are cleared before release.

The same `/ssh` entry point handles SSHSIG envelopes with
`parseSshSignature(armor)` and
`formatSshSignature(publicKey, namespace, hashAlgorithm, signature)`.
Namespaces and hash algorithm names are byte arrays. `sshSignaturePayload(namespace,
hashAlgorithm, digest)` produces the bytes to sign or verify after hashing the
message. Parsing rejects unsupported versions and non-Ed25519 key or signature
records; callers decide which message hashes and signers to accept.
