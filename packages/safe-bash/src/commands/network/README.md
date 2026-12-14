# Network commands

Fetch HTTP and HTTPS resources with curl and wget while your application decides which requests are authorized.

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

File inputs and downloads use the virtual filesystem. These commands do not
launch host curl or wget processes.

See the owning [curl](../../../../safe-bash-command-curl/README.md) and
[wget](../../../../safe-bash-command-wget/README.md) guides for supported options,
transport setup, credentials, and cancellation behavior.
