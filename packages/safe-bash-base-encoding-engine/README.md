# Streaming base encodings

Convert binary data to text and back through Safe Bash’s `base64`, `base32`, and `basenc` commands. The shared Rust codec keeps encoding, padding, and decoding behavior consistent across the native shell and WebAssembly consumers.

```mermaid
flowchart LR
    A["Bytes or encoded text"]
    B["Base64, Base32, hex, binary, or Z85"]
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

Commands preserve wrapping, ignored-character options, cancellation, and input-byte budgets. The codec uses bounded transfer buffers; configure command limits when total input must be capped. Z85 requires complete input groups.

See [base64](../safe-bash-command-base64/README.md), [base32](../safe-bash-command-base32/README.md), and [basenc](../safe-bash-command-basenc/README.md).
