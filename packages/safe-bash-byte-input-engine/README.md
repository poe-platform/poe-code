# Input budgets for byte commands

Apply one cumulative input limit across encoding and checksum streams. This shared engine lets commands stop oversized input while preserving cancellation and the host’s own input accounting.

```mermaid
flowchart LR
    A["Byte chunks"]
    B["Cumulative input budget"]
    C["Admitted chunks"]
    A --> B --> C
```

- `resolveInputLimit` validates the configured maximum.
- `ByteInputBudget` counts bytes across reads.
- A failed budget stays failed even when a caller catches the original error.

## Use it

Internal command implementations can wrap a byte source:

```ts
import { ByteInputBudget } from "safe-bash-byte-input-engine";

const budget = new ByteInputBudget(1024);
const signal = new AbortController().signal;
const source = (async function* () {
  yield new TextEncoder().encode("hello");
})();
for await (const chunk of budget.read(source, signal)) {
  console.log(chunk.byteLength); // 5
}
```

## Behavior and limits

Omitted limits are unlimited. Zero allows empty input; finite values must be nonnegative safe integers. Exceeding the limit raises `EFBIG`. This budget covers encoding/checksum admission, not compression output or every shell resource.

See [base encodings](../safe-bash-base-encoding-engine/README.md) and [checksums](../safe-bash-checksum-engine/README.md).
