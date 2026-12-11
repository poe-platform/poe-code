# Libraries for safe-bash Node

Choose the packages available to your scripts. Scripts use ordinary npm names:

```js
import { PDFDocument } from 'pdf-lib';
import { Document, Packer } from 'docx';
import fs from 'node:fs';

const pdf = await PDFDocument.create();
pdf.addPage();
fs.writeFileSync('/report.pdf', await pdf.save());
```

Select libraries once in the application that creates the shell:

```ts
import { nodeCommands } from '@poe-platform/safe-bash/commands/node/quickjs';
import { pdfLib, docx } from '@poe-platform/safe-bash-node-libraries';

shell.use(nodeCommands({ libraries: [pdfLib, docx], replace: true }));
await shell.exec('node /report.mjs');
```

The companion package contains prepared JavaScript bundles. Scripts do not run
`npm install`, download packages, or access host modules. Unselected package names
fail with `MODULE_NOT_FOUND`. Each script invocation gets fresh library instances
inside QuickJS-NG, sharing safe-bash's virtual filesystem and command registry.

| Selection | Script imports | Supported workflows |
| --- | --- | --- |
| `pdfLib` | `pdf-lib` | Create, load and edit PDFs |
| `pdfjs` | `pdfjs-dist` | Parse PDF bytes, page information and text extraction |
| `docx` | `docx` | Generate Word documents |
| `pptxgenjs` | `pptxgenjs` | Generate slides with virtual image files |
| `jszip` | `jszip` | Read, edit and write ZIP archives, including Node stream input/output |
| `react` | `react` | React elements and context |
| `reactDom` | `react-dom/server`, `react` | Static markup and Web Stream rendering with Suspense |
| `reactIcons` | `react-icons`, catalog subpaths, `react` | All bundled icon catalogs |

Use `libraries: baseline` to select all of these; `baseline` is exported by this
package. Dependencies such as React and the PDF.js worker are included with their
selection. Shared dependencies keep the same instance within one invocation.

For a single icon catalog, import its selection directly:

```ts
import fontAwesome from '@poe-platform/safe-bash-node-libraries/react-icons/fa';
import reactDom from '@poe-platform/safe-bash-node-libraries/react-dom/server';

shell.use(nodeCommands({ libraries: [fontAwesome, reactDom], replace: true }));
// Scripts use: import { FaCheck } from 'react-icons/fa';
```

Application bundlers can omit unselected payloads. Individual selections are also
available through subpaths such as `/pdf-lib`, `/docx` and `/pdfjs-dist`.

PDF.js can read virtual PDF paths or file URL objects, including ranged reads, and load matching standard fonts and binary CMaps supplied by the application
in its virtual filesystem using `standardFontDataUrl` and `cMapUrl`; these assets
are not included in the JavaScript bundle. PDF.js canvas rendering and guest WASM, ReactDOM's Node-specific
`renderToPipeableStream` and DOM rendering, and native Sharp are not supported.
The prepared ReactDOM edge renderer supports `renderToReadableStream`, including
cancellation and asynchronous Suspense content. PptxGenJS supports editable charts
with embedded XLSX data. Its Node SVG embedding uses a placeholder PNG preview;
convert icons with the shell's `rsvg-convert` command when a real PNG is needed. All libraries remain subject to the Node
command's configured memory, source, file, output, operation and time limits.

React selections also include `react/jsx-runtime` and `react/jsx-dev-runtime`,
so compiled JSX can use ordinary imports and share the same React instance.
These are production React builds; `jsxDEV` is undefined, matching React's
production package. Use production JSX compilation.

Ruby, Python and Node companion bundles all use `libraries: [selection, ...]`
and export `baseline`; each carries the artifacts its own interpreter needs.
The corresponding packages are `@poe-platform/safe-bash-ruby-libraries` and
`@poe-platform/safe-bash-python-libraries`.
