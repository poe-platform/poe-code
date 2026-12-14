# wkhtmltopdf command and SDK

`createWkhtmltopdfCommand(options?)` creates one command, `createWkhtmltopdfCommands(options?)` returns the command family, and `wkhtmltopdfCommands(options?)` registers it as a shell plugin. `WkhtmltopdfCommandsOptions` describes configuration; all three factories accept no arguments.

Use the opt-in HTML-to-PDF invocation parser and byte adapter through
`@poe-platform/safe-bash/commands/wkhtmltopdf`. The built-in PDF AST renderer converts static HTML by default.
Supply `renderer` to override it with a trusted first-party static renderer.
The built-in Helvetica/Courier fonts preserve selectable WinAnsi text (including
`Résumé`, `Š`, `Œ`, `Ž`, and `€`). Characters outside that coverage, such as `Ł`,
`İ`, Cyrillic, CJK, and emoji, fail with `UNSUPPORTED_CAPABILITY` and the unsupported
Unicode code point before any PDF is published. Existing destinations and input
bytes remain intact. Supply a renderer with suitable fonts for those scripts.
HTML5 parsing excludes comments and preserves nested containers, list markers,
and table cell content. Table cells preserve embedded PNG images and surrounding
text in document order, including images inside paragraph and inline wrappers.
Image dimensions determine row height; each row stays on one page. Images that
exceed their column width, image rows taller than a page, malformed or unsupported
images, and SVG content inside cells fail explicitly. The parser is bundled into the private command workspace
along with its declarations in the Safe Bash artifact. Do not install it separately.

Static CSS supports inline declarations and `<style>` rules with type, class, ID,
universal, descendant and child selectors. The cascade honors specificity, source
order and `!important`. Block boxes support `position: absolute` / `relative`,
`top`, `left`, margins, padding, width, height and page breaks. Lengths accept
`pt`, `px` (96 pixels per inch), `in`, `cm`, `mm`, `pc` and unitless zero.
Text supports inherited `font-size` in those units and `color` as `#rgb`,
`#rrggbb`, `rgb()` numbers or percentages, and basic CSS named colors (including
`orange`, `rebeccapurple`, `cyan`, `magenta` and `grey`). `rgb()` accepts comma
or space separators. Paragraphs can mix sizes and colors in inline spans; text
remains selectable and wraps using the selected font size and glyph widths.
Flowing paragraphs continue across pages at line boundaries, retaining inline
styles, hard breaks and links while respecting page margins and header/footer space.
For example, `<div style="position:absolute;top:120pt;left:56pt;font-size:10pt;color:#b00020">REVIEWED</div>`
places the stamp's box 120 points below and 56 points right of the page's content
origin, without advancing normal text flow. CLI margins establish that origin;
a positioned ancestor establishes the origin for its absolute children.

This is a limited block layout: margins add without collapsing. Font families
and weights retain the renderer's defaults; CSS `font-family`, `font-weight`,
alpha colors and other paint properties remain unsupported. CSS properties outside the supported set
reject rather than silently disappearing. Positioned and fixed-height flow boxes
must fit on one page. Flex, grid, fixed/sticky positioning, transforms, right/bottom
offsets, relative units, CSS functions other than `rgb()`, external stylesheets, at-rules and unsupported selectors fail
explicitly. CSS layout within inline text, and CSS declarations on descendants
of flattened table cells, lists, headings, blockquotes, preformatted or SVG
content also reject. Their containing block inherits text size and color. CSS
sizing of SVG content also rejects.
PNG images accept CSS dimensions, preserving their aspect ratio when only one
dimension is supplied. Failed rendering preserves an existing output
file. Supply a renderer binding for richer CSS layout.

| API | Use |
| --- | --- |
| `wkhtmltopdfCommands({ limits, renderer?, replace? })` | Register with `shell.use(...)`; omitted resource limits use `Infinity`; `limits.maxPages` bounds the final page count, including copies |
| `createWkhtmltopdfCommand(options)`, `wkhtmltopdfCommand` | Configured or default command definition |
| `runWkhtmltopdf(context, options)` | Same arguments, cancellation and destinations as the CLI |
| `parseInvocation(argv, options)`, `tokenizeBatchLine(line, options)` | Bounded parsing without I/O or shell evaluation |
| `switches`, `wkhtmltopdfLimits` | Exact flag dispositions and default limits |
| `conversionOutcome`, `planPageSequence` | Source-derived statuses and physical/logical page accounting |
| `withResources`, `requireRendererFeatures` | Explicit bounded resources and feature admission |

