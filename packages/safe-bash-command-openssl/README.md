# openssl

Compute digests, generate keys, encrypt files, and inspect certificates in the virtual filesystem. Use cryptographic primitives without launching a host OpenSSL executable.

```mermaid
flowchart LR
    Input["Data, keys or certificates"] --> Command["openssl"]
    Command --> Output["Digests, signatures or cryptographic files"]
```

| Task                  | Use                                                |
| --------------------- | -------------------------------------------------- |
| Hash a file           | `openssl dgst -sha256 /input.bin`                  |
| Generate random bytes | `openssl rand -hex 16`                             |
| Inspect a certificate | `openssl x509 -in /tls.pem -noout -subject -dates` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { opensslCommands } from "@poe-platform/safe-bash/commands/openssl";

shell.use(opensslCommands());
const result = await shell.exec("openssl dgst -sha256 /input.bin");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Supported workflows include digests/HMAC, random bytes, AES CBC/CTR, RSA/EC/Ed25519 keys and signatures, CSRs, and self-signed X.509 certificates. Private keys are written unencrypted; encrypted key formats, arbitrary curves, engines, and interactive prompts are outside the supported profile.

Password inputs use the virtual invocation environment, files, or stdin. The legacy encryption envelope uses an eight-byte salt; choose explicit compatible parameters when interoperating with newer native OpenSSL. Configure input/output, key-size, and work limits. Unsupported options and malformed inputs fail explicitly.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
