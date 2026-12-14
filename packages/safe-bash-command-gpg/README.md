# gpg

Attach a verifiable signature to a file produced in the virtual workspace, or check a received file against a public key already in its keyring. `gpg` provides supported OpenPGP signing operations so artifact exchange can include a signer check as well as the bytes.

The separate symmetric-encryption mode uses a Safe Bash-specific envelope; choose it only when both ends use that profile.

```mermaid
flowchart LR
    Input["An artifact and a signing or verification key"] --> Action["Create or verify a detached signature"]
    Action --> Result["Signature data or a verification result"]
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
