# Authorized HTTP transfers

Let a shell workflow fetch remote inputs and save results into its virtual workspace while your application decides which requests are allowed. This engine supplies the HTTP transfer machinery shared by Safe Bash's curl and wget.

Redirects, retries, body replay, and response streaming are handled in one place. Command authors can reuse those rules instead of writing separate transfer implementations that drift apart as network cases accumulate.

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

Only HTTP and HTTPS transfers are supported. Scheme-less URLs use HTTP unless curl infers an unsupported protocol from a `dict.`, `ftp.`, `imap.`, `ldap.`, `pop3.`, or `smtp.` hostname prefix. Unsupported protocols fail before authorization or transport; the engine does not access host files or open non-HTTP connections.

Fetch transport supports a response-header timeout, including connection setup, upload, and server delay; it does not promise an exact connection timeout. The timer ends when headers arrive. Stdin replay uses retained storage in the supplied filesystem; missing replay support fails rather than falling back to host storage. `maxUploadBytes` limits payloads, while `maxBufferBytes` limits materialized control values. Use external storage for large uploads when running in a memory-constrained host.

See [Safe Bash](../safe-bash/README.md) for plugin setup and [the network types](src/types.ts) for transport contracts.
