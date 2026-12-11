# Libraries for Safe Bash Ruby

Use ordinary Ruby gems in scripts without downloading or installing them at
execution time. Select prepared libraries in the application that creates the shell:

```ts
import { rubyCommands } from '@poe-platform/safe-bash-command-ruby';
import { csv, mustache, rubyzip } from '@poe-platform/safe-bash-ruby-libraries';

shell.use(rubyCommands({ libraries: [csv, mustache, rubyzip] }));
await shell.exec(`ruby -e 'require "mustache"; puts Mustache.render("Hello {{name}}", name: "Ruby")'`);
```

| Selection | Gem version | Tested workflow |
| --- | --- | --- |
| `csv` | 3.3.7 | Read and write quoted CSV files |
| `chunkyPng` | 1.4.0 | Create and reopen PNG images |
| `rubyzip` | 3.7.1 | Create and read ZIP buffers and virtual files |
| `mustache` | 1.1.3 | Render templates |
| `kramdown` | 2.6.1 | Render Markdown as HTML |
| `rexml` | 3.4.7 | Parse XML documents |

`libraries: baseline` selects the complete bundle. Each selection includes its
runtime dependencies and shares dependency loaders with other selections.
Individual default exports are available at gem-name subpaths such as `/csv`,
`/chunky_png` and `/rubyzip`. Application bundlers can remove unselected payloads.
The command bounds selected bytes and rejects conflicting selections.

Ruby, Python and Node companion bundles all use `libraries: [selection, ...]`
and export `baseline`; each carries the artifacts its own interpreter needs.
These gems target the bundled Ruby 4.0.0 WASI runtime. Liquid 5.14.1 and Prawn
2.5.0 were checked but require the missing native `bigdecimal` extension and are
not included. For rubyzip's path-based writer, create a writable virtual temporary
directory and set `TMPDIR` to it. Buffer workflows use
`Zip::OutputStream.write_buffer` and `File.binwrite`.

Pinned upstream artifacts are verified with SHA-256 during the package build.
The package includes upstream license notices in `dist/LICENSES.txt` and genuine
gem files and specifications. Native extensions and unselected gems are absent.
