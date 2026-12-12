# zip

Run `zip` against an injected virtual filesystem with portable byte streams.

```ts
import { createZipCommand, zipCommands } from "@poe-platform/safe-bash/commands/zip";

const command = createZipCommand();
const plugin = zipCommands();
```

Use the command with a `CommandContext`, or install the plugin in a Safe Bash shell. `createZipCommands()` returns the command definitions without registering them. Limits are optional; omitted quotas are unbounded. Set finite limits for untrusted input.

ZIP metadata preserves source modification and access times and available Unix UID/GID values from the injected filesystem; `-X` omits these fields. DOS timestamps use the command environment’s `TZ` (UTC when unset), including when writing to stdout.

Archive sources use the injected FUSE core directly. Reads retain inode identity and verify sizes, timestamps and revision receipts before and after consumption. Atomic publication keeps existing archives intact if generation or validation fails; updates preserve hardlink identity where the provider supports it.

ZIP directories and existing members use bounded range reads. Compression candidates, split output and authenticated plaintext use anonymous retained files. AES encryption and payload serialization are incremental. External storage with anonymous files and atomic publication supports bounded metadata spilling; a memory filesystem retains stored archive bytes in RAM. Providers without anonymous scratch retain metadata in memory. Buffered codec helpers remain available for callers that already own complete byte arrays.
