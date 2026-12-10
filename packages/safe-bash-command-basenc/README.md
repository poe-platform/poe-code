# basenc

Run `basenc` against your Safe Bash virtual filesystem, with streaming I/O and configurable resource limits. Enable only the commands your application needs.

```ts
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { Shell } from "@poe-platform/safe-bash";
import { basencCommands } from "@poe-platform/safe-bash/commands/basenc";

const shell = new Shell({ fs: createMemoryFuseFileSystem() });
shell.use(basencCommands());
const result = await shell.exec("printf hello | basenc --base64url");
```

The module also exports `createBasencCommand`, its command-list factory, and typed options and limits. Wrap widths accept leading ASCII whitespace and an optional sign; zero (including `-0`) or values above the signed 64-bit maximum disable wrapping, matching GNU basenc.

Select `--base64`, `--base64url`, `--base32`, `--base32hex`, `--base16`, `--base2msbf`, `--base2lsbf`, or `--z85`. Use `-d` to decode, `-i` to ignore non-alphabet characters, and `-w0` to disable the default 76-column wrapping. Base16 decoding accepts uppercase and lowercase hexadecimal digits. Decoding accepts line feeds; carriage returns require `-i`. Z85 encoding requires a multiple of four input bytes. Z85 decoding rejects NUL bytes even with `-i`, matching GNU basenc. Set `limits.maxInputBytes` to bound input consumption.
