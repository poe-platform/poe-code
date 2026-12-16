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
| Get an item link        | `op item get Example --share-link`       |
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

`op item get --share-link` returns an account/vault/item link without changing the item or granting access. The object backend requires a selected account; links resolve only inside the selected account and vault, with the usual archive restrictions. Custom backends return a link string (or an array for batch reads). Link output takes precedence over field, OTP and JSON formatting. Public expiring shares still require an explicit host hook for `op item share`.

`op run` invokes virtual commands with scoped environment and masked output sinks. Reads and writes use filesystem capabilities; file publication is not a cross-operation transaction. Login, Password, Server, SSH Key, and Credit Card items include built-in templates for `op item template get` and `op item create --category`. Host-supplied templates can override these or add categories.

`op item create --ssh-generate-key ed25519 --title Key` generates a fresh key using Web Crypto. RSA supports `rsa2048`, `rsa3072`, and `rsa4096`; `rsa` defaults to 4096 bits. Generated items contain an OpenSSH private key, public key, and SHA-256 fingerprint. `op read 'op://demo/Key/private_key?ssh-format=pkcs8'` converts an unencrypted Ed25519 or RSA private key; `openssh` is also supported, and `pkcs1` requires RSA. Conversion leaves the stored key unchanged. Encrypted keys are rejected, and encoded key input is limited to 32 KiB. Hosts can override generation and conversion through `ssh`.

Other input limits default to `Infinity`. The supported command profile targets 1Password CLI 2.39.0 without claiming full native parity. Human-readable item, vault, account, user, and group output uses command-specific columns and labels. `item list --long` includes favorite, category, and creation time; `--iso-timestamps` (or `OP_ISO_TIMESTAMPS=true`) selects RFC 3339 timestamps. Human timestamps use UTC. Item lists omit field and attachment contents; `item get` displays fields with secrets concealed unless `--reveal` is set. JSON preserves backend metadata, excluding attachment bodies. Templates and results without a defined display layout use JSON.

Item creation and copying generate `version: 1`, `created_at`, `updated_at`, and `last_edited_by`. Edits increment the stored version and retain creation time; template metadata cannot override these values. Timestamps use the supplied backend clock in RFC 3339 UTC seconds. The editor is the admitted session user (or its identity’s `user_uuid`/`id`); stores without a user identity return an empty editor string. Editing an older seeded item without lifecycle metadata initializes it at version 1. Snapshots retain these fields.

`--config`, `--cache=true`, and `--debug=true` require a custom backend that implements them. The object backend reports an error before executing such requests; it does not discover host configuration, start a cache, or enable native diagnostics. `--cache=false` and `--debug=false` are accepted. Custom backends receive these flags unchanged.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
