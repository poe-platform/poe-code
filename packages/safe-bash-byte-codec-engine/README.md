# Streaming binary codecs

Read the encoded bytes inside documents, images, and archives without building another set of binary codecs for each consumer. This engine supplies shared encoding and decoding operations for those file-processing workflows.

The Rust implementation runs natively and through WebAssembly in Node, browsers, and Workers, letting a format reader reuse the codec when its application moves between environments.

```mermaid
flowchart LR
    A["Binary or encoded chunks"]
    B["Shared Rust codec"]
    C["Owned output bytes"]
    A --> B --> C
```

| Format family              | Operations                                                   |
| -------------------------- | ------------------------------------------------------------ |
| Text encodings             | Base64, Base58, Base32, hexadecimal, binary, Z85, PEM                |
| Document/image compression | TIFF/PDF LZW, GIF LZW decoding, PackBits, PDF RunLength      |
| PDF text encodings         | ASCIIHex and ASCII85 decoding                                |
| Compressed streams         | Raw DEFLATE, zlib, gzip                                      |
| Image primitives           | PNG row reconstruction and QOI encoding/decoding             |
| Shell text                 | Escape decoding, diagnostic quoting, Unicode case conversion |

## Use it

Internal consumers can encode a byte value directly:

```ts
import { encodeBase64 } from "safe-bash-byte-codec-engine";

console.log(encodeBase64(new TextEncoder().encode("hello"))); // aGVsbG8=
```

For streaming, `RustByteCodec.push(input, output, final?)` returns the consumed byte count, written byte count, and a `CodecStatus`. Keep unread input for the next call. On `CodecStatus.Yield`, check cancellation and execution budgets before resuming. `RustLzwEncoder.push(input, final?)` instead yields owned output chunks. Always close codec instances when finished or abandoned.

`RustInflater.push(input, output)` reports zlib status `2` when a preset dictionary is required, with its unsigned Adler-32 in `dictionaryId`. Call `setDictionary(dictionary)` and resume with the unread input. The setter accepts at most 64 KiB and returns `0` on success, `-3` for a mismatched dictionary (which can be retried), or `-2` for an invalid stream state. Raw DEFLATE callers can supply dictionary history before decoding. Reset clears the history.

## Behavior and limits

Codec transfers are capped at 64 KiB per call; this is a transfer bound, not a total-output quota. Each format has explicit validation and recovery rules. Base decoders can emit a decoded prefix before reporting invalid input, so stage output when a failed decode must not publish partial data. Base58 uses the GNU 9.11 Bitcoin alphabet and preserves leading zeros. It publishes only at EOF, with no partial output on invalid input. Its whole-number conversion uses O(n²) work and O(n) storage; conversion, replacement copies, and EOF output are resumable in bounded steps. Z85 requires complete groups. LZW callers choose whether missing end codes are recoverable. Exhaust one encoder push before starting another.

`RustByteCodec` accepts a fourth argument with `reserve(bytes): () => void`; `RustInflater` accepts it as its second argument. This admits native codec state before construction and releases the reservation on close. Base58 also admits digit storage before allocation, including replacement overlap, and retires it on completion or invalid input. Failed growth closes the codec; callers must close it when abandoning conversion. Input/output buffers and shared Wasm overhead remain outside that reservation.

See [base encodings](../safe-bash-base-encoding-engine/README.md) for shell commands and [the exported API](src/index.ts) for codec types.
