# patch

Run `patch` against an injected virtual filesystem with portable byte streams.
Descriptions and `diff -r` `Only in` lines before the first patch are accepted.
Text patches from `diff -a` preserve NUL bytes in hunks and targets, including
untouched bytes outside a hunk.
Target and hunk content preserves non-UTF-8 bytes without transcoding.
The TypeScript, native Rust and Wasm commands preserve arbitrary target and hunk
bytes in unified, normal and context patches, including reversed patches and
reject files. Filename headers must remain valid UTF-8 without NUL bytes.

```ts
import { createPatchCommand, patchCommands } from "@poe-platform/safe-bash/commands/patch";

const command = createPatchCommand();
const plugin = patchCommands();
```

Use the command with a `CommandContext`, or install the plugin in a Safe Bash shell. `createPatchCommands()` returns the command definitions without registering them. Limits are optional; omitted quotas are unbounded. Set finite limits for untrusted input.

Patch input, target documents, rendered rejects and staged status messages share a 256 KiB
page cache across all files and spill through the caller's filesystem. Status
output uses awaited blocks of at most 16 KiB, preserving atomic-mode timing.
Hunk matching uses stored line indexes; merge and conditional output replay ranges
without copying complete line lists.
Streaming patch input is staged before parsing; mail and CRLF envelopes replay
indexed physical lines. Use `--binary` to preserve carriage returns in patch body lines. Named inputs and existing targets require identity-checked retained reads.
Normal/context conversion streams into caller storage before parsing.
Context halves replay their stored physical ranges instead of collecting lines.
Parsed body text and line descriptors also use caller storage; matching, reversal,
and reject rendering replay them without retaining body arrays.
Long body lines stay as byte spans through parsing, conversion and context
comparison. Mail preambles and signatures use bounded prefix scans.
Hunk outcomes, including reversal probes and merge replacements, share the page
cache; status and reject decisions replay stored records.
Hunk descriptors and their body locations use stored records; reversal is a
replayable view. Hunk sections stay as byte spans through unified/context parsing
and reject rendering. Unified, normal and context coordinates scan in bounded blocks, including long
leading zeros; overflow diagnostics retain only their displayed prefix. Filename
headers still decode in full.
Header text, per-file metadata and retained resource
handles still grow with the request; this is not a complete memory bound.

Memory and supported overlays use atomic ancestry-checked publication. RealFileSystem and mounted RealFileSystem use best-effort trusted staging: `patch -i change.diff` and `diff -u old new | patch` work when the host excludes concurrent external writers. Patch checks observed ancestor identities and the destination snapshot before replacement, preserves file modes, and cleans owned staging through its retained parent directory. These checks are not atomic against other host processes; concurrent writers can cause stale overwrites or ancestry escapes. Cleanup preserves a staging entry replaced by another writer and never follows a substituted parent pathname. Adapters without either publication contract still refuse mutation. Dry runs require retained reads for named inputs and targets; piping the diff does not remove the target-read requirement.
