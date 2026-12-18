# Input budgets for byte commands

Keep a multi-file encoding or checksum operation within one input allowance. Reuse a `ByteInputBudget` across reads so opening the next stream does not reset the number of bytes already consumed.

Command authors get cumulative accounting and cancellation checks in one place. Reads yield to the host every 64 chunks, including empty chunks, so scheduled cancellation can run. Once the allowance is exceeded, later reads fail too—even if surrounding code caught the first error—so the same budget cannot accidentally admit more input.

```mermaid
flowchart LR
    A["Chunks from one or more inputs"]
    B["Count against one shared allowance"]
    C["Process admitted bytes; stop at the limit"]
    A --> B --> C
```

- `resolveInputLimit` validates the configured maximum.
- `ByteInputBudget` validates its maximum at construction and counts bytes across reads.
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

Omitted limits are unlimited. Zero allows empty input; finite values must be nonnegative safe integers. Invalid limits raise `RangeError` before input is read. Exceeding the limit raises `EFBIG`. This budget covers encoding/checksum admission, not compression output or every shell resource.

See [base encodings](../safe-bash-base-encoding-engine/README.md) and [checksums](../safe-bash-checksum-engine/README.md).
