# Bounded pattern matching

Share controlled pattern execution across grep, rg, and filename matching. Configure work, storage, request, and queue limits separately from file traversal and shell execution.

```mermaid
flowchart LR
    Input["Pattern and input records"] --> Work["Regex provider and execution policy"]
    Work --> Output["Validated match ranges"]
```

## Configure search limits

With an existing `Shell` instance:

```ts
import { standardCommands, searchCommands } from "@poe-platform/safe-bash";

const regex = { requestTimeoutMs: 1_000, maxQueuedRequests: 16 };
shell.use(standardCommands({ regex }));
shell.use(searchCommands({ regex }));
```

The source adapters delegate to the [regex engine](../../../../safe-bash-regex-engine/README.md).
The public API includes `RegexExecutor`, `RegexSession`,
`createBoundedRegexProvider`, and structured regex errors. The portable provider
executes supported matching with explicit work and allocation accounting; do not
assume every match runs in a separate operating-system worker.

| Control                                     | Purpose                                         |
| ------------------------------------------- | ----------------------------------------------- |
| Execution request and startup timeouts      | Limit the selected executor's request lifecycle |
| Queue request and byte caps                 | Bound waiting work                              |
| Provider work, state, and allocation limits | Bound matching resources                        |
| Command input and output limits             | Bound the surrounding grep or rg operation      |

Omitted quotas remain unlimited. Timeouts are not hard real-time guarantees or
whole-process memory limits. Unsupported patterns and resource exhaustion return
diagnostics rather than successful empty matches. Host JavaScript is trusted;
this interface is not a sandbox for arbitrary provider code.
