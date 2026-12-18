# Portable Compression

Add compressed input and output to a byte-processing pipeline without collecting the whole result first. The portable codec streams raw DEFLATE, zlib, and gzip chunks, letting the downstream consumer control the pace.

Use it inside a document, archive, or network adapter that already owns its input and destination. Shared cancellation, cleanup, and optional memory admission help it fit into that surrounding workflow; the codec itself does not provide a whole-operation memory cap.

```mermaid
flowchart LR
    Need["Compressed input or bytes to encode"] --> Work["Process chunks as the consumer is ready"]
    Work --> Result["Feed decoded data or<br/>compressed output onward"]
```

## Get started

```ts
import { createCompressionCodec } from "@poe-code/compression";

const { codec, CodecReader } = createCompressionCodec();
const reader = new CodecReader(source, signal);
try {
  for await (const bytes of codec(reader, { mode: "inflate-zlib" }, signal)) {
    await destination.write(bytes);
  }
} finally {
  await reader.close();
}
```

## Usage notes

Incremental raw DEFLATE, zlib and gzip codecs for byte streams, using bounded Rust/WebAssembly encoding and decoding. This private workspace is bundled by public consumers, including its statically imported Wasm module for Workers.

Modes: `gzip`, `gunzip`, `deflate-raw`, `inflate-raw`, `deflate-zlib`, `inflate-zlib`. Output chunks are owned and at most 64 KiB; consumers control backpressure. Pass runtime hooks for scheduling, input validation and diagnostics. Limits belong to callers. Raw and zlib decoders restore trailing input to the reader; gzip retains member admission and padding policy. Set `singleMember: true` with `gunzip` to require EOF immediately after one member, rejecting padding, trailing bytes and additional members. Readers own input retirement and must be closed in `finally`. Closing a reader waits for input retirement and prevents an in-flight read from delivering another chunk; source failures and caller cancellation still propagate.

The codec accepts bytes only, with no filesystem or container dependency. File adapters use the caller's injected filesystem. Other compression engines remain with their current owners until a concrete shared consumer requires migration.

For existing in-memory APIs, `createByteCodec({ direction: "decode", format: "zlib" })` exposes a synchronous `push(bytes, final)` iterator. Drain each iterator before pushing again and call `close()` in `finally`; stopping an iterator early closes its codec. Explicitly closing a suspended codec makes its next iterator step fail as closed, without resuming backend work or reporting successful completion. Formats are `raw`, `zlib`, and `gzip`. The explicit decode-only `zlib-or-gzip` selection preserves legacy readers that accept either wrapper, including a zlib member following gzip. Gzip supports concatenated members and terminal zero padding. `consumed` reports bytes consumed from the last push. `ByteCodecError.code` distinguishes invalid data from truncation so format owners can preserve recovery policies.

`transformBytes(bytes, options)` collects the result for explicit in-memory convenience operations. It is not a streaming file API and does not establish bounded memory for an image, PDF or document workflow. Those workflows must supply incremental input/output and keep any seek-dependent state in caller-authorized storage.

The async `codec` options, `createByteCodec` and `transformBytes` accept
`memoryBudget: { reserve(bytes): () => void }`. Reservations
precede decoder construction and output allocation; the callback may throw to deny
admission. Decoder reservations last until close. Streaming output is charged until
the iterator advances or returns; callers retaining chunks must account for them.
`transformBytes` additionally charges retained chunks and the combined result until
ownership transfers to its caller. Releases run on success and failure. Charges
exclude caller-owned input, encoder backend storage, shared Wasm scratch space and
runtime overhead; this is cooperative admission, not an RSS limit.
