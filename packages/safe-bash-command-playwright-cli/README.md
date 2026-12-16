# playwright-cli

Give an agent a shell interface to the browser your application provides. `playwright-cli` connects navigation and tab commands to an explicit adapter, so browser work can sit alongside file and data commands in the same workflow.

The command and controller share session state, tab identities, snapshots, and checkpoints. Your application does not need to translate a separate browser state model for each shell call.

```mermaid
flowchart LR
    Need["Agent requests a page or tab"] --> Action["playwright-cli and the supplied browser adapter"]
    Action --> Result["Browser work in the same shell workflow"]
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

Use `open --persistent` to reuse the host's session profile, or `open --profile=profiles/customer` to select a profile directory. The browser source must declare `persistent: true` and return its native persistent `context` from `acquireBrowser`, configured with the supplied `contextOptions`. The host authorizes and maps the untrusted `userDataDir` selector to its owned storage, enforces profile locking and storage quotas, and releases the browser without deleting its profile. Providers without this capability reject these options before acquisition. A normal `open` remains isolated.

Persistent profiles retain native browser data across close/open; they are not storage-state snapshots. `config-print` reports the selected profile. Interrupted-operation recovery requires an explicit `open` because a native profile can restore active pages. `delete-data` deletes controller checkpoints; native profile removal remains host-owned.

Start a session with `open` before using tab operations. When `tabRestoration: "navigate"` is enabled by the host, saved URLs load when a tab is selected or used; merely attaching or listing tabs does not navigate. Dispose the controller when finished; a rejected disposal can be retried to release remaining provider leases.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
