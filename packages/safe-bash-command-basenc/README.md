# basenc

Adapt a binary payload to the alphabet a receiving interface requires. `basenc` puts URL-safe Base64, Base58, Base32, hexadecimal, binary digits, and Z85 behind one command, so scripts can choose the representation without implementing an encoder for each format.

Decode through the same interface when a response or exported value needs to become file bytes again.

```mermaid
flowchart LR
    Input["A payload and the required text alphabet"] --> Action["Select an encoding and direction"]
    Action --> Result["Protocol-ready text or recovered bytes"]
```

| Task                | Use                               |
| ------------------- | --------------------------------- |
| Use URL-safe Base64 | `basenc --base64url /input.bin`   |
| Preserve leading zeros in Base58 | `basenc --base58 -w0 /input.bin` |
| Produce hexadecimal | `basenc --base16 /input.bin`      |
| Decode hexadecimal  | `basenc --base16 -d /encoded.txt` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { basencCommands } from "@poe-platform/safe-bash/commands/basenc";

shell.use(basencCommands());
const result = await shell.exec("basenc --base16", {
  stdin: "hello"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Choose an encoding explicitly: `--base64`, `--base64url`, `--base58`, `--base32`, `--base32hex`, `--base16`, `--base2msbf`, `--base2lsbf`, or `--z85`. `-d` decodes; `-w0` disables wrapping. Base58 uses the GNU 9.11 Bitcoin alphabet and preserves leading zeros; it publishes only after reading the complete input. Base16 accepts either letter case. Z85 encoding requires a multiple of four bytes. `limits.maxInputBytes` bounds consumption.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
