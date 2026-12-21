# Safe Bash commands

Give a workflow the commands it needs to inspect files, transform data, and save results. Safe Bash's command plugins let you assemble that toolset for your application, with optional network and model access connected explicitly.

Use a command family for a related set of operations or an individual plugin for a focused tool. The guides below help you choose by the job the script needs to do.

```mermaid
flowchart LR
    Input["Shell program"] --> Work["Registered commands"]
    Work --> Output["Virtual files and byte streams"]
```

## Start with standard tools

```ts
import { Shell, standardCommands } from "@poe-platform/safe-bash";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";

const shell = new Shell({ fs: createMemoryFuseFileSystem() });
shell.use(standardCommands());
try {
  const result = await shell.exec("printf 'hello\n' | cat");
  console.log(result.stdout);
} finally {
  await shell.dispose();
}
```

`standardCommands()` supplies the core command set; `agentCommands()` composes a
broader selection. For a smaller surface, use individual command exports or one
of the families below. Registration checks for collisions; replacement is explicit.

| Work                          | Guide                                                                                                      |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Search and transform text     | [Search](search/README.md), [text programs](text-programs/README.md), [JSON queries](structured/README.md) |
| Encode, hash, and compress    | [Byte commands](bytes/README.md)                                                                           |
| Work with archives            | [Archive commands](archive/README.md)                                                                      |
| Combine and format records    | [Tables](table-text/README.md), [stream formatting](stream-format/README.md)                               |
| Inspect files and permissions | [Metadata](metadata/README.md), [tree](tree/README.md), [du](du/README.md)                                 |
| Use external capabilities     | [Network](network/README.md), [model calls](llm/README.md), [JavaScript](node/README.md)                   |

Commands receive the shell's filesystem, streams, environment, and cancellation.
Individual budgets cover their own work; setting one family limit does not cap
all shell execution. Filesystem access and optional host services come from the
application. See the [Safe Bash guide](../../README.md) for shell setup and scripts.

The bundled [FFmpeg command](../../../safe-bash-command-ffmpeg-wasm/README.md)
includes upstream HDCD decoding. Use `ffmpeg -i input.wav -af hdcd -c:a pcm_s32le output.wav`
to retain decoded precision. Ordinary 16-bit PCM without HDCD control packets
retains 6 dB of headroom: each input integer becomes a 32-bit integer multiplied
by 32768. `hdcd=force_pe=1` expands peaks even without a peak-extension signal.
HDCD disables automatic format conversion by default; use compatible PCM input
and 32-bit PCM output, or explicitly set `disable_autoconvert=0` when conversion
is intended.

The [OpenSSL command](../../../safe-bash-command-openssl/README.md) supports a limited cryptographic profile. Certificate-chain validation and CA/revocation commands (`verify`, `ca`, `crl`, `ocsp`), container commands (`cms`, `smime`, `pkcs7`, `pkcs12`, `pkcs8`), TLS clients and servers (`s_client`, `s_server`), and `asn1parse`/`list` are unsupported and return an invalid-command error with status 1. Use `openssl help` to discover supported subcommands. Supported key commands handle PKCS#8 encodings without providing the separate `pkcs8` command. Certificate inspection and signature verification do not establish certificate-chain trust.
