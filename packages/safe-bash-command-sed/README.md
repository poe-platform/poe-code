# sed

Run `sed` against an injected virtual filesystem with portable byte streams. Regular expressions and `y/…/…/` transliteration count UTF-8 characters by default and in UTF-8 locales; C/POSIX locales retain byte matching. Substitution replacements support whole-match and numbered captures, plus GNU case conversion with `\U`, `\L`, `\u`, `\l`, and `\E`.

```ts
import { createSedCommand, sedCommands } from "@poe-platform/safe-bash/commands/sed";

const command = createSedCommand();
const plugin = sedCommands();
```

Use the command with a `CommandContext`, or install the plugin in a Safe Bash shell. `createSedCommands()` returns the command definitions without registering them. Limits are optional; omitted quotas are unbounded. Set finite limits for untrusted input.

Use `sed -n 'l 0'` to inspect control characters and non-ASCII bytes without line wrapping.
GNU buffer anchors ``\` `` and `\'` match the start and end of the entire pattern
space, including after `N` joins lines, in both basic and extended expressions.
Supported operations include addressed substitutions, print/delete, hold space,
branches, program files (`-f`), extended regular expressions (`-E`), null-delimited
records (`-z`), and in-place edits with optional backups (`-i.bak`). Every `*` in
a backup suffix expands to the input filename: `-i'bak_*'` adds a prefix and
`-i'*.orig'` adds a suffix. Backups must stay in the input directory. In-place
editing replaces the named file, leaving other hard links to its previous contents
intact. It replaces a symbolic link with an edited regular file by default;
`--follow-symlinks` edits the resolved target and keeps the link. The new file
inherits the input file's permissions. It requires filesystem support for atomic
conditional publication. A backup and its edited replacement are published
together. The backup gets a fresh inode containing the original bytes and
metadata; symbolic links are copied as symbolic links. Other hard links and
open handles keep the replaced inode, so writing through them cannot change
the backup. Filesystems without atomic backup support refuse the edit without
changing either the input or backup.
The `w` command and `s///w` flag accept `/dev/stdout` and `/dev/stderr` to write
to the command's output streams, including when redirected by the shell.

```ts
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { Shell } from "@poe-platform/safe-bash";
import { sedCommands } from "@poe-platform/safe-bash/commands/sed";

const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(sedCommands({
  maxProgramInstructions: 100,
  maxSteps: 100_000,
  maxBufferBytes: 1024 * 1024,
}));
try {
  const result = await shell.exec("sed 's/old/new/g'", { stdin: "old text\n" });
  console.log(result.stdout); // new text
} finally {
  await shell.dispose();
}
```

The default `agentCommands()` already includes sed. Use `replace: true` when
installing a configured sed plugin over that default registration. This internal
workspace ships through Safe Bash; no separate installation is needed.
