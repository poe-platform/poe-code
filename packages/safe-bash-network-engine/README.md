# Authorized HTTP transfers

Give virtual shell commands HTTP access through an explicit transport and authorization policy. Safe Bash’s curl and wget share redirect handling, retries, request-body replay, response streaming, and virtual-file publication.

```mermaid
flowchart LR
    A["Request and host policy"]
    B["Authorize each redirect hop"]
    C["Stream response to virtual output"]
    A --> B --> C
```

- Per-hop authorization and credential handling.
- Upload and download streams with backpressure.
- Staged stdin replay for retries and redirects.
- Cancellation, response disposal, and deadlines.

## Use it

Applications enable [curl](../safe-bash-command-curl/README.md) or [wget](../safe-bash-command-wget/README.md) with an explicit authorizer and transport. The engine exposes `createFetchTransport` and authorization types for hosts that compose transfers directly. Network capabilities are opt-in; importing the engine does not authorize a destination.

## Behavior and limits

Fetch transport supports a response-header timeout, including connection setup, upload, and server delay; it does not promise an exact connection timeout. The timer ends when headers arrive. Stdin replay uses retained storage in the supplied filesystem; missing replay support fails rather than falling back to host storage. `maxUploadBytes` limits payloads, while `maxBufferBytes` limits materialized control values. Use external storage for large uploads when running in a memory-constrained host.

See [Safe Bash](../safe-bash/README.md) for plugin setup and [the network types](src/types.ts) for transport contracts.
