# S3 HTTP transport

Connect SafeFS to S3-compatible HTTP services with explicit credentials and SigV4 signing. Keep endpoint selection, credential refresh, and network transport under application control.

```mermaid
flowchart LR
    Input["Filesystem request"] --> Work["SigV4 signed HTTP request"]
    Work --> Output["S3-compatible service"]
```

## Create a transport

```ts
import { createS3HttpTransport } from "@poe-platform/safe-fs/core";

const transport = createS3HttpTransport({
  endpoint: "https://s3.us-east-1.amazonaws.com",
  region: "us-east-1",
  credentials: {
    accessKeyId: applicationAccessKey,
    secretAccessKey: applicationSecretKey
  }
});
```

Supply application credentials directly or through an async credential provider.
No credentials, region, or endpoint are discovered from environment variables,
files, home directories, or metadata services. The provider is called per
operation; refresh and caching remain the host's responsibility. Temporary
credentials can include a session token.

Pass the transport to `createS3FuseFileSystem({ transport, bucket })`. The transport
implements object operations; it does not turn conditional object writes into
an atomic filesystem namespace or a multi-operation transaction.

See [S3 filesystem setup](../README.md), the
[SafeFS options](../../../../../safe-fs/README.md#options), and the
[filesystem contract](../../../../../safe-fs/src/contracts/filesystem.md) for
streaming, cancellation, capability admission, and namespace guarantees.
