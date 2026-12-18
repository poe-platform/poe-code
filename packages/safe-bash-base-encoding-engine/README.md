# Streaming base encodings

Carry binary content through text-only fields, then recover the original bytes for the next step of a workflow. This engine powers Safe Bash’s `base64`, `base32`, and `basenc` commands with streaming codecs, so command authors do not need to buffer a complete file or implement padding and chunk boundaries themselves.

Native and WebAssembly consumers use the same Rust codec. An application that accepts encoded attachments can share its encoding rules across those environments.

```mermaid
flowchart LR
    A["Bytes or encoded text"]
    B["Base64, Base58, Base32, hex, binary, or Z85"]
    C["Encoded text or decoded bytes"]
    A --> B --> C
```

| Need                              | Command  |
| --------------------------------- | -------- |
| Transfer binary data as text      | `base64` |
| Encode with a Base32 alphabet     | `base32` |
| Choose another supported alphabet | `basenc` |

## Use it

Enable the corresponding [Safe Bash command](../safe-bash/README.md), then run:

```sh
printf hello | base64
printf aGVsbG8= | base64 -d
printf hello | basenc --base16
```

This internal engine is consumed by the command packages; applications register commands through Safe Bash.

## Behavior and limits

Commands preserve wrapping, ignored-character options, cancellation, and input-byte budgets. The codec and its transfer, row, and output buffers share the caller’s live working-memory budget, releasing reservations on completion, failure, and cancellation. Configure command limits when total input must be capped. Base58 uses the GNU 9.11 Bitcoin alphabet, retaining leading zeros and publishing only at EOF. Its whole-number conversion uses O(n²) work and O(n) storage, with cancellation and budget checkpoints during conversion and final output. Z85 requires complete input groups.

See [base64](../safe-bash-command-base64/README.md), [base32](../safe-bash-command-base32/README.md), and [basenc](../safe-bash-command-basenc/README.md).
