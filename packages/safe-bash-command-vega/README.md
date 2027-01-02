# Safe Bash Vega commands

Render Vega JSON charts using the files and streams supplied by Safe Bash.

| Command | Output |
| --- | --- |
| `vega` | SVG, PNG, PDF or offline HTML |
| `vg2svg` | SVG |
| `vg2png` | PNG |
| `vg2pdf` | PDF |

```sh
vega chart.json chart.svg
vega chart.json chart.html --style dark
cat chart.json | vg2svg --header
vg2png chart.json chart.png --scale 2 --ppi 144
vg2pdf chart.json chart.pdf --test
```

Omit the input or use `-` to read stdin. Omit the output or use `-` to write
stdout. `vega` infers the format from the output filename; use
`--output-format svg|png|pdf|html` for stdout or a filename without an extension.

Upstream option meanings are preserved: `-f/--format` loads a number locale,
`-t/--timeFormat` loads a date/time locale, and `-h/--header` adds the SVG XML
header. Use `--help` for help. `-c/--config`, `-s/--scale`, `--seed`,
`-b/--base`, and `-l/--loglevel` control configuration, resolution, random
values, data paths, and diagnostics. `--ppi` applies to PNG and `--test`
applies to PDF.

Config and locale files must contain JSON objects. JavaScript configuration
files are not executed. Relative data paths use the input specification's
directory, or the current directory for stdin. `--base` accepts a SafeFS path
or local `file:///` URL. File reads never use the host filesystem or network.

The default style is `native`. Select `default`, `light`, `dark`, `forest`,
`neutral`, `base`, `handwritten`, or `sketch` with `--style`.

```ts
import { vegaCommands } from "@poe-platform/safe-bash-command-vega";

shell.use(vegaCommands({
  limits: {
    maxInputBytes: 16 * 1024 * 1024,
    maxOutputBytes: 64 * 1024 * 1024,
    maxFiles: 256,
    maxPixels: 16_777_216,
    maxOperations: 10_000_000,
    maxItems: 1_000_000
  }
}));
```

`createVegaCommand()` returns the `vega` command. `createVegaCommands()`
returns all four commands. All command options are available in the same
argument form when invoking these definitions directly.

The specification, configuration, locales and external data share an input
budget. Rendering finishes and output limits are checked before publication;
invalid specifications, inline parse errors, render errors and budget refusals do
not overwrite a destination. Invalid loaded JSON or format metadata warns and
uses an empty dataset, as do invalid property paths and TopoJSON references;
file capability failures still prevent publication.
The shell's cancellation and output budgets remain in force.