Registration is opt-in. Importing this subpath does not add commands to a shell
or to `agentCommands()`. The plugin rejects an existing command of the same name
before changing the registry. Pass `replace: true` to replace that command only;
unrelated registrations remain intact. `replace` is SDK composition policy, not
a virtual command argument.

```ts
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { Shell } from "@poe-platform/safe-bash";
import { wkhtmltopdfCommands } from "@poe-platform/safe-bash/commands/wkhtmltopdf";

const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(wkhtmltopdfCommands());
try {
  const result = await shell.exec("wkhtmltopdf --help");
  console.log(result.stdout);
} finally {
  await shell.dispose();
}
```

Information commands work without a renderer:

```sh
wkhtmltopdf --help
wkhtmltopdf --extended-help
wkhtmltopdf --version
wkhtmltopdf --dump-default-toc-xsl
wkhtmltopdf --manpage
wkhtmltopdf --htmldoc
wkhtmltopdf --readme
wkhtmltopdf --license
```

Conversion forms include:

```sh
wkhtmltopdf --disable-javascript /input.html /output.pdf
wkhtmltopdf --disable-javascript cover /cover.html page /body.html /out.pdf
wkhtmltopdf --disable-javascript - -
```

Paths refer only to the configured VFS; `-` selects stdin/stdout. Output is
renderer-produced PDF bytes, UTF-8 information exports, or stderr diagnostics.
The SDK additionally returns a typed result and conversion resource usage.
Single-job loader outcomes preserve HTTP 404 → 2, HTTP 401 → 3, other failures
→ 1; batch jobs stop on the first failure with status 1. No renderer fidelity,
PDF validity or WebKit compatibility is established by adapter tests.

[Exact supported flags](FLAGS.md) lists all 122 source switches, short aliases,
scopes, operand counts and rejections. Admitted settings require renderer support;
resource/harness/excluded flags reject even with a binding. TOC conversion and
batch HTML stdin reject. All information actions execute without input I/O or a
renderer. Documentation and licensing describe this adapter; the default TOC XSL
is adapter-authored for the wkhtmltopdf outline vocabulary, with equivalent
structure and styling rather than native bundled bytes. Its export does not
enable TOC conversion. Long flags require separate operands; `--key=value` and attached
short numeric operands reject. The adapter deliberately accepts conventional `--`.

| Default bound | Value |
| --- | ---: |
| Arguments / UTF-8 argument bytes / objects per job | `Infinity` |
| Parser work per job | `Infinity` |
| Resource input / decoded / retained bytes | `Infinity` |
| Resource work / count | `Infinity` |
| PDF output bytes / chunks across jobs | `Infinity` |
| Batch jobs | `Infinity` |

Limits accept positive safe integers or `Infinity`; omitted limits are unlimited.
The built-in renderer has no additional page ceiling. Work and retained-byte accounting are
explicit ledgers, not CPU or heap measurements. PDF bytes stage in memory under the selected limits
before publication. VFS file reads require bounded handles; file publication
requires conditional writes, distinct canonical identities and no final symlink.
Shell redirects may truncate files before command rejection.

Runtime profile: TypeScript ESM, Node.js >=22, byte streams, explicit cancellation
and invocation cleanup. No host executable, native/WASM fallback, ambient files
or fonts, implicit network, dynamic script execution or dependency downloads.
Trusted supplied bindings must honor cancellation and limits; they are not
sandboxed. Browser/workerd condition checks establish imports and declarations,
not actual workerd execution or checkpoint/replay guarantees.

Semantics derive from source commit
`024b2b2bb459dd904d15b911d04c6df4ff2c9031`, not a qualified patched-Qt binary.
See [detailed runtime and safety contracts](RUNTIME.md) for numeric/encoding
validation, cover/cloning, batch parsing, resource ownership, cleanup and deliberate
deviations. Static settings are never a claim of full browser parity.

The workspace entrypoint exports `wkhtmltopdfCommands()` for plugin registration,
`createWkhtmltopdfCommands()` for the command collection, and
`createWkhtmltopdfCommand()` for a single command. Each accepts an optional
`WkhtmltopdfCommandsOptions` object; existing factory names remain available.
