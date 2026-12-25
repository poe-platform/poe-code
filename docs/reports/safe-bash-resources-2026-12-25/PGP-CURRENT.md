# Real OpenPGP decryption costs — interim

Each cell decrypts the same RSA-2048/AES-256/MDC ASCII-armored message into the same UTF-8 plaintext. The three plaintext sizes are 64 KiB, 1 MiB and 16 MiB, including accented, Greek and Japanese text. The key is synthetic and unprotected. Native GnuPG independently decrypted every original byte before measurements. Key generation, encryption and native validation are excluded; candidate import, initialization, parsing, decryption and output writing are included.

Cells show **kernel whole-process peak RSS range in MiB / median user + system CPU seconds (successful cold processes / attempts)**. Cold means a new process, not a cleared OS page cache. Ten successful trials qualify a complete cell; fewer are provisional. Diagnostic costs are excluded.

| Implementation / host | 64 KiB plaintext | 1 MiB plaintext | 16 MiB plaintext |
|---|---:|---:|---:|
| OpenPGP.js · JS/platform crypto · node | 70.7–72.2 / 0.0705 (10/10) | 85.8–87.2 / 0.0801 (10/10) | 239.2–240.2 / 0.2288 (10/10) |
| Bouncy Castle · Java compiled to JS · node | 114.4–117.4 / 1.1256 (10/10) | 118.2–119.6 / 1.1974 (10/10) | 317.9–320.1 / 1.8998 (10/10) |
| Bouncy Castle · Java/TeaVM WASM-GC · node | 104.4–106.6 / 0.1796 (10/10) | 123.4–125.6 / 0.2427 (10/10) | 366.1–368.4 / 0.8633 (10/10) |
| Bouncy Castle · .NET WASM · node | 123.5–127.4 / 0.5441 (10/10) | 141.4–150.8 / 0.9303 (10/10) | 343.9–350.5 / 4.0354 (10/10) |
| OpenPGP.js · JS/platform crypto · bun | 67.7–71.3 / 0.0775 (10/10) | 84.2–86.1 / 0.0943 (10/10) | 246.3–264.4 / 0.2487 (10/10) |
| Bouncy Castle · Java compiled to JS · bun | 84.3–92.4 / 11.4505 (10/10) | 113.3–126.0 / 11.3365 (10/10) | 629.5–649.3 / 11.2274 (10/10) |
| Bouncy Castle · Java/TeaVM WASM-GC · bun | 89.5–94.2 / 0.2187 (10/10) | 103.7–109.1 / 0.2776 (10/10) | 414.3–418.2 / 0.8645 (10/10) |
| Bouncy Castle · .NET WASM · bun | 159.9–180.8 / 0.9260 (10/10) | 174.3–191.2 / 1.1926 (10/10) | 336.6–384.1 / 3.6617 (10/10) |

These are direct public APIs, without a bounded SafeFS command wrapper. The existing `gpg` compatibility command uses PGPSYM1 rather than OpenPGP and is not a same-work column. Native GnuPG serves as an interoperability oracle; its external agent lifetime is outside the measured candidate processes, so no misleading sole-process native cost is assigned. Java compiled to JS, Java/TeaVM WASM and .NET WASM are not Rust implementations.

Each call reparses both the private key and message in every implementation. Bouncy Castle initializes lazily inside the first decrypt call; OpenPGP.js imports before that marker. Whole-process CPU/RSS includes both boundaries, but first-call CPU alone does not isolate equal setup work. The same key and ciphertext strings stay referenced throughout each process. The published APIs receive ASCII-armored messages, despite the Bouncy wrapper type documentation describing base64.

An external watchdog provides a 180-second cold / 600-second repeated timeout and sampled 4 GiB stop. This does not establish engine memory limits or active cancellation. TeaVM WASM-GC and .NET have managed runtime memory; observed linear WASM capacity is not total managed memory. Use kernel peak RSS for the deployment comparison.

## Repeated use

Three independent processes per route each decrypt the medium message twenty times. Every output is byte-checked after exit. Whole-process peaks are three samples, not sixty. Later-call CPU excludes output-file writing. Final RSS is sampled after about 250 ms idle with key, input and module references still retained, without forced GC. No leak conclusion follows from retained RSS.

