# zdiff

Review what changed in an archived text file without unpacking both versions first. `zdiff` decodes gzip inputs as needed and produces line differences, making archived configuration or log comparisons a single step. With two operands, only recognized compressed filenames and standard input are decoded; other files are compared as raw bytes, even if they contain gzip data. Names containing `.gz` or `-gz`, or ending in `.z`, `-z`, `.Z`, `-Z`, `.tgz`, or `.taz`, are recognized.

Mix compressed and plain inputs when one version has already been extracted. With one operand, compare the archive against the file with its suffix removed: `zdiff settings.gz` compares decoded `settings.gz` with raw `settings`. The suffixes `.gz`, `-gz`, `.z`, `-z`, `.Z`, `-Z`, `.tgz`, and `.taz` are recognized; single-file mode requires valid gzip data.

```mermaid
flowchart LR
    Need["Two archived or plain text versions"] --> Action["zdiff: decode and compare lines"]
    Action --> Result["Changes ready for review"]
```

| Task                   | Command                  |
| ---------------------- | ------------------------ |
| Compare text files     | `zdiff old.gz new.gz`    |
| Request a unified diff | `zdiff -u old.gz new.gz` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { zdiffCommands } from "@poe-platform/safe-bash/commands/zdiff";

shell.use(zdiffCommands());
const result = await shell.exec("zdiff old.gz new.gz");
console.log(result.stdout);
```

## Behavior and limits

Underlying diff options are accepted, including `--tabsize`, `--suppress-blank-empty`, `--speed-large-files`, `-H`, and unique long-option prefixes. As in GNU zdiff, `--horizon-lines` is intercepted by the wrapper’s `--h` help prefix. `--no-dereference` compares symbolic-link targets for plain operands; compressed operands still follow links and compare decoded contents. Unified and context headers retain the original operand names and include the decoded view’s modification timestamps in UTC. GNU zdiff’s shell wrapper instead exposes host pipe or temporary-file names, so unlabelled headers are not byte-identical across implementations. Use two explicit `--label` values for stable patch headers without timestamps, for example `zdiff -u --label=before --label=after old.gz new.gz`. `--help` and `--version` (including `--h` and `--v` prefixes) display zdiff information without reading inputs. `maxDecodedBytes` bounds cumulative decoded bytes and sources remain unchanged.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
