# playwright-cli

Let shell scripts and agents operate a browser through an explicitly supplied adapter. The command and controller share sessions, tab identities, snapshots, and checkpoints.

```mermaid
flowchart LR
    Input["Shell browser commands"] --> Command["playwright-cli"]
    Command --> Output["Authorized browser operations"]
```

| Task        | Command                                   |
| ----------- | ----------------------------------------- |
| List tabs   | `playwright-cli tab-list`                 |
| Open a page | `playwright-cli open https://example.org` |

## Use in Safe Bash

Supply a browser adapter from your host and add its plugin to an existing shell:

```ts
import { createPlaywrightCli } from "@poe-platform/safe-bash/commands/playwright";

const browser = createPlaywrightCli({ adapter: trustedAdapter });
shell.use(browser.plugin);
await shell.exec("playwright-cli open https://example.org");
const result = await shell.exec("playwright-cli tab-list");
console.log(result.stdout);
```

## Behavior and limits

The host supplies the browser adapter and its capabilities. This opt-in integration does not implicitly launch a host browser. Navigation, profiles and restoration follow the configured controller policy.

Start a session with `open` before using tab operations. When `tabRestoration: "navigate"` is enabled by the host, saved URLs load when a tab is selected or used; merely attaching or listing tabs does not navigate. Dispose the controller when finished; a rejected disposal can be retried to release remaining provider leases.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
