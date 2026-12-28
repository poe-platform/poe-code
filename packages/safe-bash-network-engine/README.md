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

- Per-hop authorization and credential handling, including bounded HTTP Basic challenges.
- Domain-scoped cookie sessions and Netscape cookie files in the virtual filesystem.
- Upload and download streams with backpressure.
- Staged stdin replay for retries and redirects.
- Cancellation, response disposal, and deadlines.

## Use it

Applications enable [curl](../safe-bash-command-curl/README.md) or [wget](../safe-bash-command-wget/README.md) with an explicit authorizer and transport. The engine exposes `createFetchTransport` and authorization types for hosts that compose transfers directly. Network capabilities are opt-in; importing the engine does not authorize a destination.

## Behavior and limits

Only HTTP and HTTPS transfers are supported. Scheme-less URLs use HTTP unless curl infers an unsupported protocol from a `dict.`, `ftp.`, `imap.`, `ldap.`, `pop3.`, or `smtp.` hostname prefix. Unsupported protocols fail before authorization or transport; the engine does not access host files or open non-HTTP connections.

Bun defaults to the Node HTTP transport, which supports GET request bodies and reports prematurely closed chunked responses as curl status 18 without buffering the response. Invalid framing remains a protocol error; cancellation keeps the caller’s reason. Fetch hosts that do not expose incomplete framing retain their own body-read behavior and generic receive errors. Other runtimes default to Fetch; callers can also explicitly select `createFetchTransport`. Fetch rejects GET/HEAD request bodies with status 2 before opening the upload source; use a capable host transport for those requests. Failed request construction retires any acquired upload iterator without reading its bytes. Injected Fetch adapters must honor the second `RequestInit` argument: the transport passes `credentials: "omit"` explicitly because Bun 1.4.2 reports `Request.credentials` as `"include"` even when constructed with omission. Read credential policy from `init.credentials` before falling back to the request property.

Curl's `--path-as-is` preserves literal dot segments in the URL passed to authorization and transport, including redirect hops. Fetch rejects targets it would normalize with status 2 before sending a request. Use Safe Bash's Node HTTP transport to send those paths literally.

Fetch transport supports a response-header timeout, including connection setup, upload, and server delay; it does not promise an exact connection timeout. The timer ends when headers arrive. Stdin replay uses retained storage in the supplied filesystem; missing replay support fails rather than falling back to host storage. `maxUploadBytes` limits payloads, while `maxBufferBytes` limits materialized control values, including output filenames after URL capture substitution. Oversized filenames fail before transfer or output opening; filename expansion honors caller cancellation. Use external storage for large uploads when running in a memory-constrained host.

Fetch requests `Accept-Encoding: identity` unless compression or a custom header is requested. On Bun, `createFetchTransport()` disables automatic decompression so the engine can decode both single and stacked encodings reliably. Other hosts retain automatic decoding. If the host has already decoded a response, reading it requires `--compressed` without `--raw`; otherwise the transfer fails with status 61 before opening the output file. For encoded bytes, supply a transport that preserves them (or `createFetchTransport({ contentDecoded: false })` only when the supplied Fetch implementation does so). Explicit decoding settings and injected Fetch implementations retain their declared behavior. The explicit decoder supports gzip and both zlib-wrapped and raw DEFLATE, advertises only those encodings, and rejects Brotli/zstd with status 61. Encoding-layer and decoded-byte limits still apply.

Fetch does not expose the negotiated HTTP version. Its rendered status line is `HTTP 200 OK` (with the actual status and reason), and `%{http_version}` is empty. A transport-provided version is preserved. `%{size_download}` counts encoded body bytes; for a decoded Fetch response it uses Content-Length only after the body completes, and is empty when the encoded size is unavailable. Decoded body bytes remain subject to the download quota.

Write-out supports response status, headers (`%header{name}` and `%{header_json}`), transfer counts, elapsed time, speeds, filenames, `%{json}`, `%{onerror}`, and switching between `%{stderr}` and `%{stdout}`. Unknown variables warn after the transfer without changing its status. All expanded write-out output shares the host buffer limit. Socket addresses, ports, connection/DNS/TLS timings, connection counts, wire request size, and TLS verification results are unavailable in this transport contract: their text values are empty and their JSON values are `null`. Header size counts the rendered header blocks, and start-transfer time measures arrival of response headers.

Trace output streams through virtual files or the supplied output sinks, with bounded hex or text rows. Request header values and request paths remain redacted; response headers and body bytes are included. Progress is opt-in, throttled to ten updates per second, and suppressed by silent mode. Response-selected filenames stay in the chosen virtual directory and cannot overwrite an existing file.

See [Safe Bash](../safe-bash/README.md) for plugin setup and [the network types](src/types.ts) for transport contracts.
