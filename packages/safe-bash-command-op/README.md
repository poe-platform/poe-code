# op

Connect commands that expect secret references to the backend your application explicitly provides. `op` can resolve an item field or supply values to a virtual command, so workflows can name the configuration they need rather than embedding it in every script.

The host owns authorization and storage. The default empty object store is for supplied data; it is not an encrypted vault or an automatic connection to a real account.

```mermaid
flowchart LR
    Input["A workflow naming the secret values it needs"] --> Action["Resolve references through the supplied backend"]
    Action --> Result["Authorized values for the virtual command"]
```

| Task                    | Use                                     |
| ----------------------- | --------------------------------------- |
| Read an item field      | `op item get Example --fields username` |
| Read a secret reference | `op read 'op://demo/Example/password'`  |
| List vaults             | `op vault list`                         |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { opCommands, createObjectBackend } from "@poe-platform/safe-bash/commands/op";

const backend = createObjectBackend({
  defaultVault: "demo",
  vaults: [{ id: "demo", name: "Demo" }]
});
// This permissive policy is for the synthetic, empty demo backend only.
shell.use(opCommands({ backend, authorize: () => "allow" }));
await shell.exec("op item create --category LOGIN --title Example username=alice");
const result = await shell.exec("op item get Example --fields username");
console.log(result.stdout); // alice
```

## Behavior and limits

The default backend is a fresh empty object store. It contains plaintext values, not an encrypted vault or a connection to a native 1Password account. Supply the backend and authorization policy appropriate for real data; no host credentials are discovered automatically.

`op run` invokes virtual commands with scoped environment and masked output sinks. Reads and writes use filesystem capabilities; file publication is not a cross-operation transaction. Login, Password, Server, SSH Key, and Credit Card items include built-in templates for `op item template get` and `op item create --category`. Host-supplied templates can override these or add categories. SSH key generation still requires a host hook. Input limits default to `Infinity`. The supported command profile targets 1Password CLI 2.39.0 without claiming full native parity.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
