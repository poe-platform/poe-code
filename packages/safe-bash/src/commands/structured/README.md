# JSON queries

Select and transform JSON using the supported jq language profile.

```mermaid
flowchart LR
    Input["Virtual files or stdin"] --> Work["JSON queries"]
    Work --> Output["Streams or virtual files"]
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
