# bzip2 API boundary qualification — interim

These diagnostic processes are excluded from peak-memory and CPU performance cells. Every attempted decode is followed by byte-exact recovery on the valid input. Full original bytes, native CLI exit/output hashes and Python outcomes are recorded in the fixture receipt. Returned output is not automatically a successful full-stream decode.

| Host / API | Valid / empty with size=1 | Concatenated streams | Trailing bytes | Block + combined CRC | Truncated footer + payload | Undersized destination | Oversized destination |
|---|---|---|---|---|---|---|---|
| node / published | Complete expected bytes / Complete expected bytes | Complete expected bytes | Complete expected bytes | Rejected / Rejected | Rejected / Rejected | Not applicable | Not applicable |
| node / foxglove | Complete expected bytes / Complete expected bytes | Returned 65536 bytes | Complete expected bytes | Rejected / Rejected | Rejected / Rejected | Rejected | Complete expected bytes |
| node / foxglove-small | Complete expected bytes / Complete expected bytes | Returned 65536 bytes | Complete expected bytes | Rejected / Rejected | Rejected / Rejected | Rejected | Complete expected bytes |
| node / js-dynamic | Complete expected bytes / Complete expected bytes | Returned 65536 bytes | Complete expected bytes | Rejected / Rejected | Rejected / Rejected | Not applicable | Not applicable |
| node / js-known | Complete expected bytes / Rejected | Rejected | Complete expected bytes | Rejected / Rejected | Rejected / Rejected | Rejected | Rejected |
| node / js-multi | Complete expected bytes / Rejected | Complete expected bytes | Rejected | Rejected / Rejected | Rejected / Rejected | Rejected | Rejected |
| node / legacy-wasm | Complete expected bytes / Complete expected bytes | Returned 65536 bytes | Complete expected bytes | Rejected / Rejected | Rejected / Rejected | Rejected | Complete expected bytes |
| bun / published | Complete expected bytes / Complete expected bytes | Complete expected bytes | Complete expected bytes | Rejected / Rejected | Rejected / Rejected | Not applicable | Not applicable |
| bun / foxglove | Complete expected bytes / Complete expected bytes | Returned 65536 bytes | Complete expected bytes | Rejected / Rejected | Rejected / Rejected | Rejected | Complete expected bytes |
| bun / foxglove-small | Complete expected bytes / Complete expected bytes | Returned 65536 bytes | Complete expected bytes | Rejected / Rejected | Rejected / Rejected | Rejected | Complete expected bytes |
| bun / js-dynamic | Complete expected bytes / Complete expected bytes | Returned 65536 bytes | Complete expected bytes | Rejected / Rejected | Rejected / Rejected | Not applicable | Not applicable |
| bun / js-known | Complete expected bytes / Rejected | Rejected | Complete expected bytes | Rejected / Rejected | Rejected / Rejected | Rejected | Rejected |
| bun / js-multi | Complete expected bytes / Rejected | Complete expected bytes | Rejected | Rejected / Rejected | Rejected / Rejected | Rejected | Rejected |
| bun / legacy-wasm | Complete expected bytes / Complete expected bytes | Returned 65536 bytes | Complete expected bytes | Rejected / Rejected | Rejected / Rejected | Rejected | Complete expected bytes |

Native bzip2 CLI and Python both return all concatenated-stream bytes and reject these checksum/truncation corruptions. Native CLI accepts trailing non-bzip2 bytes with its recorded warning. Direct buffer APIs may intentionally operate on one stream; their single-stream performance does not qualify whole-file CLI replacement. The JavaScript multi mode is a separate capability check, not part of the default/dynamic performance cohort. Destination options apply only to APIs that accept a known size. The original empty-input case supplies a one-byte destination for zero decoded bytes. seek-bzip treats numeric size as exact length, so its rejection here is not evidence of unsupported empty input; a separate exact-zero control is required.

The published command can write partial stdout before it discovers a CRC or truncated-footer error. Its nonzero exit remains a failed decode. That is different from an API returning complete successful output, and no partial-output trial is counted as successful work.

## Legacy wrapper allocation diagnostic

Actual decoder calls reproduced an output-sized allocation for a single 32-bit length field on node, bun. For the 1 MiB output, the wrapper requested 558 bytes for compressed input, 1,048,576 bytes for output, and another 1,048,576 bytes for the length field. A four-byte assertion failed after the output had been checked byte-for-byte. The package source uses `_malloc(destLength)` followed by an `i32` write.

This establishes unnecessary allocator capacity, not an exact 1 MiB physical-RSS saving or a leak. Internal libbz2 allocations are outside this call trace. The published artifact remains unchanged in all cost measurements.

Exact-size control: both JavaScript hosts decode the empty stream correctly with numeric size zero, in both single-stream and multistream modes. Numeric size one is rejected because the API requires exact length. This explains the empty-input entry above; it is not a decoder capability failure. [Original control processes](bzip2-empty-size-qualification.json).

The legacy wrapper also rejects the 16 MiB pseudorandom cold input after WASM memory grows from 16 MiB to about 21.1 MiB. Its source view was captured before allocation and is detached by growth. This is independently reproduced on Node and Bun with no WebAssembly interception or telemetry import; a later small decode still recovers exact bytes. Those two large-input cells receive no cost. [Unobserved growth controls](bzip2-unobserved-qualification.json).

[Fixture/native outcomes](bzip2-boundary-fixtures.json) · [All diagnostic outcomes and original run keys](bzip2-boundary-summary.json) · [Same-stream performance](BZIP2-CURRENT.md) · [Pinned source recipes](bzip2-source-receipts.json).

The audit remains active through 25 December 2026, 16:36:17 UTC.
