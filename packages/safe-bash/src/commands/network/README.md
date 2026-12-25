# Network commands

Bring remote data into a shell pipeline without writing a custom download tool for each workflow. curl and wget use the transport and authorization policy supplied by your application, then make responses available to the script and its virtual files.

```mermaid
flowchart LR
    Input["Shell HTTP request"] --> Work["Authorization and transport"]
    Work --> Output["Response stream or virtual file"]
```

## Grant a network capability

With an existing `Shell` instance and the application's transport policy:

```ts
import { createOriginAuthorizer, networkCommands } from "@poe-platform/safe-bash/commands/network";

shell.use(
  networkCommands({
    authorize: createOriginAuthorizer(["https://example.com"]),
    limits: { maxDownloadBytes: 1_000_000, maxRedirects: 2 }
  })
);
const result = await shell.exec("curl https://example.com/");
```

The family registers `curl` and `wget`. Authorization is explicit and applies to
redirects as well as initial requests. The transport controls network access;
an origin allowlist alone is not a complete private-network or DNS policy.
Quotas are unlimited when omitted, so select upload, download, redirect, retry,
and time limits appropriate to your application.

On Node and Bun, select the socket transport to send actual HTTP/1.0 requests:

```ts
import { createNodeHttpTransport } from "@poe-platform/safe-bash/commands/network/node";

shell.use(networkCommands({
  transport: createNodeHttpTransport(),
  authorize: createOriginAuthorizer(["https://example.com"])
}));
const response = await shell.exec("curl -sS --http1.0 https://example.com/data");
```

This transport supports HTTP/1.0 and HTTP/1.1, including TLS verification and
explicit CA trust. Fetch cannot enforce either version. HTTP/1.0 downloads are
streamed; direct transport uploads require a known `Content-Length`. Curl's
unframed upload streams are rejected for HTTP/1.0 because it has no chunked
request encoding. Use HTTP/1.1 for those uploads.

Bun uses the Node HTTP transport by default, including support for GET request
bodies. Other runtimes default to Fetch. Pass `transport: createFetchTransport()`
to select Fetch explicitly; it rejects GET/HEAD bodies before reading the upload.

File inputs and downloads use the virtual filesystem. These commands do not
launch host curl or wget processes.

See the owning [curl](../../../../safe-bash-command-curl/README.md) and
[wget](../../../../safe-bash-command-wget/README.md) guides for supported options,
transport setup, credentials, and cancellation behavior.
