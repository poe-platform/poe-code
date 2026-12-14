# Portable byte utilities

Write byte-processing commands that can also run in browsers and Workers. This library works with standard byte arrays instead of requiring Node.js `Buffer`, so basic text encoding, binary comparison, and chunk assembly do not tie a command to Node.

Use its UTF-8 measurements when a limit is expressed in bytes: a string's character count is not a reliable measure of its encoded size.

```mermaid
flowchart LR
    A["Text or byte arrays"]
    B["Encode, compare, concatenate"]
    C["Uint8Array or byte count"]
    A --> B --> C
```

| Operation              | API                          |
| ---------------------- | ---------------------------- |
| Encode or copy a value | `bytesFrom`                  |
| Join chunks            | `concatBytes`                |
| Compare bytes          | `compareBytes`, `equalBytes` |
| Count UTF-8 bytes      | `utf8ByteLength`             |
| Encode Base64          | `base64Text`                 |

## Use it

Within a workspace that provides `safe-bash-byte-engine`:

```ts
import { bytesFrom, concatBytes, utf8ByteLength } from "safe-bash-byte-engine";

const message = concatBytes([bytesFrom("Hello, "), bytesFrom("world!")]);
console.log(new TextDecoder().decode(message));
console.log(utf8ByteLength("hello")); // 5
```

## Behavior and limits

`bytesFrom` copies a `Uint8Array`, but an `ArrayBuffer` input produces a view. String encodings include UTF-8, Latin-1, and UTF-16LE. These convenience functions materialize their results; callers own allocation limits.

See [Safe Bash contracts](../safe-bash-contracts/README.md) for streaming byte interfaces.