| Implementation / host | Processes | Process peak MiB | Total CPU s | First call CPU s | Later call median CPU s | Final RSS MiB | Observed linear WASM MiB |
|---|---:|---:|---:|---:|---:|---:|---:|
| OpenPGP.js · JS/platform crypto · node | 3/3 | 148.7188–160.1875 | 0.2619–0.3051 | 0.0204–0.0240 | 0.0069–0.0085 | 141.5859–151.8789 | 0.0000–0.0000 |
| Bouncy Castle · Java compiled to JS · node | 3/3 | 199.9062–212.9961 | 5.7890–6.2922 | 1.1596–1.2833 | 0.2329–0.2533 | 197.4180–203.8438 | 0.0000–0.0000 |
| Bouncy Castle · Java/TeaVM WASM-GC · node | 3/3 | 156.6133–205.2930 | 1.0386–1.0623 | 0.1915–0.1973 | 0.0380–0.0391 | 153.2188–172.7773 | 2.2500–2.2500 |
| Bouncy Castle · .NET WASM · node | 3/3 | 167.6953–180.0625 | 6.1848–6.2718 | 0.8826–0.9156 | 0.2738–0.2762 | 167.6953–175.6250 | 55.3750–55.3750 |
| OpenPGP.js · JS/platform crypto · bun | 3/3 | 112.8203–119.5234 | 0.3727–0.3915 | 0.0499–0.0542 | 0.0130–0.0134 | 73.4805–95.6641 | 0.0000–0.0000 |
| Bouncy Castle · Java compiled to JS · bun | 3/3 | 131.3203–140.7188 | 56.4637–57.7199 | 11.0695–11.2299 | 2.3837–2.4384 | 73.3672–73.9414 | 0.0000–0.0000 |
| Bouncy Castle · Java/TeaVM WASM-GC · bun | 3/3 | 134.2812–144.4180 | 1.0335–1.1176 | 0.2110–0.2787 | 0.0378–0.0406 | 97.1016–112.8359 | 2.2500–2.2500 |
| Bouncy Castle · .NET WASM · bun | 3/3 | 183.7383–190.7109 | 5.3250–5.3651 | 1.1907–1.2178 | 0.2108–0.2131 | 177.6836–181.8320 | 55.3750–55.3750 |

For repeated OpenPGP.js work, the runtime choice is a tradeoff: all three Bun processes have lower peak RSS than all three Node processes, while all three Node processes use less total CPU than all three Bun processes. This conclusion applies to twenty decryptions of the 1 MiB message per process. It does not turn idle RSS into a memory ceiling or establish a universal runtime winner.

## Qualification and exact artifacts

The measured subset is unprotected RSA private-key decryption of uncompressed AES-256/MDC UTF-8 messages. It does not establish signing, arbitrary binary output, passphrase-protected keys, elliptic curves, encryption, full GnuPG CLI parity or all OpenPGP formats. Armor CRC24 is a transport checksum, distinct from cryptographic MDC authentication. Wrong-key, ciphertext-corruption, truncation, recovery and separately generated AEAD observations belong to the [boundary diagnostics](PGP-QUALIFICATION-CURRENT.md), not these successful costs.

Artifacts: `openpgp@6.3.3` and `@renovatebot/pgp@2.0.7`. The latter pins Bouncy Castle Java 1.87 and C# 2.7.0, TeaVM 0.14.1 and .NET SDK 10.0.405 in its inspected source recipe. Published binaries are hash-pinned; this audit did not rebuild them. The wrapper Apache-2.0 declaration does not replace notices for its runtime components; OpenPGP.js declares LGPL-3.0+. The wrapper manifest requires Node >=24.10.0, while OpenPGP.js requires Node >=18.0.0. This cohort tests Node 26.15.0 and Bun 1.4.2 only; browser compatibility and browser resource costs remain unqualified.

[Original plaintext/ciphertext hashes and native receipts](pgp-fixtures.json) · [Exact installed artifacts](pgp-install-receipt.json) · [Pinned source recipe](pgp-source-receipt.json) · [Frozen drivers/runtime hashes](pgp-run-receipt.json) · [Every trial key and failure status](pgp-summary.json) · [Independent numeric verification](pgp-integrity.json) · [Paired telemetry on/off controls](PGP-OBSERVER-CURRENT.md).

The initial report is preserved. This audit remains active through 25 December 2026, 16:36:17 UTC.
