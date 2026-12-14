# wget

Download authorized URLs into a virtual workspace or pipeline. Control network access in the host application while scripts use familiar wget output and retry options.

```mermaid
flowchart LR
    Input["Authorized URL"] --> Command["wget"]
    Command --> Output["Virtual file or stdout bytes"]
```

| Task              | Command                                 |
| ----------------- | --------------------------------------- |
| Save a download   | `wget -O page.html https://example.com` |
| Stream a response | `wget -O - https://example.com`         |
| Check a URL       | `wget --spider https://example.com`     |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { wgetCommands } from "@poe-platform/safe-bash/commands/wget";

shell.use(
  wgetCommands({
    authorize: ({ url }) => new URL(url).origin === "https://example.com",
    limits: { maxDownloadBytes: 1024 * 1024 }
  })
);
const result = await shell.exec("wget -O page.html https://example.com");
console.log(result.stdout);
```

## Behavior and limits

Requests are denied until an `authorize` callback allows them, including every redirect. Fetch is the default transport; hosts may supply another. Recursive mirroring is unsupported. Downloads use virtual files and cancellation waits for response cleanup.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
