# gpg

Sign and verify data using the virtual shell's OpenPGP keyring. Generate Ed25519 signing keys, export public certificates, and use the separate Safe Bash symmetric-encryption profile.

```mermaid
flowchart LR
    Input["Data and virtual keyring"] --> Command["gpg"]
    Command --> Output["Signatures, verification or encrypted data"]
```

| Task               | Use                                        |
| ------------------ | ------------------------------------------ |
| List public keys   | `gpg --list-keys`                          |
| Sign a document    | `gpg --detach-sign /report.txt`            |
| Verify a signature | `gpg --verify /report.txt.sig /report.txt` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { gpgCommands } from "@poe-platform/safe-bash/commands/gpg";

shell.use(gpgCommands());
const result = await shell.exec("gpg --list-keys");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Generated Ed25519 certificates and detached signatures use OpenPGP packets; supported public certificates can be imported into GnuPG. Verification requires the signing public key in the current virtual keyring. `--armor` selects text armor and `--status-fd` provides machine-readable status.

Symmetric `-c` / `-d` uses the Safe Bash-specific `PGPSYM1` envelope with PBKDF2 and AES-GCM. That envelope is not native GnuPG symmetric-message compatibility. Unsupported key formats and options fail explicitly. Keys, input, output, and work remain subject to command limits.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
