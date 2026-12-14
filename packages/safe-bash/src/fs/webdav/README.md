# WebDAV filesystem

Use a WebDAV service as virtual storage for shell commands and scripts. The application supplies authenticated transport and selects write and locking policies.

```mermaid
flowchart LR
    Input["Virtual filesystem operations"] --> Work["SafeFS adapter"]
    Work --> Output["WebDAV service"]
```

## Use with Safe Bash

```ts
import { createWebDavFuseFileSystem } from "@poe-platform/safe-fs/core";

const fs = createWebDavFuseFileSystem({
  baseUrl: "https://storage.example.com/dav/",
  fetch: authenticatedFetch
});
// authenticatedFetch is the application's authenticated transport.
```

## Behavior and ownership

`createWebDavFuseFileSystem({ baseUrl, fetch, ... })` returns the native inode
filesystem consumed by Safe Bash. The caller supplies authenticated transport
and chooses overwrite, locking, resource-limit, and empty-directory policies.

See the [SafeFS guide](../../../../safe-fs/README.md#options) for current options
and the [native contract](../../../../safe-fs/src/contracts/filesystem.md) for
retained handles, streaming, cancellation, and cleanup.

WebDAV permission bits are advisory when `permissions: false`; successful
metadata access does not promise that a later GET, PUT, COPY, or MOVE succeeds.
Empty-directory removal requires the configured provider's actual guarantee;
listing followed by DELETE is not atomic empty-only removal. Snapshot-marker
semantics must not be promoted to that guarantee.

Retained remote reads preserve the acquired version where the provider can
validate it. Private staged writes do not imply atomic conditional publication.
Unsupported guarantees reject with `ENOTSUP`. Foreign client identities and
copied metadata cannot establish that two retained resources are distinct.
