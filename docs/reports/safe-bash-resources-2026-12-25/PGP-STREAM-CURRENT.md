# OpenPGP file handling: whole-message, streaming and native Rust

This separate cohort reads identical ASCII-armored RSA-2048/AES-256/MDC files and writes the exact original UTF-8 bytes. Input is read anew on every call. Both JavaScript routes parse the key and message on every call; their operation markers include input-file reading and output-file writing. The original whole-message/Bouncy Castle cohort retained input strings across calls and uses different operation boundaries. Its figures are not pooled here.

Each cell shows **whole-process peak RSS min–max in MiB / median user + system CPU seconds (successful cold processes / attempts)**. Cold means a fresh process, not an empty OS cache. Fewer than ten successful samples would be provisional.

| Implementation / host | 64 KiB plaintext | 1 MiB plaintext | 16 MiB plaintext |
|---|---:|---:|---:|
| Native Rust sq · Nettle CLI | 13.8–14.1 / 0.0058 (10/10) | 19.3–19.6 / 0.0135 (10/10) | 105.1–105.4 / 0.1363 (10/10) |
| OpenPGP.js · whole-message text · node | 71.1–72.0 / 0.0673 (10/10) | 85.1–86.3 / 0.0793 (10/10) | 294.3–300.5 / 0.2270 (10/10) |
| OpenPGP.js · binary stream · node | 72.2–73.2 / 0.0783 (10/10) | 79.1–80.1 / 0.1015 (10/10) | 124.2–201.6 / 0.2178 (10/10) |
| OpenPGP.js · whole-message text · bun | 68.4–70.5 / 0.0793 (10/10) | 84.9–87.0 / 0.0962 (10/10) | 248.2–281.7 / 0.2592 (10/10) |
| OpenPGP.js · binary stream · bun | 68.7–71.4 / 0.0858 (10/10) | 73.4–78.2 / 0.1008 (10/10) | 126.7–131.6 / 0.2123 (10/10) |

The whole-message JavaScript API reads an armored string and returns UTF-8 text. The streaming API reads 64 KiB chunks through Web Streams and writes binary chunks through a file pipeline. Both use the same pinned OpenPGP.js 6.3.3 artifact and default authentication settings: `allowUnauthenticatedStream=false` and `allowUnauthenticatedMessages=false`. No integrity check is disabled to reduce memory. A streaming API alone does not guarantee bounded memory.

Sequoia `sq` is a **standalone native Rust CLI**, using Nettle, without a Node host or integration bridge. It is the unchanged Ubuntu Noble `0.33.0-3` binary with Sequoia OpenPGP 1.19.0 and Nettle 3.9. This is an explicitly older distribution reference, not a claim about current upstream performance. The package, compiled-source list, compiler version and dynamic libraries are hash-pinned. No host installation was changed.

The native command reads the same file/key and writes an explicit output file with `--no-cert-store`. A real-decrypt process trace proves no child agent or non-thread fork for this invocation; no default certificate store is opened. Native GnuPG remains an external oracle, not a cost column. These native CLI costs do not predict a future native Node addon, SafeFS integration or Rust/WASM deployment.

## Repeated file operations

Each JavaScript row represents three independent processes with twenty medium-message decryptions. Every output byte is checked after exit. The native CLI has no measured same-process repeated-call API, so it receives no fabricated warm value. Later-call CPU here includes output writing; do not compare it directly with the earlier PGP phase markers that exclude writing. Final RSS is sampled after about 250 ms idle, without forced GC.

| Route | Processes | Whole-process peak MiB | Total CPU s | First operation CPU s | Later operation median CPU s | Final RSS MiB |
|---|---:|---:|---:|---:|---:|---:|
| OpenPGP.js · whole-message text · node | 3/3 | 170.9258–182.9531 | 0.3000–0.3131 | 0.0218–0.0240 | 0.0090–0.0094 | 154.3125–161.2500 |
| OpenPGP.js · binary stream · node | 3/3 | 116.7617–118.7812 | 0.2733–0.2819 | 0.0410–0.0435 | 0.0073–0.0082 | 116.6367–118.7812 |
| OpenPGP.js · whole-message text · bun | 3/3 | 120.6836–134.6250 | 0.3665–0.3990 | 0.0484–0.0511 | 0.0134–0.0138 | 72.6641–88.6484 |
| OpenPGP.js · binary stream · bun | 3/3 | 101.2852–102.2500 | 0.3602–0.3808 | 0.0515–0.0537 | 0.0137–0.0143 | 78.6914–86.5664 |

## Meaning and limitations

The 16 MiB task shows lower observed streaming peak RSS than the whole-message route on both JavaScript hosts. At smaller sizes, stream setup can cost more CPU and sometimes more memory. The Node streaming large-message range is wide; report its full observed range rather than treating its smallest run as a deployment budget. Native Rust also uses progressively more memory with larger messages; this is not a constant-memory claim.

The documented native CLI withholds the last 25 MiB on message-integrity failure. A separate 32 MiB corruption control checks output behavior beyond that threshold; it receives no successful cost and is not silently merged into the three measured sizes. [Output-release and corruption qualification](PGP-STREAM-QUALIFICATION-CURRENT.md) must accompany these performance values. This is not a cryptographic security review or full OpenPGP feature qualification.

All timings include the actual public APIs/CLI and process startup. An external watchdog provides a sampled 4 GiB stop and 180/600-second cold/repeated timeout, not an engine memory or cancellation contract. The original report is preserved and the audit remains active through 25 December 2026, 16:36:17 UTC.

[Every trial and status](pgp-stream-summary.json) · [Frozen drivers and runtime hashes](pgp-stream-run-receipt.json) · [Exact native Rust binary and dependencies](sq-reference-install-receipt.json) · [Native process trace qualification](sq-process-qualification.json) · [Independent numeric verification](pgp-stream-integrity.json) · [Original OpenPGP/WASM cohort](PGP-CURRENT.md).
