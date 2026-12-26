# Ruby libraries for virtual scripts

Let a Ruby script produce a CSV export, image, archive, or markup document using prepared libraries. The host selects the gems ahead of time, and the script uses ordinary `require` calls without installing packages during the task.

Use these bundles when document work should stay in Safe Bash's virtual workspace and the selected Ruby runtime needs its dependencies supplied by the application.

```mermaid
flowchart LR
    Host["Host-selected gem bundles"] --> Ruby["Ruby WASI script"]
    Ruby --> Files["Virtual documents and images"]
```

| Selection   | Gem version | Tested workflow                               |
| ----------- | ----------- | --------------------------------------------- |
| `csv`       | 3.3.7       | Read and write quoted CSV files               |
| `chunkyPng` | 1.4.0       | Create and reopen PNG images                  |
| `rubyzip`   | 3.7.1       | Create, update and read ZIP buffers and virtual files |
| `mustache`  | 1.1.3       | Render templates                              |
| `kramdown`  | 2.6.1       | Render Markdown as HTML                       |
| `rouge`     | 4.6.1       | Highlight source code in Markdown             |
| `rexml`     | 3.4.7       | Parse XML documents                           |

## Select gems for a shell

```ts
import { rubyCommands } from "@poe-platform/safe-bash/commands/ruby";
import { csv, mustache, rubyzip } from "@poe-platform/safe-bash-ruby-libraries";

// shell is your configured Safe Bash instance.
shell.use(rubyCommands({ libraries: [csv, mustache, rubyzip] }));
const result = await shell.exec(
  `ruby -e 'require "mustache"; puts Mustache.render("Hello {{name}}", name: "Ruby")'`
);
console.log(result.stdout);
```

`libraries: baseline` selects the complete bundle, including Kramdown’s Rouge syntax highlighter. Select `[kramdown, rouge]` for highlighted Markdown alone; `[kramdown]` still supports plain Markdown without loading Rouge. Each selection includes its runtime dependencies and shares dependency loaders. Default exports at gem-name subpaths such as `/csv`, `/chunky_png`, and `/rubyzip` let bundlers remove unused payloads. The command limits selected bytes and rejects conflicting versions.

## Compatibility

These gems target the bundled Ruby 4.0.0 WASI runtime. Native extensions and unselected gems are absent. Liquid and Prawn are not included because their checked versions require the unavailable native `bigdecimal` extension.

For rubyzip's path-based writer, supply a writable virtual temporary directory and set `TMPDIR` to it. Buffer workflows use `Zip::OutputStream.write_buffer` and `File.binwrite`.

When Rubyzip replaces an existing archive, the bundle tolerates `Errno::ENOSYS` from its final permission-restoration step because WASI does not implement `chmod`. Archive updates complete normally; other permission and rename errors still propagate.

Pinned upstream artifacts are verified with SHA-256 during package build. The bundle retains upstream runtime files with the Rubyzip adaptation above, original gem specifications, and upstream notices in `dist/LICENSES.txt`. Mustache's `test/` and ChunkyPNG's `spec/` trees are excluded from runtime payloads and source-byte accounting.

See [Ruby](../safe-bash-command-ruby/README.md) for runtime limits. [Python libraries](../safe-bash-python-libraries/README.md) and [Node libraries](../safe-bash-node-libraries/README.md) use the same `libraries` and `baseline` pattern with different runtime artifacts.
