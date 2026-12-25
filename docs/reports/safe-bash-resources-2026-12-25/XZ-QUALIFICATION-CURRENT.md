# XZ decoder alternatives — qualification before cost selection

The new cost cohort is running: identical preset-6, CRC64 XZ streams containing repetitive or pseudorandom bytes at 64 KiB, 1 MiB and 16 MiB. Nine routes compare native liblzma through CPython, the published command on Node/Bun, C/WASM on Node/Bun, and default versus known-size Rust/WASM on Node/Bun. Ten cold trials per passing cell and three independent twenty-call processes per medium cell are planned. Every decoded output is compared byte-for-byte with the original after the measured process exits. No import/help screening or malformed-input diagnostic contributes a successful cost.

Two exact candidates are installed: `xz-decompress` 0.2.3, declaring MIT, and `lzma-wasm` 1.0.7, declaring MIT OR Apache-2.0. Their downloaded tarballs are 14,444 and 331,098 bytes; installed payloads are 52,327 and 832,394 bytes. These payload sizes are not process memory measurements. Source at each npm `gitHead` identifies XZ Embedded commit `6f0e0c41e3682254c2e0be245f275f77df821ffe` for the C decoder and lzma-rust2 0.16.2 for the Rust codec. The audit has not rebuilt the published WASM artifacts.

The existing `xz` command already loads bundled liblzma WASM. These are alternate APIs and implementations, not an absent XZ capability. The existing command additionally supplies SafeFS and resource accounting; direct candidates omit that integration. Native liblzma includes its CPython host. The C candidate initializes WASM lazily during its first stream; Rust setup explicitly awaits `initWasm()`. Compare whole-process cold costs and later-call CPU, not first-call decoder timings stripped of different setup boundaries.

The following results match on Node and Bun. Each stream attempt is followed by a byte-exact valid-frame recovery check. Native XZ Utils 5.4.5 independently validates the corpus. The table concerns behavior, not resource rankings.

| Input or option | Native `xz -dc` | C/WASM streaming | Rust/WASM default | Rust/WASM known size |
|---|---|---|---|---|
| CRC32 or CRC64 stream | Exact output | Exact output | Exact output | Exact output |
| SHA-256-checksummed stream | Exact output | Rejected, code 6 | Exact output | Exact output |
| Two concatenated streams | Complete output | Complete output | Complete output | Complete output |
| Two streams separated by valid four-byte XZ padding | Complete output | Complete output | Complete output | Complete output |
| Missing stream footer | Rejected | Rejected | Rejected | Returns all source bytes without rejecting incomplete stream |
| Corrupt footer | Rejected | Rejected | Rejected | Returns all source bytes without rejecting corrupt stream |
| Corrupt block data checksum | Rejected | Rejected | Rejected | Returns all source bytes without rejecting corrupt checksum |
| Truncated compressed payload | Rejected | Rejected | Rejected | Rejected |
| `memLimit: 1` on the valid 64 KiB XZ stream | Different API | Different API | Returns full output despite the one-byte setting | Not separately tested with this option |
| Destination or expected size one byte too short | Different API | Different API | Not applicable | Returns the 65,535-byte prefix without throwing |

Known-size mode therefore performs different integrity work. Its valid-frame cost may still describe an application that already authenticates and validates data elsewhere, but it is not equivalent to a full checked XZ decode. The source ends the output loop when the destination fills and does not force another read to validate end-of-stream metadata. The same source passes `mem_limit` only to its legacy LZMA reader; the XZ and LZIP constructors do not receive it. The one-byte XZ test confirms that the option is not an enforced XZ memory ceiling. No large-allocation or memory-exhaustion test is needed to establish that narrow result.

The C decoder's rejection of the valid SHA-256 case is a compatibility limit. Its source recipe enables CRC32/CRC64, and its tested CRC64 cost must not be presented as support for every XZ checksum type. This does not establish its behavior for every XZ filter or archive combination.

The first fixture preparation used Python's high-level `lzma.decompress()` as the native oracle. That API silently returned only the first stream when valid padding preceded the second, although `xz -dc` returned both. The assumption failed, was reproduced independently, and was corrected by using the native CLI for these boundary fixtures. Both observations remain recorded. The measured native cost route still uses CPython on the unpadded, single-stream performance fixtures, where full output is validated.

[Exact artifacts and installed hashes](xz-install-receipt.json) · [Package payload sizes](xz-artifact-sizes.json) · [Source recipes](xz-source-receipts.json) · [Existing engine overlap](xz-baseline-overlap.json) · [Cost fixtures](xz-fixtures.json) · [Frozen cost driver receipt](xz-run-receipt.json) · [Boundary fixtures and native control](xz-boundary-fixtures.json) · [All 62 boundary observations](xz-boundary-qualification.json) · [Independent verification](xz-boundary-integrity.json).

The audit remains active through 25 December 2026, 16:36:17 UTC. Initial reports remain preserved. These findings do not integrate or change any production package.
