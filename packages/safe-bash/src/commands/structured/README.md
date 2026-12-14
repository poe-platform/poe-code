# JSON queries

Pass only the useful fields from a JSON response to the next command or agent prompt. The supported jq language profile lets scripts filter and reshape structured data without writing a separate parser for each response.

```mermaid
flowchart LR
    Input["A JSON response or document"] --> Work["Select and transform with jq filters"]
    Work --> Output["Useful fields for the next command or prompt"]
```

## Register the family

With an existing `Shell` instance:

```ts
import { structuredCommands } from "@poe-platform/safe-bash";

shell.use(structuredCommands());
```

Then run a command through `shell.exec()`:

```sh
printf '{"name":"Ada"}' | jq -r .name
```

The query engine implements a supported jq subset. Unsupported syntax fails explicitly; it is not executed by a host jq process.

Register a family once. If a broader plugin already installed these names, use its configuration or explicitly choose replacement rather than registering duplicates.

## Command guides

- [jq](../../../../safe-bash-command-jq/README.md)
