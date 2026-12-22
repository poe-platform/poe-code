# zip

Give a recipient one file containing the assets they need. `zip` packages virtual files into an archive, making a generated report, its images, and related documents easier to deliver together.

Use recursive selection for a directory tree and choose whether to include supported timestamps and Unix metadata.

```mermaid
flowchart LR
    Need["Report and assets for one recipient"] --> Action["zip: package the selected files"]
    Action --> Result["One archive ready to deliver"]
```

| Task                     | Command                       |
| ------------------------ | ----------------------------- |
| Create an archive        | `zip bundle.zip notes.txt`    |
| Include a directory tree | `zip -r bundle.zip docs`      |
| Omit extra metadata      | `zip -X bundle.zip notes.txt` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { zipCommands } from "@poe-platform/safe-bash/commands/zip";

shell.use(zipCommands());
const result = await shell.exec("zip bundle.zip notes.txt");
console.log(result.stdout);
```

## Behavior and limits

Updating, copying, and deleting members preserves untouched compressed bytes, including methods and strong encryption that cannot be extracted. Archive structure, safe paths, and resource limits are still checked.

Inputs use retained identity-checked reads and output uses atomic publication. Large jobs need backing storage with anonymous scratch and publication capabilities. A memory filesystem stores its archive contents in RAM; `-X` omits timestamp and ownership extra fields. Recursive sources retain local-encoding filename bytes. `-k` applies byte-counted DOS 8.3 names. `--show-unicode` (`-su`) and `--show-just-unicode` (`-sU`) list selected names without creating or updating an archive. `--unicode=escape` escapes the Unicode names in those listings; creation progress and plain `-sf` listings retain local names. Use `-j` to archive a parent-directory source without storing traversal components. DOS timestamps use the command environment’s `TZ`, defaulting to UTC.

Repair an archive with `zip -F damaged.zip --out recovered.zip`, or use `-FF` to scan local records when the central directory is damaged. Add `-P password` to verify encrypted members; recovered members keep their encryption. Split recovery uses the final volume’s disk metadata and an explicit `zipHost.volume` resolver, reads every supplied volume through the virtual filesystem, and writes one recovered archive. Missing volumes are rejected; recovery never guesses paths or prompts for host files.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
