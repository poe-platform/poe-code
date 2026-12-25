# OpenPGP streaming and native output qualification

These observations are separate from performance costs. The two OpenPGP.js streaming processes use default authentication settings and recover after every case. Native `sq` cases and their valid follow-up checks use separate CLI processes. All plaintext and keys are synthetic audit fixtures.

| Input | OpenPGP.js stream · Node/Bun | Native sq · output file |
|---|---|---|
| original | Exact original bytes | Exact original bytes |
| wrong-key | Rejected; 0 output bytes | Rejected; 0 output bytes |
| corrupted-mdc-tail | Rejected; 0 output bytes | Rejected; 0 output bytes |
| corrupted-ciphertext | Rejected; 0 output bytes | Rejected; 0 output bytes |
| truncated-packet | Rejected; 0 output bytes | Rejected; 0 output bytes |
| invalid-armor-crc | Exact original bytes | Exact original bytes |
| without-armor-crc | Exact original bytes | Exact original bytes |
| native-aead-1 | Exact original bytes | Rejected; 0 output bytes |
| native-aead-2 | Exact original bytes | Rejected; 0 output bytes |
| larger-valid-32m | Exact original bytes | Exact original bytes |
| larger-corrupt-tail-32m | Rejected; 0 output bytes | Rejected; 7340032 output bytes |

The 32 MiB controls deliberately exceed the native CLI’s documented 25 MiB withholding threshold. On the message with only its final encrypted byte changed, `sq` exits with an integrity error but leaves **7 MiB of plaintext** in both the output-file and stdout cases. Those bytes exactly match the original prefix. The OpenPGP.js default streaming API rejects the same damaged message with **zero output bytes** on both hosts. Both correctly produce all 32 MiB for the unchanged message. The native behavior matches this exact CLI’s documentation; it is not presented as an undisclosed implementation defect.

This difference matters when interpreting memory costs: a stream interface does not promise withholding all plaintext until final authentication. A consumer of this native CLI must treat the failed command’s output as failed output. The measured cost corpus is at most 16 MiB and is kept separate from this 32 MiB diagnostic. No failed message contributes a successful memory or CPU figure.

Sequoia’s default policy rejects both legacy GnuPG tag20 AEAD-v1 fixtures, explicitly reporting that this packet version is not considered secure. OpenPGP.js accepts and exactly decrypts them. This is a default-policy difference, not evidence that native Nettle lacks OCB or that all AEAD messages are unsupported. No policy was weakened for the comparison. The original .NET route’s parser rejection remains a different observation in the [earlier boundary report](PGP-QUALIFICATION-CURRENT.md).

All routes reject the tested wrong key, modified MDC/ciphertext and truncation. Invalid or missing armor CRC24 leaves the original cryptographically authenticated plaintext unchanged. The corpus is not a cryptographic security review, full OpenPGP feature test or arbitrary-binary qualification.

Totals: **22 streaming observations with 22 same-process recovery checks**, plus **13 native CLI observations with 13 fresh-process recovery checks**. These are not performance samples.

[Exact native observations](pgp-stream-boundary-native.json) · [Node stream observations](pgp-stream-boundary-node.json) · [Bun stream observations](pgp-stream-boundary-bun.json) · [Frozen diagnostic sources](pgp-stream-boundary-receipt.json) · [32 MiB input and mutation hashes](pgp-release-fixtures.json) · [Independent verification](pgp-stream-boundary-integrity.json) · [Actual useful-work costs](PGP-STREAM-CURRENT.md).
